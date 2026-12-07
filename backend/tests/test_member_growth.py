"""Exercise the real account and navigation API using a local database and provider doubles."""
import asyncio
import math
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import sqlite3

import httpx
import pytest
from fastapi.testclient import TestClient

from app import kakao, main, member_navigation
from app.guidance import navigation_context
from app.its_traffic import TrafficUnavailable
from app.main import create_app
from app.models import AnalyzeRequest
from app.navigation_reroute import RerouteUnavailable, prepare_saved_reroute
from app.routing import compare
from app.store import Store
from app.user_auth import SupabaseUserAuth


NOW = 1_800_000_000
PREFIX = "/api/v1/navigation/sessions"
AVATAR = "/api/v1/avatar"
USERS = {
    "test.member.one": "11111111-1111-4111-8111-111111111111",
    "test.member.two": "22222222-2222-4222-8222-222222222222",
}
REQUEST = {
    "origin": {"latitude": 37.0, "longitude": 127.0},
    "destination": {"latitude": 37.002, "longitude": 127.0},
}
OWNER = "supabase:" + USERS["test.member.one"]


def headers(token="test.member.one"):
    return {"Authorization": f"Bearer {token}", "X-Demo-User": "demo3"}


def provider_user(request):
    assert request.url.path == "/auth/v1/user"
    user_id = USERS.get(request.headers["Authorization"].removeprefix("Bearer "))
    if user_id is None:
        return httpx.Response(401)
    return httpx.Response(200, json={"id": user_id, "role": "authenticated", "is_anonymous": False})


def raw_route():
    return {
        "result_code": 0,
        "summary": {"distance": 200, "duration": 30},
        "sections": [{
            "distance": 200,
            "roads": [{"distance": 200, "duration": 30, "traffic_state": 4,
                       "traffic_speed": 30, "vertexes": [127.0, 37.0, 127.0, 37.002]}],
            "guides": [
                {"type": 100, "guidance": "출발", "x": 127.0, "y": 37.0,
                 "distance": 0, "duration": 0, "road_index": 0},
                {"type": 101, "guidance": "목적지", "x": 127.0, "y": 37.002,
                 "distance": 200, "duration": 30, "road_index": -1},
            ],
        }],
    }


def routes():
    return kakao.parse_candidates({"routes": [raw_route()]}, "RECOMMEND",
                                  received_at="2026-11-17T01:00:00+00:00")[0]


@pytest.fixture
def member_app(tmp_path, monkeypatch):
    db_path = tmp_path / "members.db"
    auth = SupabaseUserAuth("https://unit-test.supabase.co", "sb_publishable_test_only",
                            httpx.MockTransport(provider_user))

    async def collect(*args):
        return routes(), {"request_count": 1, "request_success_count": 1, "parse_failures": {}}

    monkeypatch.setattr(kakao, "collect_with_metrics", collect)

    def app(*, its_overlay=None, incident_lookup=None, speed_limits=None, school_zones=None,
            navigation_collector=collect):
        return create_app(db_path, "kakao", user_auth=auth, navigation_collector=navigation_collector,
                          its_overlay=its_overlay, incident_lookup=incident_lookup,
                          speed_limits=speed_limits, school_zones=school_zones)

    return app, db_path


def analyze(client, account=None):
    response = client.post("/api/v1/routes/analyze", json=REQUEST,
                           headers=headers() if account is None else account)
    assert response.status_code == 200
    return response.json()


def start(client, search, source="LIVE", request_id="test-start", route_id=None):
    response = client.post(PREFIX, headers=headers(), json={
        "search_id": search["search_id"], "route_id": route_id if route_id is not None else search["routes"][0]["id"],
        "location_source": source, "request_id": request_id,
    })
    assert response.status_code == 200
    return PREFIX + "/" + response.json()["id"]


def fix(place, age=0):
    return {**REQUEST[place], "accuracy_m": 10, "observed_at_ms": NOW * 1000 - age}


@pytest.mark.parametrize("course", [None, 0, 271])
def test_reroute_sends_course_to_all_kakao_priorities(tmp_path, monkeypatch, course):
    auth = SupabaseUserAuth("https://unit-test.supabase.co", "sb_publishable_test_only",
                            httpx.MockTransport(provider_user))
    monkeypatch.setattr(main, "SupabaseUserAuth", lambda *_: auth)
    for name, value in {
        "DRIVEUP_MODE": "kakao", "DRIVEUP_AUTH_MODE": "supabase", "DRIVEUP_MEMBER_NAVIGATION": "1",
        "DRIVEUP_DB_PATH": str(tmp_path / "heading.db"), "KAKAO_REST_API_KEY": "fixture",
    }.items():
        monkeypatch.setenv(name, value)
    requests = []

    async def directions(client, url, key, params):
        requests.append((params["priority"], params["origin"]))
        return {"routes": [raw_route()]}

    monkeypatch.setattr(kakao, "get_json", directions)
    with TestClient(main.configured_app()) as client:
        client.app.state.member_navigation.clock = lambda: NOW
        path = start(client, analyze(client))
        assert client.get(path, headers=headers()).json()["supports_reroute_course"]
        assert all("angle=" not in origin for _, origin in requests)
        requests.clear()
        live_fix = {**fix("origin"), "latitude": 37.001}
        body = {"route_version": 1, "generation": 0, "request_id": "reroute", "fix": live_fix}
        if course is not None:
            body["course_deg"] = course
        assert client.post(path + "/reroute", headers=headers(), json={**body, "course_deg": 360}).status_code == 422
        result = client.post(path + "/reroute", headers=headers(), json=body)
        assert result.status_code == 200
        origin = "127.0,37.001" + (f",angle={course}" if course is not None else "")
        assert requests == [(priority, origin) for priority in kakao.PRIORITIES]
        assert client.post(path + "/reroute", headers=headers(), json=body).status_code == 200
        assert len(requests) == len(kakao.PRIORITIES)


