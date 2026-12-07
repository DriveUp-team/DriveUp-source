"""Authenticated navigation sessions with arrival-only passage settlement."""
import asyncio
import hashlib
import json
import logging
import math
import time
from collections import OrderedDict
from dataclasses import asdict
from datetime import datetime, timezone
from functools import partial
from itertools import pairwise

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import Field

from .models import Model, Point
from .member_growth import record_member_reward
from .navigation_passages import plan_loader
from . import trip_distance
from .trip_distance import metres as _distance
from .navigation_attempts import AttemptConflict, END_STATES, EndState, LocationSource, NavigationAttemptStore
from .navigation_reroute import RerouteUnavailable, prepare_saved_reroute

PREFIX = "/api/v1/navigation/sessions"
ARRIVAL_RADIUS_M = 70
_logger = logging.getLogger("uvicorn.error").getChild("member_navigation")


class NavigationPositionRejected(AttemptConflict):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


class StartNavigation(Model):
    request_id: str = Field(pattern=r"^[a-zA-Z0-9-]{1,80}$")
    search_id: str = Field(min_length=1, max_length=80)
    route_id: str = Field(min_length=1, max_length=128)
    location_source: LocationSource


class Version(Model):
    route_version: int = Field(strict=True, gt=0, lt=1_000_000)


class Fix(Point):
    latitude: float = Field(strict=True, ge=-90, le=90)
    longitude: float = Field(strict=True, ge=-180, le=180)
    accuracy_m: float = Field(strict=True, gt=0, le=30)
    observed_at_ms: int = Field(strict=True, gt=0)


class MatchedNavigation(Version):
    fix: Fix


class PassageFix(Fix):
    accuracy_m: float = Field(strict=True, gt=0)
    speed_mps: float | None = Field(default=None, strict=True, ge=0)
    speed_accuracy_mps: float | None = Field(default=None, strict=True, ge=0)


class PassageSamples(Version):
    fixes: list[PassageFix] = Field(min_length=1, max_length=24)


class FinishNavigation(Version):
    outcome: EndState
    # Client-reported, recent location evidence; never persisted or called verified driving.
    fixes: list[Fix] = Field(default_factory=list, max_length=3)


class RerouteNavigation(Version):
    request_id: str = Field(pattern=r"^[a-zA-Z0-9-]{1,80}$")
    generation: int = Field(strict=True, ge=0)
    fix: Fix
    course_deg: int | None = Field(default=None, strict=True, ge=0, lt=360)


def _on_route(point, raw):
    # Match against road segments, never against the old departure alone.
    lon, lat = point
    x_scale = math.cos(math.radians(lat)) * math.pi / 180 * 6371000
    y_scale = math.pi / 180 * 6371000
    for section in raw["sections"]:
        for road in section["roads"]:
            vertices = road["vertexes"]
            points = [((x - lon) * x_scale, (y - lat) * y_scale)
                      for x, y in zip(vertices[::2], vertices[1::2], strict=True)]
            for (x, y), (end_x, end_y) in pairwise(points):
                dx, dy = end_x - x, end_y - y
                length_sq = dx * dx + dy * dy
                fraction = max(0., min(1., -(x * dx + y * dy) / length_sq)) if length_sq else 0.
                if math.hypot(x + fraction * dx, y + fraction * dy) <= 25:
                    return True
    return False


def _fresh(fixes, now):
    stamps = [f.observed_at_ms for f in fixes]
    if len(set(stamps)) != len(stamps) or stamps != sorted(stamps):
        raise NavigationPositionRejected("POSITION_INVALID")
    if any(not -1000 <= now * 1000 - stamp <= 5000 for stamp in stamps):
        raise NavigationPositionRejected("POSITION_STALE")


