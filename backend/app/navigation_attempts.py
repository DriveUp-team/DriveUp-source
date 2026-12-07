"""Opt-in local storage for guidance attempts, using the existing saved route checks."""
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Literal
from uuid import uuid4

from .navigation_reroute import PreparedReroute
from .store import Store

LocationSource = Literal["LIVE", "REPLAY"]
EndState = Literal["ABORTED", "ARRIVAL_ESTIMATED", "REPLAY_FINISHED"]
END_STATES = {"ABORTED", "ARRIVAL_ESTIMATED", "REPLAY_FINISHED"}


class AttemptConflict(ValueError):
    """A stale request or an invalid state transition."""


@dataclass(frozen=True)
class NavigationAttempt:
    id: str
    search_id: str
    route_id: str
    route_version: int
    location_source: LocationSource
    state: str
    reroute_generation: int


class NavigationAttemptStore:
    def __init__(self, store: Store):
        self.store = store
        with store.db() as connection:
            connection.executescript("""
                CREATE TABLE IF NOT EXISTS navigation_attempts(
                    id TEXT PRIMARY KEY,
                    user TEXT NOT NULL,
                    start_request_id TEXT NOT NULL,
                    initial_search_id TEXT NOT NULL,
                    initial_route_id TEXT NOT NULL,
                    search_id TEXT NOT NULL,
                    route_id TEXT NOT NULL,
                    route_version INTEGER NOT NULL DEFAULT 1 CHECK(route_version > 0),
                    location_source TEXT NOT NULL CHECK(location_source IN ('LIVE', 'REPLAY')),
                    state TEXT NOT NULL DEFAULT 'READY' CHECK(state IN
                        ('READY', 'NAVIGATING', 'REROUTING', 'ABORTED', 'ARRIVAL_ESTIMATED', 'REPLAY_FINISHED')),
                    reroute_generation INTEGER NOT NULL DEFAULT 0 CHECK(reroute_generation >= 0),
                    UNIQUE(user, start_request_id)
                );
                CREATE UNIQUE INDEX IF NOT EXISTS one_active_navigation_attempt
                    ON navigation_attempts(user) WHERE state IN ('READY', 'NAVIGATING', 'REROUTING');
            """)

    @contextmanager
    def _transaction(self):
        with self.store.db() as connection:
            connection.execute("BEGIN IMMEDIATE")
            yield connection
            connection.commit()
            # Store.db closes the connection and rolls back if a transition raises.

    @staticmethod
    def _snapshot(row):
        return NavigationAttempt(
            row["id"], row["search_id"], row["route_id"], row["route_version"],
            row["location_source"], row["state"], row["reroute_generation"],
        )

    def _read(self, connection, user, attempt_id):
        row = connection.execute(
            "SELECT * FROM navigation_attempts WHERE user=? AND id=?", (user, attempt_id),
        ).fetchone()
        if row is None:
            raise LookupError("안내 시도를 찾을 수 없습니다.")
        return self._snapshot(row)

    def get(self, user, attempt_id):
        with self.store.db() as connection:
            return self._read(connection, user, attempt_id)

    def _active(self, connection, user):
        row = connection.execute(
            "SELECT * FROM navigation_attempts WHERE user=? AND state IN ('READY', 'NAVIGATING', 'REROUTING')",
            (user,),
        ).fetchone()
        return self._snapshot(row) if row is not None else None

    def get_active(self, user):
        """Read the owner's unresolved attempt without resuming navigation."""
        with self.store.db() as connection:
            return self._active(connection, user)

    def start(self, user, request_id, search_id, route_id, location_source: LocationSource):
        if not isinstance(request_id, str) or not 1 <= len(request_id) <= 80:
            raise ValueError("안내 시작 요청 ID를 확인해 주세요.")
        if location_source not in ("LIVE", "REPLAY"):
            raise ValueError("위치 출처를 확인해 주세요.")
        with self._transaction() as connection:
            existing = connection.execute(
                "SELECT * FROM navigation_attempts WHERE user=? AND start_request_id=?",
                (user, request_id),
            ).fetchone()
            if existing is not None:
                if (existing["initial_search_id"], existing["initial_route_id"], existing["location_source"]) != (
                    search_id, route_id, location_source,
                ):
                    raise AttemptConflict("같은 시작 요청 ID의 입력이 다릅니다.")
                return self._read(connection, user, existing["id"])
            self.store.selected_guidance(user, search_id, route_id, 1)
            if self._active(connection, user) is not None:
                raise AttemptConflict("기존 안내를 먼저 종료해 주세요.")
            attempt_id = str(uuid4())
            connection.execute(
                """INSERT INTO navigation_attempts
                   (id, user, start_request_id, initial_search_id, initial_route_id, search_id, route_id, location_source)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (attempt_id, user, request_id, search_id, route_id, search_id, route_id, location_source),
            )
            self._record_start(connection, user, attempt_id)
            return self._read(connection, user, attempt_id)

    def _record_start(self, connection, user, attempt_id):
        """Optional metadata, in the same transaction as the state transition."""

    def _record_reroute(self, connection, user, attempt):
        """Optional durable request result, in the route application transaction."""

    def _record_finish(self, connection, user, attempt):
        """Optional completion record, in the termination transaction."""

    def _record_fixes(self, connection, attempt, fixes):
        """Optional observations stored in the state transition transaction."""

    def _current(self, connection, user, attempt_id, route_version):
        attempt = self._read(connection, user, attempt_id)
        if type(route_version) is not int or attempt.route_version != route_version:
            raise AttemptConflict("안내 경로 버전이 바뀌었습니다.")
        return attempt

    def _set_state(self, connection, user, attempt_id, state):
        connection.execute(
            "UPDATE navigation_attempts SET state=? WHERE user=? AND id=?", (state, user, attempt_id),
        )
        return self._read(connection, user, attempt_id)

    def mark_navigating(self, user, attempt_id, route_version, *, fixes=()):
        """The caller confirms current location matching before this transition."""
        with self._transaction() as connection:
            attempt = self._current(connection, user, attempt_id, route_version)
            if attempt.state not in ("READY", "NAVIGATING"):
                raise AttemptConflict("준비 상태의 안내만 시작할 수 있습니다.")
            self._record_fixes(connection, attempt, fixes)
            if attempt.state == "NAVIGATING":
                return attempt
            return self._set_state(connection, user, attempt_id, "NAVIGATING")

    def begin_reroute(self, user, attempt_id, route_version, expected_generation):
        """Reserve a server generation before collection. Retries use the current generation."""
        with self._transaction() as connection:
            attempt = self._current(connection, user, attempt_id, route_version)
            if attempt.location_source != "LIVE" or attempt.state not in ("NAVIGATING", "REROUTING"):
                raise AttemptConflict("실제 위치 안내 중에만 재탐색할 수 있습니다.")
            if type(expected_generation) is not int or attempt.reroute_generation != expected_generation:
                raise AttemptConflict("더 최신 재탐색 요청이 있습니다.")
            connection.execute(
                """UPDATE navigation_attempts SET state='REROUTING', reroute_generation=reroute_generation+1
                   WHERE user=? AND id=?""",
                (user, attempt_id),
            )
            return self._read(connection, user, attempt_id)

    def apply_reroute(self, user, attempt_id, route_version, generation, prepared: PreparedReroute):
        with self._transaction() as connection:
            attempt = self._current(connection, user, attempt_id, route_version)
            if (
                attempt.state != "REROUTING" or type(generation) is not int
                or attempt.reroute_generation != generation
            ):
                raise AttemptConflict("현재 재탐색 요청의 결과가 아닙니다.")
            if (prepared.base_search_id, prepared.base_route_id, prepared.base_stored_version) != (
                attempt.search_id, attempt.route_id, 1,
            ):
                raise AttemptConflict("재탐색의 기준 경로가 바뀌었습니다.")
            search_id, route_id = prepared.guidance["search_id"], prepared.guidance["route_id"]
            if search_id == attempt.search_id:
                raise AttemptConflict("새로 준비한 검색의 경로가 필요합니다.")
            base = self.store.selected_guidance(user, attempt.search_id, attempt.route_id, 1)
            next_route = self.store.selected_guidance(user, search_id, route_id, 1)
            original_context = base["request_snapshot"]
            next_context = next_route["request_snapshot"]
            if any(next_context[field] != original_context[field] for field in ("destination", "preferences")):
                raise AttemptConflict("재탐색의 목적지나 성향이 기존 안내와 다릅니다.")
            connection.execute(
                """UPDATE navigation_attempts
                   SET search_id=?, route_id=?, route_version=route_version+1, state='READY'
                   WHERE user=? AND id=?""",
                (search_id, route_id, user, attempt_id),
            )
            updated = self._read(connection, user, attempt_id)
            self._record_reroute(connection, user, updated)
            return updated

    def finish(self, user, attempt_id, route_version, outcome: EndState, *, fixes=()):
        if outcome not in END_STATES:
            raise ValueError("안내 종료 종류를 확인해 주세요.")
        with self._transaction() as connection:
            attempt = self._read(connection, user, attempt_id)
            if (
                type(route_version) is not int or not 1 <= route_version <= attempt.route_version
                or (outcome != "ABORTED" and route_version != attempt.route_version)
            ):
                raise AttemptConflict("안내 경로 버전이 바뀌었습니다.")
            # Explicit stop applies to the whole attempt, even if a reroute just advanced its version.
            if attempt.state == outcome:
                return attempt
            if attempt.state in END_STATES:
                raise AttemptConflict("이미 다른 상태로 종료됐습니다.")
            if outcome != "ABORTED":
                expected_source = "LIVE" if outcome == "ARRIVAL_ESTIMATED" else "REPLAY"
                if attempt.location_source != expected_source or attempt.state != "NAVIGATING":
                    raise AttemptConflict("안내 상태와 종료 종류가 일치하지 않습니다.")
            self._record_fixes(connection, attempt, fixes)
            ended = self._set_state(connection, user, attempt_id, outcome)
            self._record_finish(connection, user, ended)
            return ended