@pytest.mark.parametrize("fast_guidance_ready,same_road", [(True, False), (False, False), (False, True)])
def test_reroute_selects_fastest_candidate_with_guidance(member_app, fast_guidance_ready, same_road):
    app, _ = member_app
    fast = raw_route()
    section = fast["sections"][0]
    section["roads"][0]["vertexes"][2:2] = [127.0, 37.001]
    section["guides"][-1]["distance"] = 100
    section["guides"].insert(1, {
        "type": 1, "guidance": "좌회전" if fast_guidance_ready else "",
        "x": 127.0, "y": 37.001, "distance": 100, "duration": 15, "road_index": 0,
    })
    slow = raw_route()
    if same_road:
        # An incomplete, quicker observation of this same road must not suppress valid instructions.
        slow = deepcopy(fast)
        slow["sections"][0]["guides"][1]["guidance"] = "좌회전"
    slow["summary"]["duration"] = 40
    slow["sections"][0]["roads"][0]["duration"] = 40
    candidates, _ = kakao.parse_candidates(
        {"routes": [slow, fast]}, "TIME", received_at="2026-11-17T01:00:00+00:00",
    )
    slow_route, fast_route = candidates
    comparison = compare(candidates, AnalyzeRequest(**REQUEST).preferences, "REAL", personalized=True)
    assert comparison["recommended_route_id"] is None
    expected_ids = {slow_route.id, fast_route.id} if fast_guidance_ready else {slow_route.id}
    assert comparison["fastest_route_id"] == (fast_route.id if fast_guidance_ready else slow_route.id)
    assert {route["id"] for route in comparison["routes"]} == expected_ids

    async def collect(*_):
        return candidates, {}

    with TestClient(app(navigation_collector=collect)) as client:
        client.app.state.member_navigation.clock = lambda: NOW
        path = start(client, analyze(client))
        result = client.post(path + "/reroute", headers=headers(), json={
            "route_version": 1, "generation": 0, "request_id": "choose-fastest", "fix": fix("origin"),
        })
        assert result.status_code == 200
        answer = result.json()
        expected = fast_route if fast_guidance_ready else slow_route
        assert answer["bundle"]["route_id"] == answer["attempt"]["route_id"] == expected.id
        assert answer["bundle"]["raw_route"]["summary"]["duration"] == expected.duration_sec
        assert answer["attempt"]["route_version"] == 2


def choice_raw(duration, kinds, offset):
    raw = raw_route()
    raw["summary"]["duration"] = duration
    section = raw["sections"][0]
    points = [(127.0, 37.0)] + [(127.0 + offset, 37.0 + (index + 1) * .0003)
                                for index in range(len(kinds))] + [(127.0, 37.002)]
    section["roads"][0].update(duration=duration, vertexes=[v for point in points for v in point])
    section["guides"] = [
        {"type": kind, "guidance": f"안내 {kind}", "x": x, "y": y,
         "duration": 0, "distance": 0 if i == 0 else 200 - 20 * len(kinds) if kind == 101 else 20,
         "road_index": -1 if kind == 101 else 0}
        for i, (kind, (x, y)) in enumerate(zip([100, *kinds, 101], points, strict=True))
    ]
    return raw


@pytest.mark.parametrize("selected_index", [0, 1, 2])
def test_explicit_choice_starts_exact_stored_guidance(member_app, monkeypatch, selected_index):
    app, _ = member_app
    observations = [choice_raw(100, [1, 1, 2, 2], 0), choice_raw(107, [1, 2, 2], .0001),
                    choice_raw(110, [1, 1, 2], -.0001), choice_raw(130, [], 0)]
    candidates, _ = kakao.parse_candidates({"routes": observations}, "TIME",
                                           received_at="2026-11-17T01:00:00+00:00")
    monkeypatch.setattr(__import__(__name__, fromlist=["routes"]), "routes", lambda: candidates)
    with TestClient(app()) as client:
        client.app.state.member_navigation.clock = lambda: NOW
        result = client.post("/api/v1/routes/analyze", headers=headers(), json={
            **REQUEST, "preferences": {"left_turn": 4, "right_turn": 4, "uturn": 0, "congestion": 0},
        }).json()
        assert result["recommended_route_id"] is None
        ids = [r["id"] for r in result["routes"]]
        assert set(ids) == {r.id for r in candidates[:3]}
        assert result["collection"]["visible_candidate_count"] == 3
        assert result["max_duration_sec"] == 120
        assert client.post(PREFIX, headers=headers(), json={
            "search_id": result["search_id"], "route_id": candidates[3].id, "location_source": "LIVE",
            "request_id": "hidden-choice",
        }).status_code in (404, 409)
        chosen = ids[selected_index]
        path = start(client, result, route_id=chosen)
        attempt = client.get(path, headers=headers()).json()
        assert (attempt["search_id"], attempt["route_id"]) == (result["search_id"], chosen)
        bundle = client.get(path + "/guidance", headers=headers()).json()
        source = next(r._guidance_snapshot for r in candidates if r.id == chosen)
        assert bundle["route_id"] == chosen and bundle["raw_route"] == source["raw_route"]
        assert bundle["guides"] == source["guides"]
        match(client, path)
        assert client.get(path, headers=headers()).json()["state"] == "NAVIGATING"