class MemberNavigationStore(NavigationAttemptStore):
    """Own additive tables; existing profiles/searches/sessions/growth schema is unchanged."""
    def __init__(self, store, *, clock=time.time, speed_limits=None, school_zones=None):
        self.clock = clock
        self.distance_anchors = OrderedDict()
        self.passage_plan = plan_loader(store, speed_limits, school_zones)
        super().__init__(store)
        with store.db() as c:
            c.executescript("""
                CREATE TABLE IF NOT EXISTS member_navigation_records(
                    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
                    attempt_id TEXT NOT NULL UNIQUE,
                    user TEXT NOT NULL,
                    started_at REAL NOT NULL,
                    finished_at REAL,
                    completion_id TEXT UNIQUE,
                    last_reroute_at REAL
                );
                CREATE INDEX IF NOT EXISTS member_navigation_history
                    ON member_navigation_records(user, sequence DESC);
                CREATE TABLE IF NOT EXISTS member_navigation_distance(
                    attempt_id TEXT PRIMARY KEY, meters REAL NOT NULL, pairs INTEGER NOT NULL,
                    partial INTEGER NOT NULL, last_stamp INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS member_navigation_cursor(
                    attempt_id TEXT PRIMARY KEY, state TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS member_navigation_passages(
                    attempt_id TEXT NOT NULL, passage_id TEXT NOT NULL, kind TEXT NOT NULL,
                    PRIMARY KEY(attempt_id,passage_id)
                );
                CREATE TABLE IF NOT EXISTS member_navigation_reward_detail(
                    attempt_id TEXT PRIMARY KEY, breakdown TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS member_navigation_requests(
                    attempt_id TEXT NOT NULL,
                    request_id TEXT NOT NULL,
                    fingerprint TEXT NOT NULL,
                    generation INTEGER NOT NULL,
                    reserved_at REAL NOT NULL,
                    status TEXT NOT NULL CHECK(status IN ('PENDING','APPLIED','FAILED')),
                    applied_version INTEGER,
                    PRIMARY KEY(attempt_id, request_id),
                    UNIQUE(attempt_id, generation)
                );
            """)

    def _read(self, connection, user, attempt_id):
        attempt = super()._read(connection, user, attempt_id)
        if connection.execute("SELECT 1 FROM member_navigation_records WHERE user=? AND attempt_id=?",
                              (user, attempt_id)).fetchone() is None:
            raise LookupError("회원 안내를 찾을 수 없습니다.")
        return attempt

    def _record_start(self, c, user, attempt_id):
        c.execute("INSERT INTO member_navigation_records(attempt_id,user,started_at) VALUES(?,?,?)",
                  (attempt_id, user, self.clock()))

    def _set_state(self, connection, user, attempt_id, state):
        attempt = super()._set_state(connection, user, attempt_id, state)
        if state == "NAVIGATING" and attempt.location_source == "LIVE" and attempt.route_version == 1:
            connection.execute("INSERT OR IGNORE INTO member_navigation_cursor VALUES(?,?)",
                               (attempt.id, json.dumps({"stamp": int(self.clock() * 1000) - 1})))
        return attempt

    def _record_fixes(self, c, attempt, fixes):
        if fixes and attempt.location_source == "LIVE":
            trip_distance.observe(c, attempt.id, fixes, self.clock(), self.distance_anchors)

    def _record_finish(self, c, user, attempt):
        trip_distance.close(c, attempt.id, self.clock(), self.distance_anchors)
        completion_id = "navigation-completion/" + attempt.id
        c.execute("""UPDATE member_navigation_records SET finished_at=?, completion_id=?
                     WHERE user=? AND attempt_id=?""",
                  (self.clock(), completion_id, user, attempt.id))
        record_member_reward(self.store, c, user, attempt, completion_id)
        self._clear_passages(c, attempt.id)

    @staticmethod
    def _clear_passages(c, attempt_id):
        c.execute("DELETE FROM member_navigation_cursor WHERE attempt_id=?", (attempt_id,))
        c.execute("DELETE FROM member_navigation_passages WHERE attempt_id=?", (attempt_id,))

    def _record_reroute(self, c, user, attempt):
        self._clear_passages(c, attempt.id)
        c.execute("""UPDATE member_navigation_requests SET status='APPLIED', applied_version=?
                     WHERE attempt_id=? AND generation=? AND status='PENDING'""",
                  (attempt.route_version, attempt.id, attempt.reroute_generation))

    def get_active(self, user):
        with self.store.db() as c:
            row = c.execute("""SELECT a.id FROM navigation_attempts a
                JOIN member_navigation_records m ON m.attempt_id=a.id AND m.user=a.user
                WHERE a.user=? AND a.state IN ('READY','NAVIGATING','REROUTING')""", (user,)).fetchone()
            return self._read(c, user, row[0]) if row else None

    def describe(self, user, attempt):
        with self.store.db() as c:
            row = c.execute("""
                SELECT m.*, r.awarded_xp, d.breakdown, t.meters,t.pairs,t.partial
                FROM member_navigation_records m
                LEFT JOIN growth_member_rewards r ON r.completion_id=m.completion_id
                    AND r.attempt_id=m.attempt_id AND r.user=m.user
                LEFT JOIN member_navigation_reward_detail d ON d.attempt_id=m.attempt_id
                LEFT JOIN member_navigation_distance t ON t.attempt_id=m.attempt_id
                WHERE m.user=? AND m.attempt_id=?
            """, (user, attempt.id)).fetchone()
        bundle = self.store.selected_guidance(user, attempt.search_id, attempt.route_id, 1)
        summary = bundle["raw_route"]["summary"]
        ended = attempt.state in END_STATES
        awarded_xp = row["awarded_xp"] if ended else None
        reward_status = "NOT_CONNECTED" if awarded_xp is None else "AWARDED" if awarded_xp else "NO_REWARD"
        def timestamp(value):
            return datetime.fromtimestamp(value, timezone.utc).isoformat() if value is not None else None
        return {**asdict(attempt), "started_at": timestamp(row["started_at"]),
                "finished_at": timestamp(row["finished_at"]) if ended else None,
                "completion_id": row["completion_id"] if ended else None, "route_source": "REAL",
                "completion_kind": attempt.state if ended else None,
                "distance_m": summary["distance"], "duration_sec": summary["duration"],
                "distance_kind": "PLANNED_ROUTE", "location_evidence": "CLIENT_REPORTED",
                "driven_distance_m": round(row["meters"]) if row["pairs"] else None,
                "driven_distance_partial": bool(row["pairs"] and row["partial"]),
                "supports_distance_samples": True,
                "reward_status": reward_status, "awarded_xp": awarded_xp,
                **({"reward_breakdown": json.loads(row["breakdown"])} if ended and row["breakdown"] else {}),
                "supports_passage_samples": True,
                "resume_requires_location_check": not ended, "supports_reroute_course": True}

    def history(self, user, *, before=None, limit=20):
        with self.store.db() as c:
            rows = c.execute("""SELECT m.attempt_id,m.sequence FROM member_navigation_records m
                JOIN navigation_attempts a ON a.id=m.attempt_id AND a.user=m.user
                WHERE m.user=? AND m.finished_at IS NOT NULL AND a.state IN ('ARRIVAL_ESTIMATED','REPLAY_FINISHED')
                AND (? IS NULL OR m.sequence<?) ORDER BY m.sequence DESC LIMIT ?""",
                             (user, before, before, limit+1)).fetchall()
        items = [self.describe(user, self.get(user, row["attempt_id"])) for row in rows[:limit]]
        return {"items": items, "next_cursor": rows[limit-1]["sequence"] if len(rows) > limit else None}

    def bundle(self, user, attempt, speed_limits=None):
        if attempt.state in END_STATES:
            raise AttemptConflict("종료된 안내는 재개할 수 없습니다.")
        bundle = self.store.selected_guidance(user, attempt.search_id, attempt.route_id, 1)
        if speed_limits is not None and attempt.location_source == "LIVE":
            bundle = {**bundle, "speed_limits": speed_limits(bundle["raw_route"])}
        # Storage versions belong to searches. Navigation versions span reroutes.
        return {**bundle, "route_version": attempt.route_version, "stored_route_version": 1,
                "navigation_attempt_id": attempt.id, "location_source": attempt.location_source}

    def matched(self, user, attempt_id, body):
        attempt = self.get(user, attempt_id)
        if attempt.location_source == "LIVE":
            _fresh([body.fix], self.clock())
            bundle = self.bundle(user, attempt)
            if not _on_route((body.fix.longitude, body.fix.latitude), bundle["raw_route"]):
                raise NavigationPositionRejected("POSITION_OFF_ROUTE")
        return self.mark_navigating(user, attempt_id, body.route_version, fixes=[body.fix])

    def samples(self, user, attempt_id, body):
        attempt = self.get(user, attempt_id)
        if (attempt.state != "NAVIGATING" or attempt.location_source != "LIVE" or
                attempt.route_version != body.route_version):
            raise AttemptConflict("현재 경로의 실시간 안내 중에만 위치를 확인할 수 있습니다.")
        stamps = [f.observed_at_ms for f in body.fixes]
        if any(b <= a for a, b in pairwise(stamps)):
            raise NavigationPositionRejected("POSITION_INVALID")
        # Geospatial lookups (including a cold road index) must run outside the write lock.
        plan = self.passage_plan(user, attempt.search_id, attempt.route_id) if attempt.route_version == 1 else None
        with self._transaction() as c:
            if self._current(c, user, attempt_id, body.route_version) != attempt:
                raise AttemptConflict("안내 상태가 바뀌었습니다.")
            self._record_fixes(c, attempt, body.fixes)
            if plan is None:
                return {"accepted": True}
            row = c.execute("SELECT state FROM member_navigation_cursor WHERE attempt_id=?", (attempt_id,)).fetchone()
            state = json.loads(row[0]) if row else {}
            started_at = c.execute("SELECT started_at FROM member_navigation_records WHERE attempt_id=?",
                                   (attempt_id,)).fetchone()[0]
            earned = plan.crossed(state, body.fixes, started_at * 1000, self.clock() * 1000)
            c.executemany("INSERT OR IGNORE INTO member_navigation_passages VALUES(?,?,?)",
                          ((attempt_id, item.passage_id, item.kind) for item in earned))
            c.execute("""INSERT INTO member_navigation_cursor VALUES(?,?) ON CONFLICT(attempt_id)
                         DO UPDATE SET state=excluded.state""", (attempt_id, json.dumps(state)))
        return {"accepted": True}

    def end(self, user, attempt_id, body):
        attempt = self.get(user, attempt_id)
        if body.outcome == "ARRIVAL_ESTIMATED" and attempt.state not in END_STATES:
            if not body.fixes:
                raise AttemptConflict("도착을 확인할 현재 위치가 필요합니다.")
            latest = body.fixes[-1]
            _fresh([latest], self.clock())
            if latest.accuracy_m > 20:
                raise AttemptConflict("정확한 위치가 필요합니다.")
            bundle = self.bundle(user, attempt)
            dest = bundle["request_snapshot"]["destination"]
            if _distance((latest.longitude, latest.latitude), (dest["longitude"], dest["latitude"])) > ARRIVAL_RADIUS_M + 1e-7:
                raise AttemptConflict(f"목적지 {ARRIVAL_RADIUS_M}m 이내에서 도착을 확인해 주세요.")
        return self.finish(user, attempt_id, body.route_version, body.outcome,
                           fixes=body.fixes if body.outcome == "ARRIVAL_ESTIMATED" else ())

    def reserve(self, user, attempt_id, body):
        # Preserve the fingerprint of requests received before optional course support.
        fingerprint = hashlib.sha256(body.model_dump_json(exclude_none=True).encode()).hexdigest()
        now = self.clock()
        with self._transaction() as c:
            attempt = self._read(c, user, attempt_id)
            old = c.execute("SELECT * FROM member_navigation_requests WHERE attempt_id=? AND request_id=?",
                            (attempt_id, body.request_id)).fetchone()
            if old is not None:
                if old["fingerprint"] != fingerprint:
                    raise AttemptConflict("같은 요청 ID의 입력이 다릅니다.")
                if old["status"] == "APPLIED" and old["applied_version"] == attempt.route_version and attempt.state not in END_STATES:
                    return attempt, True, attempt.state
                raise AttemptConflict("처리 중이거나 더 이상 유효하지 않은 요청입니다.")
            attempt = self._current(c, user, attempt_id, body.route_version)
            if attempt.location_source != "LIVE" or attempt.state not in ("READY", "NAVIGATING", "REROUTING"):
                raise AttemptConflict("실제 위치 안내 중에만 재탐색할 수 있습니다.")
            if attempt.reroute_generation != body.generation:
                raise AttemptConflict("더 최신 재탐색 요청이 있습니다.")
            last = c.execute("SELECT last_reroute_at FROM member_navigation_records WHERE attempt_id=?", (attempt_id,)).fetchone()[0]
            pending = c.execute("SELECT reserved_at FROM member_navigation_requests WHERE attempt_id=? AND generation=? AND status='PENDING'",
                                (attempt_id, attempt.reroute_generation)).fetchone()
            if (last is not None and now-last < 10) or (pending is not None and now-pending[0] < 65):
                raise RerouteBusy()
            _fresh([body.fix], now)
            if attempt.state == "NAVIGATING":
                self._record_fixes(c, attempt, [body.fix])
            c.execute("UPDATE navigation_attempts SET state='REROUTING',reroute_generation=reroute_generation+1 WHERE user=? AND id=?", (user, attempt_id))
            c.execute("UPDATE member_navigation_records SET last_reroute_at=? WHERE attempt_id=?", (now, attempt_id))
            c.execute("INSERT INTO member_navigation_requests(attempt_id,request_id,fingerprint,generation,reserved_at,status) VALUES(?,?,?,?,?,'PENDING')",
                      (attempt_id, body.request_id, fingerprint, attempt.reroute_generation+1, now))
            previous = "READY" if attempt.state == "READY" else "NAVIGATING"
            return self._read(c, user, attempt_id), False, previous

    def fail_request(self, user, attempt_id, generation, previous):
        with self._transaction() as c:
            attempt = self._read(c, user, attempt_id)
            failed = c.execute("""UPDATE member_navigation_requests SET status='FAILED'
                                  WHERE attempt_id=? AND generation=? AND status='PENDING'""",
                               (attempt_id, generation))
            if failed.rowcount and attempt.state == "REROUTING" and attempt.reroute_generation == generation:
                self._set_state(c, user, attempt_id, previous)


