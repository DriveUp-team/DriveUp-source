"""Exercise account onboarding and its distance-based route preference locally."""
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.models import Preferences, Route
from app.routing import compare
from app.store import Store
from app.user_auth import SupabaseUserAuth


ONBOARDING = "/api/v1/onboarding"
PREFERENCES = "/api/v1/preferences"
USERS = {
    "test.member.one": "11111111-1111-4111-8111-111111111111",
    "test.member.two": "22222222-2222-4222-8222-222222222222",
}


def provider_user(request):
    assert request.url.path == "/auth/v1/user"
    user = USERS.get(request.headers["Authorization"].removeprefix("Bearer "))
    if user is None:
        return httpx.Response(401)
    return httpx.Response(200, json={"id": user, "role": "authenticated", "is_anonymous": False})


def member_app(db_path):
    auth = SupabaseUserAuth(
        "https://unit-test.supabase.co", "sb_publishable_test_only", httpx.MockTransport(provider_user)
    )
    return create_app(db_path, "demo", user_auth=auth)


def headers(token="test.member.one"):
    return {"Authorization": f"Bearer {token}"}


def completion(**preferences):
    return {"action": "complete", "preferences": {
        "left_turn": 4,
        "right_turn": None,
        "uturn": 1,
        "congestion": 3,
        "complex_maneuver": 2,
        "max_extra_minutes": 10,
        "max_extra_minutes_per_100km": 15,
        **preferences,
    }}


def test_only_verified_members_can_use_onboarding(tmp_path):
    with TestClient(create_app(tmp_path / "guest.db", "demo")) as guest:
        assert guest.get(ONBOARDING).status_code == 404
        assert guest.put(ONBOARDING, json={"action": "skip"}).status_code == 404
    with TestClient(member_app(tmp_path / "members.db")) as member:
        assert member.get(ONBOARDING).status_code == 401
        assert member.put(ONBOARDING, json={"action": "skip"}).status_code == 401
        assert member.get(ONBOARDING, headers=headers("unknown.unsigned.user")).status_code == 401


def test_new_member_read_and_write_preflight_remain_required_but_legacy_profiles_skip(tmp_path):
    path = tmp_path / "members.db"
    # A profile written before this app version has no onboarding row.
    legacy = {"left_turn": 4, "uturn": 3, "congestion": 1, "max_extra_minutes": 12}
    Store(path).save_pref("supabase:" + USERS["test.member.two"], Preferences(**legacy))
    with TestClient(member_app(path)) as client:
        initial = client.get(PREFERENCES, headers=headers()).json()
        assert "max_extra_minutes_per_100km" not in initial
        assert client.get(ONBOARDING, headers=headers()).json() == {
            "status": "required", "preferences": initial
        }
        assert client.get(ONBOARDING, headers=headers("test.member.two")).json() == {
            "status": "finished", "preferences": legacy
        }
    with TestClient(member_app(path)) as client:
        assert client.get(ONBOARDING, headers=headers()).json()["status"] == "required"

    with TestClient(member_app(tmp_path / "put-preflight.db")) as client:
        assert client.put(PREFERENCES, headers=headers(), json=legacy).json() == legacy
        assert client.get(ONBOARDING, headers=headers()).json() == {
            "status": "required", "preferences": legacy
        }


def test_completion_is_atomic_and_idempotent_across_retries_and_accounts(tmp_path):
    path = tmp_path / "members.db"
    with TestClient(member_app(path)) as client:
        assert client.get(PREFERENCES, headers=headers()).status_code == 200
        payloads = [completion(), completion(left_turn=0, max_extra_minutes_per_100km=6)]
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda body: client.put(ONBOARDING, headers=headers(), json=body), payloads))
        assert [response.status_code for response in results] == [200, 200]
        final = results[0].json()
        assert results[1].json() == final
        assert final["status"] == "finished"
        assert final["preferences"] in [body["preferences"] for body in payloads]
        assert results[0].headers["cache-control"] == "no-store"
        assert client.get(ONBOARDING, headers=headers("test.member.two")).json()["status"] == "required"
        assert client.get(PREFERENCES, headers=headers()).json() == final["preferences"]
    with TestClient(member_app(path)) as client:
        assert client.get(ONBOARDING, headers=headers()).json() == final
        assert client.put(ONBOARDING, headers=headers(), json={"action": "skip"}).json() == final