def test_over_budget_candidate_starts_its_own_saved_guidance(member_app, monkeypatch):
    app, _ = member_app
    raw = [choice_raw(seconds, [1], offset) for seconds, offset in [(300, 0), (305, .0006), (370, .001)]]
    for route in raw:
        route["summary"]["distance"] = 1350
        section = route["sections"][0]
        section["distance"] = section["roads"][0]["distance"] = 1350
        section["guides"][-1]["distance"] += 1150
    del raw[1]["sections"][0]["guides"]
    candidates, _ = kakao.parse_candidates({"routes": raw}, "TIME", received_at="2026-11-17T01:00:00+00:00")
    monkeypatch.setattr(__import__(__name__, fromlist=["routes"]), "routes", lambda: candidates)
    with TestClient(app()) as client:
        result = client.post("/api/v1/routes/analyze", headers=headers(), json={
            **REQUEST, "preferences": {"max_extra_minutes_per_100km": 0},
        }).json()
        chosen = result["routes"][1]
        assert len(result["routes"]) == 2 and chosen["id"] == candidates[2].id
        assert not chosen["within_time_budget"]
        session = start(client, result, route_id=chosen["id"])
        bundle = client.get(session + "/guidance", headers=headers()).json()
        assert bundle["route_id"] == chosen["id"]
        assert bundle["raw_route"] == candidates[2]._guidance_snapshot["raw_route"]


def test_overlapping_geometry_keeps_each_choices_own_instructions(member_app, monkeypatch):
    app, _ = member_app
    candidates, _ = kakao.parse_candidates({"routes": [choice_raw(100, [1, 1], 0), choice_raw(105, [2, 2], 0)]},
                                           "TIME", received_at="2026-11-17T01:00:00+00:00")
    assert candidates[0].id == candidates[1].id
    monkeypatch.setattr(__import__(__name__, fromlist=["routes"]), "routes", lambda: candidates)
    with TestClient(app()) as client:
        result = analyze(client)
        fast, alternative = sorted(result["routes"], key=lambda route: route["duration_sec"])
        assert fast["geometry"] == alternative["geometry"] and fast["id"] != alternative["id"]
        path = start(client, result, route_id=alternative["id"])
        bundle = client.get(path + "/guidance", headers=headers()).json()
        assert bundle["route_id"] == alternative["id"]
        assert [guide["type"] for guide in bundle["guides"]] == [100, 2, 2, 101]


def match(client, path, version=1):
    response = client.post(path + "/matched", headers=headers(), json={
        "route_version": version, "fix": fix("origin"),
    })
    assert response.status_code == 200


def arrival(version=1):
    return {"route_version": version, "outcome": "ARRIVAL_ESTIMATED",
            "fixes": [fix("destination", age) for age in (2000, 1000, 0)]}


def growth(client, token="test.member.one"):
    response = client.get("/api/v1/growth", headers=headers(token))
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def test_avatar_uses_verified_member_identity(member_app, tmp_path):
    app, _ = member_app
    with TestClient(create_app(tmp_path / "guest.db", "demo")) as guest:
        assert guest.get(AVATAR).status_code == 404
        assert guest.put(AVATAR, json={"avatar_kind": "chick"}).status_code == 404
        assert "avatar_kind" not in guest.get("/api/v1/growth").json()

    with TestClient(app()) as member:
        assert member.get(AVATAR).status_code == 401
        assert member.put(AVATAR, json={"avatar_kind": "chick"}).status_code == 401
        assert member.get(AVATAR, headers=headers("forged.member.token")).status_code == 401
        for payload in ({"avatar_kind": None}, {"avatar_kind": "owl"},
                        {"avatar_kind": "parrot", "user": "demo3"}):
            assert member.put(AVATAR, headers=headers(), json=payload).status_code == 422
        assert member.get(AVATAR, headers=headers()).json() == {"avatar_kind": None}