class RerouteBusy(ValueError):
    pass


class PrivateNavigationRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()
        operation = self.path.rsplit("/", 1)[-1]

        async def run(request):
            started = time.monotonic()

            def rejected(status, detail, reason, **headers):
                if operation in {"matched", "reroute"}:
                    _logger.warning("navigation_request operation=%s reason=%s status=%d elapsed_ms=%d",
                                    operation, reason, status, (time.monotonic() - started) * 1000)
                    headers["X-DriveUp-Navigation-Reason"] = reason
                return HTTPException(status, detail, headers=headers)

            try:
                return await handler(request)
            except RequestValidationError as error:
                reason = "POSITION_INVALID" if any(item["loc"][:2] == ("body", "fix")
                                                   for item in error.errors()) else "INVALID_REQUEST"
                raise rejected(422, "안내 요청 형식을 확인해 주세요.", reason) from None
            except RerouteBusy:
                raise rejected(429, "진행 중인 요청이나 재탐색 간격을 확인해 주세요.", "RETRY_LATER",
                               **{"Retry-After": "10"}) from None
            except LookupError:
                raise rejected(404, "본인 안내 또는 선택 경로를 찾을 수 없습니다.", "NOT_FOUND") from None
            except RerouteUnavailable as error:
                if str(error) == "PROVIDER_UNAVAILABLE":
                    raise rejected(502, "경로 공급자 요청을 완료하지 못했습니다.", "PROVIDER_UNAVAILABLE") from None
                raise rejected(409, "현재 안내의 새 경로를 준비하지 못했습니다.", "ROUTE_UNAVAILABLE") from None
            except NavigationPositionRejected as error:
                raise rejected(409, "현재 안내 상태·경로 버전·위치 조건을 확인해 주세요.", error.reason) from None
            except ValueError:
                raise rejected(409, "현재 안내 상태·경로 버전·위치 조건을 확인해 주세요.", "ROUTE_STATE") from None
            except TimeoutError:
                raise rejected(504, "재탐색 응답 시간이 초과됐습니다.", "TIMEOUT") from None
        return run


