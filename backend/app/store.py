"""Local single-PC demo store. Not Supabase, not production authentication."""
from contextlib import contextmanager
from copy import deepcopy
from .guidance import snapshot_from_raw, content_digest, matches_candidate, GuidanceUnavailable
from datetime import datetime, timezone
from pathlib import Path
import json, sqlite3, uuid
from .growth import VerifiedCompletion, completion_reward, growth_summary, member_avatar_achievements, next_member_achievements
from .models import AvatarKind, Preferences


_PER_100KM = "max_extra_minutes_per_100km"
_OPTIONAL_PREFERENCES = {"right_turn", "complex_maneuver", _PER_100KM}


def _serialize_preferences(pref: Preferences) -> dict:
    payload = pref.model_dump(exclude=_OPTIONAL_PREFERENCES, exclude_none=True)
    payload.update({field: getattr(pref, field) for field in _OPTIONAL_PREFERENCES & pref.model_fields_set})
    return payload


class Store:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True,exist_ok=True)
        with self.db() as c:
            c.executescript("""
            CREATE TABLE IF NOT EXISTS profiles(user TEXT PRIMARY KEY, pref TEXT NOT NULL, xp INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE IF NOT EXISTS member_onboarding(
                user TEXT PRIMARY KEY,
                finished INTEGER NOT NULL CHECK(finished IN (0, 1))
            );
            CREATE TABLE IF NOT EXISTS member_avatars(
                user TEXT PRIMARY KEY NOT NULL,
                avatar_kind TEXT NOT NULL CHECK(avatar_kind IN ('chick', 'parrot', 'penguin'))
            );
            CREATE TABLE IF NOT EXISTS searches(id TEXT PRIMARY KEY, user TEXT NOT NULL, payload TEXT NOT NULL, created TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, user TEXT NOT NULL, search_id TEXT NOT NULL, route_id TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0, UNIQUE(user,search_id));
            CREATE TABLE IF NOT EXISTS growth_first_search_rewards(
                user TEXT PRIMARY KEY, search_id TEXT NOT NULL UNIQUE
            );
            CREATE TABLE IF NOT EXISTS growth_finish_records(
                session_id TEXT PRIMARY KEY, user TEXT NOT NULL,
                completion_kind TEXT NOT NULL, location_source TEXT NOT NULL,
                awarded_xp INTEGER NOT NULL, passages TEXT NOT NULL,
                created TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS growth_member_rewards(
                completion_id TEXT PRIMARY KEY,
                attempt_id TEXT NOT NULL UNIQUE,
                user TEXT NOT NULL,
                completion_kind TEXT NOT NULL,
                location_source TEXT NOT NULL,
                route_version INTEGER NOT NULL,
                awarded_xp INTEGER NOT NULL,
                created TEXT NOT NULL
            );
            """)
    @contextmanager
    def db(self):
        c=sqlite3.connect(self.path,timeout=10,isolation_level=None)
        c.row_factory=sqlite3.Row
        try: yield c
        finally: c.close()
    def ensure(self,c,user):
            c.execute("INSERT OR IGNORE INTO profiles(user,pref) VALUES(?,?)",(user,Preferences().model_dump_json(exclude_none=True)))
    @contextmanager
    def _preferences_db(self, user, *, member):
        with self.db() as c:
            c.execute("BEGIN IMMEDIATE")
            try:
                if member:
                    # Login verifies by reading preferences before the app checks onboarding.
                    # Classify the account before that read can create its first profile.
                    c.execute(
                        "INSERT OR IGNORE INTO member_onboarding(user,finished) "
                        "VALUES(?, EXISTS(SELECT 1 FROM profiles WHERE user=?))",
                        (user, user),
                    )
                self.ensure(c, user)
                yield c
                c.execute("COMMIT")
            except BaseException:
                c.execute("ROLLBACK")
                raise

    @staticmethod
    def _read_preferences(c, user):
        return json.loads(c.execute("SELECT pref FROM profiles WHERE user=?", (user,)).fetchone()[0])

    @staticmethod
    def _write_preferences(c, user, preferences):
        c.execute("UPDATE profiles SET pref=? WHERE user=?", (json.dumps(preferences), user))

    def pref(self, user, *, member=False):
        with self._preferences_db(user, member=member) as c:
            return self._read_preferences(c, user)

    def save_pref(self, user, pref, *, member=False):
        response = _serialize_preferences(pref)
        with self._preferences_db(user, member=member) as c:
            stored = response
            if member and _PER_100KM not in response:
                # An older client can edit the old fields without losing the account's distance-based setting.
                previous = self._read_preferences(c, user)
                if _PER_100KM in previous:
                    stored = {**response, _PER_100KM: previous[_PER_100KM]}
            self._write_preferences(c, user, stored)
        return response

    @staticmethod
    def _onboarding_finished(c, user):
        return bool(c.execute("SELECT finished FROM member_onboarding WHERE user=?", (user,)).fetchone()[0])

    def member_onboarding(self, user):
        with self._preferences_db(user, member=True) as c:
            status = "finished" if self._onboarding_finished(c, user) else "required"
            return {"status": status, "preferences": self._read_preferences(c, user)}

    def finish_member_onboarding(self, user, preferences):
        with self._preferences_db(user, member=True) as c:
            if not self._onboarding_finished(c, user):
                if preferences is not None:
                    self._write_preferences(c, user, _serialize_preferences(preferences))
                c.execute("UPDATE member_onboarding SET finished=1 WHERE user=?", (user,))
            return {"status": "finished", "preferences": self._read_preferences(c, user)}

    @staticmethod
    def _avatar_kind(c, user) -> AvatarKind | None:
        row = c.execute("SELECT avatar_kind FROM member_avatars WHERE user=?", (user,)).fetchone()
        return row["avatar_kind"] if row else None

    def member_avatar(self, user):
        with self.db() as c:
            return {"avatar_kind": self._avatar_kind(c, user)}

    def select_member_avatar(self, user, avatar_kind: AvatarKind):
        with self.db() as c, c:
            c.execute("BEGIN IMMEDIATE")
            c.execute(
                "INSERT INTO member_avatars (user, avatar_kind) VALUES (?, ?) ON CONFLICT(user) DO NOTHING",
                (user, avatar_kind),
            )
            return {"avatar_kind": self._avatar_kind(c, user)}

    def save_search(self,user,result,*,reward_search=True,navigation=None,legacy_searches_paid=True):
        payload=deepcopy(result)
        if navigation is not None:
            payload['_navigation']=deepcopy(navigation)
        sid=str(uuid.uuid4())
        with self.db() as c:
            c.execute("BEGIN IMMEDIATE")
            try:
                self.ensure(c,user)
                qualifies = reward_search and result.get("mode") == "REAL" and result.get("routes")
                legacy_award = qualifies and legacy_searches_paid and self.has_legacy_real_search(c, user)
                c.execute("INSERT INTO searches VALUES(?,?,?,?)",(sid,user,json.dumps(payload,ensure_ascii=False,allow_nan=False),datetime.now(timezone.utc).isoformat()))
                if qualifies and not legacy_award:
                    inserted = c.execute(
                        "INSERT INTO growth_first_search_rewards (user, search_id) VALUES (?, ?) ON CONFLICT(user) DO NOTHING",
                        (user, sid),
                    )
                    if inserted.rowcount:
                        c.execute("UPDATE profiles SET xp=xp+5 WHERE user=?", (user,))
                c.execute("COMMIT")
            except Exception:
                c.execute("ROLLBACK"); raise
        return sid
    def selected_guidance(self,user,search_id,route_id,route_version=1):
        """Internal owner-scoped read; not a public navigation API/session start."""
        with self.db() as c:
            row=c.execute("SELECT payload FROM searches WHERE id=? AND user=?",(search_id,user)).fetchone()
        if not row: raise LookupError("해당 검색 기록이 없습니다.")
        payload=json.loads(row[0])
        candidate=next((r for r in payload['routes'] if r['id']==route_id),None)
        if candidate is None: raise LookupError("검색 결과에 없는 경로입니다.")
        context=payload.get('_navigation')
        if not context or context.get('schema')!=1 or context.get('route_source')!='REAL':
            raise ValueError("저장된 전체 안내가 없습니다. 기존 기록을 자동 보강하지 않습니다.")
        entry=context['routes'].get(route_id)
        if entry is None or entry.get('status')!='READY': raise ValueError("선택 경로의 전체 안내가 준비되지 않았습니다.")
        if type(route_version) is not int or route_version!=entry['route_version']: raise ValueError("경로 버전이 일치하지 않습니다.")
        try:
            snapshot=entry['snapshot']
            if content_digest(snapshot)!=entry['content_sha256'] or snapshot_from_raw(snapshot['raw_route'])!=snapshot or not matches_candidate(snapshot,candidate):
                raise ValueError()
        except (GuidanceUnavailable,ValueError,KeyError,TypeError):
            raise ValueError("저장 안내의 경로·내용 일치를 확인할 수 없습니다.") from None
        traffic = {'traffic_segments': entry['traffic_segments']} if entry.get('traffic_segments') else {}
        report = candidate.get("incidents")
        if report:
            try:
                fresh = datetime.fromisoformat(report["valid_until"]) > datetime.now(timezone.utc)
            except (KeyError, TypeError, ValueError):
                fresh = False
            traffic["incidents"] = report if fresh else {"status": "unavailable", "items": []}
        hotspots = (candidate.get("accident_hotspots") or {}).get("items", [])
        distances = {item["distance_m"] for item in hotspots
                     if type(item.get("distance_m")) is int and 0 <= item["distance_m"] <= candidate["distance_m"]}
        if distances:
            traffic["accident_hotspot_distances_m"] = sorted(distances)
        return {'schema':1,'search_id':search_id,'route_id':route_id,'route_version':entry['route_version'],
                'source_priority':entry.get('source_priority'),
                'route_source':'REAL','received_at':entry['received_at'],'provider_observed_at':entry['provider_observed_at'],
                'request_snapshot':context['request_snapshot'],'content_sha256':entry['content_sha256'],**snapshot,**traffic}

    def session(self,user,search_id,route_id):
        with self.db() as c:
            c.execute("BEGIN IMMEDIATE")
            try:
                row=c.execute("SELECT payload FROM searches WHERE id=? AND user=?",(search_id,user)).fetchone()
                if not row: raise LookupError("해당 검색 기록이 없습니다.")
                result=json.loads(row[0])
                if route_id not in [r["id"] for r in result["routes"]]: raise LookupError("검색 결과에 없는 경로입니다.")
                existing=c.execute("SELECT * FROM sessions WHERE user=? AND search_id=?",(user,search_id)).fetchone()
                if existing:
                    if existing["route_id"] != route_id: raise ValueError("이미 다른 경로로 이용을 시작했습니다.")
                    sid=existing["id"]
                else:
                    sid=str(uuid.uuid4())
                    c.execute("INSERT INTO sessions(id,user,search_id,route_id) VALUES(?,?,?,?)",(sid,user,search_id,route_id))
                c.execute("COMMIT")
                return {"session_id":sid, "verification":"SELF_REPORTED"}
            except Exception:
                c.execute("ROLLBACK"); raise
    def finish(self, user, sid):
        # The legacy HTTP endpoint has no server-confirmed LIVE evidence.
        return self.record_verified_finish(user, sid, VerifiedCompletion(
            location_source="MOCK", completion_kind="self_report",
            navigation_started=False, valid_location_received=False,
        ))

    def record_verified_finish(self, user, sid, completion: VerifiedCompletion):
        """Account for legacy sessions given evidence from trusted server code."""
        with self.db() as c:
            c.execute("BEGIN IMMEDIATE")
            try:
                row = c.execute(
                    "SELECT s.completed,q.payload FROM sessions s JOIN searches q "
                    "ON s.search_id=q.id AND s.user=q.user WHERE s.id=? AND s.user=?",
                    (sid,user),
                ).fetchone()
                if not row: raise LookupError("해당 이용 기록이 없습니다.")
                already_completed = bool(row["completed"])
                awarded = 0
                if not already_completed:
                    real_route = json.loads(row["payload"]).get("mode") == "REAL"
                    awarded, arrived = completion_reward(completion, real_route)
                    c.execute("UPDATE sessions SET completed=1 WHERE id=? AND user=?",(sid,user))
                    c.execute("UPDATE profiles SET xp=xp+?,completed=completed+? WHERE user=?", (awarded, int(arrived), user))
                    c.execute(
                        "INSERT INTO growth_finish_records VALUES(?,?,?,?,?,?,?)",
                        (sid, user, completion.completion_kind, completion.location_source, awarded,
                         json.dumps([p.model_dump() for p in completion.passages]), datetime.now(timezone.utc).isoformat()),
                    )
                result = {"awarded_xp": awarded, "already_completed": already_completed, **self.growth_snapshot(c, user)}
                c.execute("COMMIT")
                return result
            except Exception:
                c.execute("ROLLBACK"); raise

    def has_legacy_real_search(self, connection, user):
        # Older non-member servers could already award search XP without a ledger.
        return connection.execute("""
            SELECT 1 FROM searches
            WHERE user=? AND json_extract(payload, '$.mode')='REAL'
              AND json_array_length(payload, '$.routes')>0
            LIMIT 1
        """, (user,)).fetchone() is not None

    def growth_snapshot(self, connection, user, *, legacy_searches_paid=True, member=False):
        row = connection.execute("""
            SELECT xp,completed,EXISTS(SELECT 1 FROM growth_first_search_rewards WHERE user=profiles.user)
            FROM profiles WHERE user=?
        """, (user,)).fetchone()
        xp, completed, first_search = row if row is not None else (0, 0, False)
        if xp and legacy_searches_paid and not first_search:
            first_search = self.has_legacy_real_search(connection, user)
        snapshot = growth_summary(xp, completed, first_search=bool(first_search))
        if member:
            snapshot["avatar_kind"] = self._avatar_kind(connection, user)
            snapshot["achievements"].extend(member_avatar_achievements(xp))
            goals = next_member_achievements(bool(first_search), completed)
            snapshot["next_achievement"] = goals[0]
            snapshot["next_achievements"] = goals
        return snapshot

    def growth(self, user, *, legacy_searches_paid=True, member=False):
        with self.db() as c:
            return self.growth_snapshot(c, user, legacy_searches_paid=legacy_searches_paid, member=member)