def test_first_avatar_is_reused_across_devices_and_does_not_skip_onboarding(member_app):
    app, _ = member_app
    with TestClient(app()) as member:
        def select(kind):
            response = member.put(AVATAR, headers=headers(), json={"avatar_kind": kind})
            assert response.status_code == 200
            assert response.headers["cache-control"] == "no-store"
            return response.json()

        with ThreadPoolExecutor(max_workers=3) as pool:
            picks = list(pool.map(select, ["chick", "parrot", "penguin"]))
        chosen = picks[0]
        assert chosen["avatar_kind"] in {"chick", "parrot", "penguin"}
        assert picks == [chosen] * 3
        assert select(chosen["avatar_kind"]) == chosen
        assert member.get(AVATAR, headers=headers()).json() == chosen
        assert growth(member)["avatar_kind"] == chosen["avatar_kind"]
        assert growth(member)["xp"] == 0
        assert member.get("/api/v1/onboarding", headers=headers()).json()["status"] == "required"
        assert member.get(AVATAR, headers=headers("test.member.two")).json() == {"avatar_kind": None}

    with TestClient(app()) as restarted:
        assert restarted.get(AVATAR, headers=headers()).json() == chosen


def test_avatar_adds_to_existing_database_without_updating_growth(member_app):
    app, db_path = member_app
    with sqlite3.connect(db_path) as connection:
        connection.execute("CREATE TABLE profiles(user TEXT PRIMARY KEY, pref TEXT NOT NULL, "
                           "xp INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0)")
        connection.execute("INSERT INTO profiles VALUES (?, ?, ?, ?)",
                           (OWNER, '{"left_turn":1}', 125, 6))

    with TestClient(app()) as member:
        assert member.get(AVATAR, headers=headers()).json() == {"avatar_kind": None}
        before = growth(member)
        assert (before["xp"], before["level"], before["completed_sessions"]) == (125, 2, 6)
        member.put(AVATAR, headers=headers(), json={"avatar_kind": "penguin"}).raise_for_status()
        assert growth(member) == {**before, "avatar_kind": "penguin"}
        assert member.get("/api/v1/preferences", headers=headers()).json() == {"left_turn": 1}
        assert member.get("/api/v1/onboarding", headers=headers()).json()["status"] == "finished"


@pytest.mark.parametrize(
    ("xp", "badges"),
    [
        (99, []),
        (100, ["입문 아바타"]),
        (250, ["입문 아바타", "탐험 아바타"]),
        (450, ["입문 아바타", "탐험 아바타", "경험 아바타"]),
    ],
)
def test_avatar_achievement_thresholds_keep_xp_and_count(tmp_path, xp, badges):
    store = Store(tmp_path / "member.sqlite3")
    with store.db() as connection:
        store.ensure(connection, OWNER)
        connection.execute("UPDATE profiles SET xp=? WHERE user=?", (xp, OWNER))
    snapshot = store.growth(OWNER, member=True)
    assert snapshot["achievements"] == badges
    assert snapshot["xp"] == xp and snapshot["completed_sessions"] == 0


@pytest.mark.parametrize("distance_m", [69.9, 70.0])
def test_arrival_uses_latest_precise_fix_at_selected_poi_even_when_road_ends_earlier(member_app, distance_m):
    build, _ = member_app
    poi = {**REQUEST["destination"], "latitude": 37.003}
    def observation(offset, accuracy=20.0, age=0):
        return {**poi, "latitude": poi["latitude"] + math.degrees(offset / 6371000),
                "accuracy_m": accuracy, "observed_at_ms": NOW * 1000 - age}
    with TestClient(build()) as client:
        client.app.state.member_navigation.clock = lambda: NOW
        search = client.post("/api/v1/routes/analyze", headers=headers(), json={**REQUEST, "destination": poi}).json()
        path = start(client, search)
        def finish(fixes):
            return client.post(path + "/finish", headers=headers(),
                               json={"outcome": "ARRIVAL_ESTIMATED", "route_version": 1, "fixes": fixes})
        assert finish([observation(0)]).status_code == 409
        assert client.post(path + "/matched", headers=headers(), json={"route_version": 1, "fix": fix("origin")}).status_code == 200
        for invalid in ([], [observation(0, accuracy=20.1)], [observation(0, age=5001)],
                        [observation(0), observation(70.1)], [fix("destination")]):
            assert finish(invalid).status_code == 409
        # Older clients send up to three fixes. An older fix near the road endpoint
        # must not suppress the most recent fix at the selected building.
        latest = observation(distance_m)
        evidence = [latest] if distance_m == 69.9 else [fix("destination", 6000), latest]
        receipt = finish(evidence)
        assert receipt.status_code == 200 and receipt.json()["awarded_xp"] == 20
        assert finish(evidence).json() == receipt.json()