def member_navigation_router(who, collector, *, its_overlay=None, incident_lookup=None, speed_limits=None):
    router = APIRouter(prefix=PREFIX, route_class=PrivateNavigationRoute, tags=["member-navigation"])

    def navigation(request: Request):
        return request.app.state.member_navigation

    @router.post("")
    def start(body: StartNavigation, user=Depends(who), store=Depends(navigation)):
        return store.describe(user, store.start(user, body.request_id, body.search_id, body.route_id, body.location_source))

    @router.get("")
    def history(before: int | None = Query(default=None, gt=0), limit: int = Query(default=20, ge=1, le=100),
                user=Depends(who), store=Depends(navigation)):
        return store.history(user, before=before, limit=limit)

    @router.get("/active")
    def active(user=Depends(who), store=Depends(navigation)):
        attempt = store.get_active(user)
        return {"attempt": store.describe(user, attempt) if attempt is not None else None}

    @router.get("/{attempt_id}")
    def read(attempt_id: str, user=Depends(who), store=Depends(navigation)):
        return store.describe(user, store.get(user, attempt_id))

    @router.get("/{attempt_id}/guidance")
    def guidance(attempt_id: str, user=Depends(who), store=Depends(navigation)):
        return store.bundle(user, store.get(user, attempt_id), speed_limits)

    @router.post("/{attempt_id}/matched")
    def matched(attempt_id: str, body: MatchedNavigation, user=Depends(who), store=Depends(navigation)):
        return store.describe(user, store.matched(user, attempt_id, body))

    @router.post("/{attempt_id}/finish")
    def finish(attempt_id: str, body: FinishNavigation, user=Depends(who), store=Depends(navigation)):
        return store.describe(user, store.end(user, attempt_id, body))

    @router.post("/{attempt_id}/samples")
    def samples(attempt_id: str, body: PassageSamples, user=Depends(who), store=Depends(navigation)):
        return store.samples(user, attempt_id, body)

    @router.post("/{attempt_id}/reroute")
    async def reroute(attempt_id: str, body: RerouteNavigation, user=Depends(who), store=Depends(navigation)):
        pending, cached, previous = store.reserve(user, attempt_id, body)
        if not cached:
            try:
                prepared = await asyncio.wait_for(prepare_saved_reroute(
                    store.store, user, pending.search_id, pending.route_id, 1,
                    Point(latitude=body.fix.latitude, longitude=body.fix.longitude),
                    collect=collector if body.course_deg is None else partial(collector, course_deg=body.course_deg),
                    is_current=lambda: store.get(user, attempt_id) == pending, its_overlay=its_overlay,
                    incident_lookup=incident_lookup), timeout=60)
                pending = store.apply_reroute(user, attempt_id, body.route_version, pending.reroute_generation, prepared)
            except BaseException:
                store.fail_request(user, attempt_id, pending.reroute_generation, previous)
                raise
        if store.get(user, attempt_id) != pending:
            raise AttemptConflict("요청 처리 뒤 안내 상태가 바뀌었습니다.")
        from starlette.concurrency import run_in_threadpool
        bundle = await run_in_threadpool(store.bundle, user, pending, speed_limits)
        if store.get(user, attempt_id) != pending:
            raise AttemptConflict("요청 처리 뒤 안내 상태가 바뀌었습니다.")
        return {"request_id": body.request_id, "attempt": store.describe(user, pending), "bundle": bundle}

    return router
