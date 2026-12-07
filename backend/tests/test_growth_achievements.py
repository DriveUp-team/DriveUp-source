"""Growth milestones use persisted completion counts, never client claims."""
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from app.growth import VerifiedCompletion, growth_summary
from app.main import create_app


@pytest.mark.parametrize("count,expected", [
    (0, []),
    (1, ["첫 이용 완료"]),
    (4, ["첫 이용 완료"]),
    (5, ["첫 이용 완료", "이용 완료 5회"]),
    (9, ["첫 이용 완료", "이용 완료 5회"]),
    (10, ["첫 이용 완료", "이용 완료 5회", "이용 완료 10회"]),
    (11, ["첫 이용 완료", "이용 완료 5회", "이용 완료 10회"]),
])
def test_completion_milestones(count, expected):
    assert growth_summary(0, count)["achievements"] == expected


def start_session(client):
    # Synthetic trusted-server fixture, not evidence of a real drive.
    store = client.app.state.store
    search = store.save_search("demo1", {"mode": "REAL", "routes": [{"id": "test-route"}]})
    return store.session("demo1", search, "test-route")["session_id"]


def trusted_finish(client, sid):
    return client.app.state.store.record_verified_finish("demo1", sid, VerifiedCompletion(
        location_source="LIVE", completion_kind="arrival_estimate",
        navigation_started=True, valid_location_received=True,
    ))


def test_milestones_persist_and_repeated_finishes_do_not_advance(tmp_path):
    path = tmp_path / "growth.db"
    with TestClient(create_app(path, "demo")) as client:
        for count in range(1, 11):
            sid = start_session(client)
            endpoint = f"/api/v1/sessions/{sid}/finish"
            result = trusted_finish(client, sid)
            assert result["completed_sessions"] == count
            assert result["xp"] == 5 + count * 20
            assert ("이용 완료 5회" in result["achievements"]) == (count >= 5)
            assert ("이용 완료 10회" in result["achievements"]) == (count >= 10)
            repeated = client.post(endpoint).json()
            assert repeated["awarded_xp"] == 0
            assert repeated["completed_sessions"] == count
            assert repeated["achievements"] == result["achievements"]
        assert client.get("/api/v1/growth", headers={"X-Demo-User": "demo2"}).json()["achievements"] == []
    with TestClient(create_app(path, "demo")) as client:
        saved = client.get("/api/v1/growth").json()
        assert saved["completed_sessions"] == 10
        assert saved["achievements"] == ["첫 경로 검색", "첫 이용 완료", "이용 완료 5회", "이용 완료 10회"]


def test_parallel_finish_crosses_five_once(tmp_path):
    with TestClient(create_app(tmp_path / "parallel.db", "demo")) as client:
        for _ in range(4):
            trusted_finish(client, start_session(client))
        sid = start_session(client)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: trusted_finish(client, sid), range(8)))
        assert sum(result["awarded_xp"] for result in results) == 20
        saved = client.get("/api/v1/growth").json()
        assert saved["completed_sessions"] == 5
        assert saved["achievements"].count("이용 완료 5회") == 1