def test_member_growth_records_arrival_and_survives_retry_restart(member_app):
    app, db_path = member_app
    with TestClient(app()) as client:
        client.app.state.member_navigation.clock = lambda: NOW
        assert client.get("/api/v1/growth", headers={"X-Demo-User": "demo1"}).status_code == 401
        client.put(AVATAR, headers=headers(), json={"avatar_kind": "parrot"}).raise_for_status()
        assert growth(client)["next_achievement"] == {
            "title": "첫 경로 검색", "completed": 0, "target": 1,
        }
        assert [goal["title"] for goal in growth(client)["next_achievements"]] == [
            "첫 경로 검색", "첫 이용 완료", "이용 완료 5회",
        ]
        search = analyze(client)
        analyze(client)
        assert growth(client)["xp"] == 5
        assert growth(client)["next_achievement"] == {
            "title": "첫 이용 완료", "completed": 0, "target": 1,
        }
        path = start(client, search)
        assert client.post(path + "/finish", headers=headers(), json=arrival()).status_code == 409
        match(client, path)
        assert client.post(path + "/finish", headers=headers(),
                           json={**arrival(), "fixes": []}).status_code == 409
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(
                lambda _: client.post(path + "/finish", headers=headers(), json=arrival()), range(2),
            ))
        assert all(response.status_code == 200 for response in responses)
        receipt = responses[0].json()
        assert responses[1].json() == receipt
        assert receipt["reward_status"] == "AWARDED" and receipt["awarded_xp"] == 20
        assert "fixes" not in receipt
        saved_growth = growth(client)
        assert saved_growth["xp"] == 25 and saved_growth["completed_sessions"] == 1
        assert saved_growth["avatar_kind"] == "parrot"
        assert saved_growth["achievements"] == ["첫 경로 검색", "첫 이용 완료"]
        assert saved_growth["next_achievement"] == {
            "title": "이용 완료 5회", "completed": 1, "target": 5,
        }
        assert saved_growth["next_achievements"] == [
            {"title": f"이용 완료 {target}회", "completed": 1, "target": target}
            for target in (5, 10, 15)
        ]
        assert growth(client, "test.member.two")["xp"] == 0
        assert client.post(path + "/finish", headers=headers("test.member.two"),
                           json=arrival()).status_code == 404
        assert client.post("/api/v1/sessions/unused/finish", headers=headers()).status_code == 409
    with TestClient(app()) as restarted:
        assert growth(restarted) == saved_growth
        assert restarted.get(path, headers=headers()).json() == receipt
        assert restarted.get(PREFIX, headers=headers()).json()["items"] == [receipt]
        assert restarted.get(PREFIX, headers=headers("test.member.two")).json()["items"] == []
        assert restarted.post(path + "/finish", headers=headers(), json=arrival()).json() == receipt
    with Store(db_path).db() as connection:
        awards = connection.execute("SELECT completion_id, awarded_xp FROM growth_member_rewards").fetchall()
        assert [tuple(row) for row in awards] == [(receipt["completion_id"], 20)]


@pytest.mark.parametrize("source,outcome", [
    ("REPLAY", "REPLAY_FINISHED"), ("LIVE", "ABORTED"),
])
def test_replay_and_cancel_record_zero_rewards(member_app, source, outcome):
    app, _ = member_app
    with TestClient(app()) as client:
        client.app.state.member_navigation.clock = lambda: NOW
        path = start(client, analyze(client), source)
        if source == "REPLAY":
            match(client, path)
        response = client.post(path + "/finish", headers=headers(),
                               json={"route_version": 1, "outcome": outcome})
        assert response.status_code == 200
        receipt = response.json()
        assert receipt["reward_status"] == "NO_REWARD" and receipt["awarded_xp"] == 0
        assert growth(client)["xp"] == 5
        assert growth(client)["completed_sessions"] == 0
        history = client.get(PREFIX, headers=headers()).json()["items"]
        assert history == ([receipt] if source == "REPLAY" else [])


def test_live_match_accepts_fresh_mid_route_positions(member_app, caplog):
    app, _ = member_app
    with TestClient(app()) as client:
        client.app.state.member_navigation.clock = lambda: NOW
        path = start(client, analyze(client))
        midpoint = {**fix("origin"), "latitude": 37.001}
        for bad, status, reason in (
            ({**midpoint, "longitude": 127.001}, 409, "POSITION_OFF_ROUTE"),
            ({**midpoint, "observed_at_ms": NOW * 1000 - 6000}, 409, "POSITION_STALE"),
            ({**midpoint, "accuracy_m": 60}, 422, "POSITION_INVALID"),
        ):
            rejected = client.post(path + "/matched", headers=headers(), json={"route_version": 1, "fix": bad})
            assert rejected.status_code == status
            assert rejected.headers["X-DriveUp-Navigation-Reason"] == reason
            assert f"operation=matched reason={reason} status={status}" in caplog.text
        assert "127.001" not in caplog.text
        matched = client.post(path + "/matched", headers=headers(),
                              json={"route_version": 1, "fix": midpoint})
        assert matched.status_code == 200 and matched.json()["state"] == "NAVIGATING"
        assert client.get(PREFIX, headers=headers()).json()["items"] == []