def test_skip_preserves_preferences_and_old_put_does_not_erase_the_new_setting(tmp_path):
    with TestClient(member_app(tmp_path / "members.db")) as client:
        old_payload = {"left_turn": 2, "uturn": 3, "congestion": 4, "max_extra_minutes": 7}
        skipped_user = headers("test.member.two")
        client.put(PREFERENCES, headers=skipped_user, json=old_payload).raise_for_status()
        skipped = {"status": "finished", "preferences": old_payload}
        assert client.put(ONBOARDING, headers=skipped_user, json={"action": "skip"}).json() == skipped
        assert client.put(ONBOARDING, headers=skipped_user, json=completion()).json() == skipped

        client.put(ONBOARDING, headers=headers(), json=completion()).raise_for_status()
        assert client.put(PREFERENCES, headers=headers(), json=old_payload).json() == old_payload
        assert client.get(PREFERENCES, headers=headers()).json() == {
            **old_payload, "max_extra_minutes_per_100km": 15
        }
        cleared = {**old_payload, "max_extra_minutes_per_100km": None}
        assert client.put(PREFERENCES, headers=headers(), json=cleared).json() == cleared
        assert client.get(PREFERENCES, headers=headers()).json() == cleared


@pytest.mark.parametrize("payload", [
    {"action": "continue"},
    {"action": "skip", "preferences": {}},
    {"action": "complete", "preferences": {"left_turn": 1}},
    {"action": "complete", "preferences": {"left_turn": 1, "max_extra_minutes_per_100km": None}},
    completion(max_extra_minutes_per_100km=-1),
    completion(max_extra_minutes_per_100km=31),
    completion(max_extra_minutes_per_100km=True),
    completion(max_extra_minutes_per_100km="10"),
    completion(left_turn=5),
])
def test_invalid_completion_leaves_account_pending(tmp_path, payload):
    with TestClient(member_app(tmp_path / "members.db")) as client:
        response = client.put(ONBOARDING, headers=headers(), json=payload)
        assert response.status_code == 422
        assert client.get(ONBOARDING, headers=headers()).json()["status"] == "required"


def test_failed_completion_rolls_back_the_preference_update(tmp_path):
    path = tmp_path / "members.db"
    with TestClient(member_app(path), raise_server_exceptions=False) as client:
        initial = client.get(ONBOARDING, headers=headers()).json()
        with Store(path).db() as conn:
            conn.execute("CREATE TRIGGER reject_onboarding BEFORE UPDATE ON member_onboarding "
                         "BEGIN SELECT RAISE(ABORT, 'test failure'); END;")
        assert client.put(ONBOARDING, headers=headers(), json=completion()).status_code == 500
        assert client.get(ONBOARDING, headers=headers()).json() == initial
        with Store(path).db() as conn:
            conn.execute("DROP TRIGGER reject_onboarding")
        assert client.put(ONBOARDING, headers=headers(), json=completion()).json()["status"] == "finished"


@pytest.mark.parametrize(("preferences", "expected"), [
    (Preferences(max_extra_minutes=10), 360),
    (Preferences(max_extra_minutes=2), 120),
    (Preferences(max_extra_minutes=10, max_extra_minutes_per_100km=None), 360),
    (Preferences(max_extra_minutes=10, max_extra_minutes_per_100km=0), 0),
    (Preferences(max_extra_minutes=10, max_extra_minutes_per_100km=10), 300),
    (Preferences(max_extra_minutes=10, max_extra_minutes_per_100km=20), 360),
])
def test_route_budget_uses_fastest_route_distance_and_retains_existing_cap(preferences, expected):
    routes = [
        Route(id="longer", duration_sec=1900, distance_m=100_000),
        Route(id="fastest", duration_sec=1800, distance_m=50_000),
    ]
    result = compare(routes, preferences, "MOCK")
    assert result["fastest_route_id"] == "fastest"
    assert result["allowed_extra_sec"] == expected
