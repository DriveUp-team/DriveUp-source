"""Synthetic fixtures test accounting; they do not verify LIVE navigation."""
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from app.growth import VerifiedCompletion, VerifiedPassage, completion_reward
from app.main import create_app
from app.store import Store


def evidence(**changes):
    return VerifiedCompletion(**{
        "location_source": "LIVE", "completion_kind": "arrival_estimate",
        "navigation_started": True, "valid_location_received": True, **changes,
    })


def session(store, user="account-a", mode="REAL"):
    search = store.save_search(user, {"mode": mode, "routes": [{"id": "fixture"}]})
    return store.session(user, search, "fixture")["session_id"]


@pytest.mark.parametrize("changes,expected", [
    ({}, (20, True)),
    ({"location_source": "REPLAY"}, (0, False)),
    ({"location_source": "MOCK"}, (0, False)),
    ({"navigation_started": False}, (0, False)),
    ({"valid_location_received": False}, (0, False)),
    ({"completion_kind": "cancelled"}, (0, False)),
    ({"completion_kind": "self_report"}, (0, False)),
    ({"completion_kind": "stopped"}, (0, False)),
])
def test_completion_kinds(changes, expected):
    assert completion_reward(evidence(**changes), True) == expected
    assert completion_reward(evidence(**changes), False) == (0, False)


def test_verified_passages_count_once_per_physical_occurrence_and_category():
    passages = [VerifiedPassage(passage_id=str(i), kind="left") for i in range(200)]
    passages += [VerifiedPassage(passage_id="0", kind="left"),
                 VerifiedPassage(passage_id="0", kind="unprotected_left"),
                 VerifiedPassage(passage_id="0", kind="school_speed_compliant"),
                 VerifiedPassage(passage_id="0", kind="speed_compliant")]
    assert completion_reward(evidence(passages=passages), True) == (20 + 199 * 2 + 4 + 5, True)
    assert completion_reward(evidence(completion_kind="stopped", passages=passages), True) == (0, False)


def test_first_search_requires_real_nonempty_candidates(tmp_path):
    store = Store(tmp_path / "search.db")
    store.save_search("account-a", {"mode": "REAL", "routes": []})
    session(store, mode="MOCK")
    assert store.growth("account-a")["achievements"] == []
    session(store)
    session(store)
    assert store.growth("account-a")["xp"] == 5


def test_persistent_stage_achievements_and_account_isolation(tmp_path):
    path = tmp_path / "growth.db"
    store = Store(path)
    for _ in range(15):
        store.record_verified_finish("account-a", session(store), evidence())
    saved = Store(path).growth("account-a")
    assert saved["xp"] == 305
    assert saved["avatar_stage"] == "탐험"
    assert saved["completed_sessions"] == 15
    assert saved["achievements"] == ["첫 경로 검색", "첫 이용 완료", "이용 완료 5회", "이용 완료 10회", "이용 완료 15회"]
    assert Store(path).growth("account-b")["xp"] == 0
    sid = session(store)
    with pytest.raises(LookupError):
        store.record_verified_finish("account-b", sid, evidence())


def test_parallel_search_and_finish_award_once(tmp_path):
    store = Store(tmp_path / "parallel.db")
    with ThreadPoolExecutor(max_workers=4) as pool:
        sessions = list(pool.map(lambda _: session(store), range(8)))
    assert store.growth("account-a")["xp"] == 5
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: store.record_verified_finish("account-a", sessions[0], evidence()), range(8)))
    assert sum(result["awarded_xp"] for result in results) == 20
    assert store.growth("account-a")["completed_sessions"] == 1


def test_stopped_session_is_terminal_and_does_not_unlock_achievements(tmp_path):
    store = Store(tmp_path / "stop.db")
    sid = session(store)
    result = store.record_verified_finish("account-a", sid, evidence(completion_kind="stopped"))
    assert result["xp"] == 5 and result["completed_sessions"] == 0
    assert result["awarded_xp"] == 0
    assert store.record_verified_finish("account-a", sid, evidence())["awarded_xp"] == 0


def test_legacy_nonmember_real_search_is_not_credited_again(tmp_path):
    store = Store(tmp_path / "legacy-search.db")
    result = {"mode": "REAL", "routes": [{"id": "fixture"}]}
    store.save_search("demo1", result, reward_search=False)
    with store.db() as connection:
        connection.execute("UPDATE profiles SET xp=5 WHERE user='demo1'")
    store.save_search("demo1", result)
    assert store.growth("demo1")["xp"] == 5
    assert store.growth("demo1")["achievements"] == ["첫 경로 검색"]


def test_browser_cannot_claim_verified_passages(tmp_path):
    with TestClient(create_app(tmp_path / "browser.db", "demo")) as client:
        sid = session(client.app.state.store, "demo1")
        result = client.post(f"/api/v1/sessions/{sid}/finish", json={
            "location_source": "LIVE", "completion_kind": "arrival_estimate", "xp": 99999,
            "passages": [{"passage_id": "fake", "kind": "school_speed_compliant"}],
        }).json()
        assert result["awarded_xp"] == 0
        assert result["xp"] == 5
        assert result["completed_sessions"] == 0


def test_existing_balances_and_completed_sessions_are_not_rewritten(tmp_path):
    path = tmp_path / "legacy.db"
    store = Store(path)
    sid = session(store)
    with store.db() as connection:
        connection.execute("UPDATE profiles SET xp=150,completed=6 WHERE user=?", ("account-a",))
        connection.execute("UPDATE sessions SET completed=1 WHERE id=?", (sid,))
    restarted = Store(path)
    assert restarted.growth("account-a")["xp"] == 150
    assert restarted.record_verified_finish("account-a", sid, evidence())["awarded_xp"] == 0