def test_old_member_search_and_reroute_do_not_consume_first_search_award(member_app):
    app, db_path = member_app
    overlay_calls = []

    def overlay(candidates):
        overlay_calls.append([route.id for route in candidates])
        return candidates, "ITS_BLEND"

    store = Store(db_path)
    request = AnalyzeRequest(**REQUEST)
    candidates = routes()
    search = compare(candidates, request.preferences, "REAL")
    search["search_id"] = store.save_search(OWNER, search, reward_search=False,
                                            navigation=navigation_context(candidates, search, request))
    with TestClient(app(its_overlay=overlay)) as client:
        client.app.state.member_navigation.clock = lambda: NOW
        path = start(client, search)
        assert client.get(PREFIX, headers=headers()).json()["items"] == []
        reroute = client.post(path + "/reroute", headers=headers(), json={
            "route_version": 1, "generation": 0, "request_id": "new-route", "fix": fix("origin"),
        })
        assert reroute.status_code == 200
        rerouted = reroute.json()["attempt"]
        assert rerouted["id"] == path.rsplit("/", 1)[-1] and rerouted["route_version"] == 2
        assert rerouted["finished_at"] is None
        assert client.get(PREFIX, headers=headers()).json()["items"] == []
        assert overlay_calls == [[candidates[0].id]]
        assert growth(client)["xp"] == 0 and not growth(client)["achievements"]
        analyze(client)
        assert growth(client)["xp"] == 5
        assert client.post(path + "/finish", headers=headers(), json=arrival()).status_code == 409
        match(client, path, version=2)
        ended = client.post(path + "/finish", headers=headers(), json=arrival(version=2))
        assert ended.status_code == 200
        receipt = ended.json()
        assert receipt["state"] == "ARRIVAL_ESTIMATED"
        assert receipt["reward_status"] == "NO_REWARD" and receipt["awarded_xp"] == 0
        assert client.post(path + "/finish", headers=headers(), json=arrival(version=2)).json() == receipt
        assert client.get(PREFIX, headers=headers()).json()["items"] == [receipt]
        assert growth(client)["xp"] == 5 and growth(client)["completed_sessions"] == 1


def test_unapplied_reroute_keeps_original_arrival_reward(member_app, monkeypatch):
    app, _ = member_app

    async def unavailable(*args, **kwargs):
        raise RerouteUnavailable("synthetic unavailable")

    monkeypatch.setattr(member_navigation, "prepare_saved_reroute", unavailable)
    with TestClient(app()) as client:
        client.app.state.member_navigation.clock = lambda: NOW
        path = start(client, analyze(client))
        match(client, path)
        response = client.post(path + "/reroute", headers=headers(), json={
            "route_version": 1, "generation": 0, "request_id": "unavailable", "fix": fix("origin"),
        })
        assert response.status_code == 409
        record = client.get(path, headers=headers()).json()
        assert (record["state"], record["route_version"], record["reroute_generation"]) == ("NAVIGATING", 1, 1)
        ended = client.post(path + "/finish", headers=headers(), json=arrival())
        assert ended.status_code == 200 and ended.json()["awarded_xp"] == 20
        assert growth(client)["xp"] == 25


def test_incidents_and_hotspots_follow_selected_route_and_refresh_on_reroute(member_app, monkeypatch):
    app, _ = member_app
    now = datetime.now(timezone.utc)
    report = {"status": "available", "items": [{"kind": "construction", "latitude": 37.001,
              "longitude": 127., "distance_m": 111, "road": "시험국도", "restriction": "1차로 통제"}],
              "checked_at": now.isoformat(), "valid_until": (now + timedelta(minutes=2)).isoformat()}
    calls = []

    def lookup(candidates):
        calls.append(len(candidates))
        if len(calls) > 1:
            raise TrafficUnavailable("synthetic unavailable")
        return {r["id"]: report for r in candidates}

    def hotspots(candidates, distance):
        return {r["id"]: {"year": 2024, "items": [{"distance_m": distance}]} for r in candidates}

    monkeypatch.setattr("app.its_overlay.accident_hotspots", lambda candidates: hotspots(candidates, 120))
    monkeypatch.setattr("app.navigation_reroute.accident_hotspots", lambda candidates: hotspots(candidates, 145))

    with TestClient(app(incident_lookup=lookup)) as client:
        client.app.state.member_navigation.clock = lambda: NOW
        comparison = analyze(client)
        assert comparison["routes"][0]["incidents"] == report
        path = start(client, comparison)
        guidance = client.get(path + "/guidance", headers=headers()).json()
        assert guidance["incidents"] == report
        assert guidance["accident_hotspot_distances_m"] == [120]
        match(client, path)
        rerouted = client.post(path + "/reroute", headers=headers(), json={
            "route_version": 1, "generation": 0, "request_id": "incidents-refresh", "fix": fix("origin"),
        })
        assert rerouted.status_code == 200
        assert rerouted.json()["bundle"]["incidents"] == {"status": "unavailable", "items": []}
        assert rerouted.json()["bundle"]["accident_hotspot_distances_m"] == [145]
        assert calls == [1, 1]


def test_stale_incident_snapshot_is_not_played_back_as_current(member_app):
    app, _ = member_app
    until = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
    with TestClient(app(incident_lookup=lambda routes: {
        r["id"]: {"status": "available", "items": [], "valid_until": until} for r in routes
    })) as client:
        path = start(client, analyze(client))
        assert client.get(path + "/guidance", headers=headers()).json()["incidents"]["status"] == "unavailable"


def test_reroute_that_becomes_stale_during_its_does_not_save_search(tmp_path):
    store = Store(tmp_path / "reroute.db")
    request = AnalyzeRequest(**REQUEST)
    candidates = routes()
    search = compare(candidates, request.preferences, "REAL")
    search_id = store.save_search(
        OWNER, search, reward_search=False, navigation=navigation_context(candidates, search, request),
    )
    is_current = True

    async def collect(*_):
        return routes(), {}

    def overlay(routes_to_score):
        nonlocal is_current
        is_current = False
        return routes_to_score, "ITS_BLEND"

    with pytest.raises(RerouteUnavailable, match="STALE_REQUEST"):
        asyncio.run(prepare_saved_reroute(
            store, OWNER, search_id, search["fastest_route_id"], 1, request.origin,
            collect=collect, is_current=lambda: is_current, its_overlay=overlay,
        ))
    with store.db() as connection:
        assert connection.execute("SELECT COUNT(*) FROM searches WHERE user=?", (OWNER,)).fetchone()[0] == 1
    assert store.growth(OWNER, legacy_searches_paid=False)["xp"] == 0


def test_ledger_failure_rolls_back_completion_and_profile(member_app, monkeypatch):
    app, db_path = member_app
    record_reward = member_navigation.record_member_reward

    def fail(*args):
        record_reward(*args)
        raise RuntimeError("synthetic database failure after writing reward")

    with TestClient(app(), raise_server_exceptions=False) as client:
        client.app.state.member_navigation.clock = lambda: NOW
        path = start(client, analyze(client))
        match(client, path)
        with monkeypatch.context() as patch:
            patch.setattr(member_navigation, "record_member_reward", fail)
            assert client.post(path + "/finish", headers=headers(), json=arrival()).status_code == 500
        record = client.get(path, headers=headers()).json()
        assert record["completion_id"] is None and record["awarded_xp"] is None
        assert record["state"] == "NAVIGATING" and growth(client)["xp"] == 5
        with Store(db_path).db() as connection:
            assert connection.execute("SELECT COUNT(*) FROM growth_member_rewards").fetchone()[0] == 0
        assert client.post(path + "/finish", headers=headers(), json=arrival()).json()["awarded_xp"] == 20
        assert growth(client)["xp"] == 25


def test_driven_distance_across_reroute_and_retries(member_app):
    app, db_path = member_app
    now = [NOW]
    def at(sec, latitude):
        return {**fix("origin"), "latitude": latitude, "accuracy_m": 3, "observed_at_ms": (NOW + sec)*1000}
    with TestClient(app()) as client:
        client.app.state.member_navigation.clock = lambda: now[0]
        path = start(client, analyze(client))
        assert client.get(path, headers=headers()).json()["driven_distance_m"] is None
        match(client, path)
        def post(action, **body):
            response = client.post(path + "/" + action, headers=headers(), json=body)
            assert response.status_code == 200, response.text
            return response.json()
        now[0] += 15
        before = [at(5, 37.0003), at(10, 37.0006), at(15, 37.001)]
        post("samples", route_version=1, fixes=before)
        post("samples", route_version=1, fixes=before)
        post("reroute", route_version=1, generation=0, request_id="second-leg", fix=before[-1])
        now[0] += 1
        matched = post("matched", route_version=2, fix=at(16, 37.001))
        assert 110 <= matched["driven_distance_m"] <= 112
        now[0] += 9
        post("samples", route_version=2, fixes=[at(20, 37.0015),at(24, 37.0018)])
        finished = post("finish", route_version=2, outcome="ARRIVAL_ESTIMATED", fixes=[at(25, 37.002)])
        assert 221 <= finished["driven_distance_m"] <= 223
        assert finished["distance_m"] == 200 and not finished["driven_distance_partial"]
        assert finished["awarded_xp"] == 0
        assert post("finish", route_version=2, outcome="ARRIVAL_ESTIMATED", fixes=[at(25, 37.002)]) == finished
    with TestClient(app()) as client:
        assert client.get(path, headers=headers()).json() == finished
        assert client.get(PREFIX, headers=headers()).json()["items"][0] == finished
    with Store(db_path).db() as conn:
        assert set(conn.execute("SELECT * FROM member_navigation_distance").fetchone().keys()) == {
            "attempt_id","meters","pairs","partial","last_stamp"}


def test_driven_distance_skips_jitter_gps_gaps_and_jumps(member_app):
    app, _ = member_app
    with TestClient(app()) as client:
        nav = client.app.state.member_navigation
        nav.clock = lambda: NOW
        path = start(client, analyze(client))
        match(client, path)
        def sample(sec, latitude, accuracy=3):
            nav.clock = lambda: NOW + sec
            body = {**fix("origin"), "observed_at_ms":(NOW+sec)*1000, "latitude":latitude, "accuracy_m":accuracy}
            assert client.post(path + "/samples", headers=headers(), json={"route_version":1,"fixes":[body]}).status_code == 200
        sample(1, 37.000015)
        assert client.get(path, headers=headers()).json()["driven_distance_m"] == 0
        sample(3, 37.0003)
        sample(8, 37.003, 80)
        sample(56, 37.005)
        sample(60, 37.0053)
        sample(61, 37.0200)
        saved = client.post(path + "/finish", headers=headers(), json={"route_version":1,"outcome":"ABORTED"}).json()
        assert saved["driven_distance_m"] == 67 and saved["driven_distance_partial"]


def test_legacy_completions_remain_readable_without_retroactive_reward(member_app, monkeypatch):
    app, db_path = member_app
    with TestClient(app()) as client:
        client.app.state.member_navigation.clock = lambda: NOW
        path = start(client, analyze(client))
        match(client, path)
        with monkeypatch.context() as patch:
            patch.setattr(member_navigation, "record_member_reward", lambda *_: None)
            assert client.post(path + "/finish", headers=headers(), json=arrival()).status_code == 200
    with Store(db_path).db() as connection:
        connection.execute("UPDATE profiles SET xp=120,completed=5 WHERE user=?", (OWNER,))
        # The imported AWS schema had member receipts and profiles before growth ledgers.
        connection.executescript("""
            DROP TABLE growth_first_search_rewards;
            DROP TABLE growth_finish_records;
            DROP TABLE growth_member_rewards;
        """)
    with TestClient(app()) as client:
        receipt = client.get(path, headers=headers()).json()
        assert receipt["reward_status"] == "NOT_CONNECTED" and receipt["awarded_xp"] is None
        assert receipt == client.post(path + "/finish", headers=headers(), json=arrival()).json()
        saved = growth(client)
        assert saved["xp"] == 120 and saved["completed_sessions"] == 5
        assert "이용 완료 5회" in saved["achievements"]

@pytest.mark.parametrize("ending,expected", [("arrive", 27), ("reroute", 0), ("abort", 0)])
def test_verified_passages_settle_only_on_original_live_arrival(member_app, monkeypatch, ending, expected):
    app, db_path = member_app
    raw = raw_route()
    section = raw["sections"][0]
    section["roads"][0]["vertexes"][2:2] = [127.,37.001]
    section["guides"][-1]["distance"] = 100
    section["guides"].insert(1, {"type": 1, "guidance": "좌회전", "x":127., "y":37.001,
                                 "distance":100, "duration":15, "road_index":0})
    candidates = kakao.parse_candidates({"routes":[raw]}, "RECOMMEND", received_at="2026-11-17T01:00:00+00:00")[0]
    monkeypatch.setattr(__import__(__name__, fromlist=["routes"]), "routes", lambda: candidates)

    def application():
        return app(speed_limits=lambda _: [{"start":.1,"end":.9,"kmh":50}],
                   school_zones=lambda _: [{"start":.2,"end":.8,"kmh":30}])

    trace = [{**fix("origin"), "latitude":37+i*.00005, "observed_at_ms":NOW*1000+i*1000,
              "speed_mps":5.6, "speed_accuracy_mps":.3, "accuracy_m":3} for i in range(41)]
    with TestClient(application()) as client:
        nav = client.app.state.member_navigation
        nav.clock = lambda: NOW
        path = start(client, analyze(client))
        post = lambda batch: client.post(path + "/samples", headers=headers(), json={"route_version":1,"fixes":batch})
        assert post(trace[:1]).status_code == 409
        match(client, path)
        nav.clock = lambda: NOW + 17
        assert post(trace[:18]).json() == {"accepted":True}
        assert post(trace[:18]).json() == {"accepted":True}
        assert growth(client)["xp"] == 5
        assert "reward_breakdown" not in client.get(path, headers=headers()).json()
        assert post([trace[1],trace[0]]).status_code == 409
        assert post([{**trace[1],"kind":"school_speed_compliant"}]).status_code == 422
        assert client.post(path + "/samples",headers=headers("test.member.two"),
                           json={"route_version":1,"fixes":trace[:1]}).status_code == 404
    with TestClient(application()) as client:
        nav = client.app.state.member_navigation
        nav.clock = lambda: NOW + 40
        data = {"route_version":1,"fixes":trace[17:]}
        assert client.post(path + "/samples", headers=headers(), json=data).json() == {"accepted":True}
        assert growth(client)["xp"] == 5
        with Store(db_path).db() as c:
            assert c.execute("SELECT COUNT(*) FROM member_navigation_passages").fetchone()[0] == 2
            cursor = c.execute("SELECT state FROM member_navigation_cursor").fetchone()[0]
            assert not any(key in cursor for key in ("latitude","longitude","fixes"))
        arrived = {"route_version":1,"outcome":"ARRIVAL_ESTIMATED","fixes":[
            {k: v for k, v in trace[-1].items() if not k.startswith("speed")} ]}
        if ending == "reroute":
            reroute = {"route_version":1,"generation":0,"request_id":"reroute",
                       "fix":{**arrived["fixes"][0], **REQUEST["origin"]}}
            assert client.post(path + "/reroute", headers=headers(), json=reroute).status_code == 200
            assert client.post(path + "/matched", headers=headers(),
                               json={"route_version":2,"fix":arrived["fixes"][0]}).status_code == 200
            arrived["route_version"] = 2
        if ending == "abort":
            arrived.update(outcome="ABORTED",fixes=[])
        receipt = client.post(path + "/finish", headers=headers(), json=arrived).json()
        assert receipt["awarded_xp"] == expected
        assert receipt["reward_breakdown"] == ([
            {"kind":"arrival","count":1,"xp":20},{"kind":"left","count":1,"xp":2},
            {"kind":"school_speed_compliant","count":1,"xp":5}] if expected else [])
        assert client.post(path + "/finish", headers=headers(), json=arrived).json() == receipt
        assert growth(client)["xp"] == 5 + expected
    with Store(db_path).db() as c:
        assert c.execute("SELECT COUNT(*) FROM member_navigation_cursor").fetchone()[0] == 0
        assert c.execute("SELECT COUNT(*) FROM member_navigation_passages").fetchone()[0] == 0
