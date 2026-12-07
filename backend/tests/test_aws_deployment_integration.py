"""Exercise the deployed service roles and gateway using local ASGI upstreams."""
import importlib.util
import json
from contextlib import ExitStack
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app import kakao
from app.user_auth import AuthFailure, SupabaseUserAuth
LAUNCH_PATH = Path(__file__).resolve().parents[2] / "deploy" / "launch.py"
spec = importlib.util.spec_from_file_location("launch", LAUNCH_PATH)
launch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launch)


ORIGIN = "https://team.example.test"
CODES = {f"demo{i}": str(i) * 32 for i in range(1, 4)}
USERS = {
    "Bearer fixture.member.one": "supabase:11111111-1111-4111-8111-111111111111",
    "Bearer fixture.member.two": "supabase:22222222-2222-4222-8222-222222222222",
}
GROWTH = "/api/v1/growth"
ASSETLINKS = "/.well-known/assetlinks.json"


@pytest.fixture
def stack(tmp_path, monkeypatch, request):
    private = tmp_path / "private"
    private.mkdir()
    (private / "runtime.env").write_text(
        "KAKAO_REST_API_KEY=fixture-only\n"
        "SUPABASE_URL=https://identity.example.test\n"
        "SUPABASE_PUBLISHABLE_KEY=sb_publishable_fixture_only\n", encoding="utf-8",
    )
    (private / "team-fixed-url.txt").write_text(ORIGIN, encoding="utf-8")
    (private / "team-codes.json").write_text(json.dumps(CODES), encoding="utf-8")
    (private / "android-assetlinks.json").write_text(json.dumps([{
        "relation": ["delegate_permission/common.handle_all_urls"],
        "target": {
            "namespace": "android_app",
            "package_name": getattr(request, "param", "com.driveup.app"),
            "sha256_cert_fingerprints": [":".join(["AB"] * 32)],
        },
    }]), encoding="utf-8")
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html>OAuth frontend</html>", encoding="utf-8")
    state = tmp_path / "state"

    async def verify(_self, authorization):
        identity = USERS.get(authorization)
        if identity is None:
            raise AuthFailure(401)
        return identity

    async def places(query, key):
        assert key == "fixture-only"
        return [{"name": query}]

    monkeypatch.setattr(SupabaseUserAuth, "verify", verify)
    monkeypatch.setattr(kakao, "places", places)
    monkeypatch.setenv("DRIVEUP_ITS_EXPERIMENT", "0")
    for name in (
        "KAKAO_REST_API_KEY", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "DRIVEUP_MODE",
        "DRIVEUP_AUTH_MODE", "DRIVEUP_MEMBER_NAVIGATION", "DRIVEUP_TEAM_CODES_FILE", "DRIVEUP_DB_PATH",
    ):
        monkeypatch.delenv(name, raising=False)

    requests = []
    upstreams = {}

    async def route(request):
        requests.append(request)
        assert request.url.host == "127.0.0.1"
        return await upstreams[request.url.port].handle_async_request(request)

    with ExitStack() as contexts:
        clients = {}
        for role in ("guest", "apk", "member"):
            monkeypatch.setenv("DRIVEUP_GUEST_DAILY_CALLS", "2")
            app = launch.application_for(role, state_dir=state, private_dir=private)
            upstreams[launch.PORTS[role]] = httpx.ASGITransport(app=app, client=("127.0.0.1", 1))
            clients[role] = contexts.enter_context(TestClient(app, base_url=f"http://127.0.0.1:{launch.PORTS[role]}"))
        monkeypatch.setenv("DRIVEUP_GUEST_DAILY_CALLS", "2")
        web = launch.application_for("web", private_dir=private, dist=dist, transport=httpx.MockTransport(route))
        clients["web"] = contexts.enter_context(TestClient(web, base_url=ORIGIN, client=("127.0.0.1", 2)))
        yield clients, requests, state


def test_launch_roles_team_login_oauth_and_member_growth(stack):
    clients, requests, state = stack
    assert clients["guest"].get("/health").json()["authentication"] == "DEMO_ONLY"
    assert clients["apk"].get("/health").json()["authentication"] == "TEAM_PREVIEW_CODE"
    assert clients["member"].get("/health").json()["authentication"] == "SUPABASE_USER"
    assert clients["apk"].get("/download").status_code == 200
    assert {path.name for path in state.glob("*.db")} == {
        "guest.db", "apk.db", "apk.guest-budget.db", "member.db",
    }

    web = clients["web"]
    assert web.get("/_team/health").status_code == 200
    assert web.get("/auth/callback", follow_redirects=False).status_code == 303
    assert web.get("/_team/login").headers["referrer-policy"] == "same-origin"
    assert web.post("/_team/login", headers={"Origin": "null"}, data={"code": CODES["demo1"]}).status_code == 403
    login = web.post(
        "/_team/login", headers={"Origin": ORIGIN}, data={"code": CODES["demo3"]}, follow_redirects=False,
    )
    assert login.status_code == 303 and "HttpOnly" in login.headers["set-cookie"]
    assert web.get("/auth/callback").text == "<html>OAuth frontend</html>"
    assert web.get("/auth-check/config").json() == {
        "url": "https://identity.example.test", "publishable_key": "sb_publishable_fixture_only",
    }

    member_growth = "/account" + GROWTH
    mobile_growth = "/mobile-account" + GROWTH
    user_one, user_two = list(USERS)
    clients["member"].app.state.store.save_search(USERS[user_one], {"mode": "REAL", "routes": [{}]})
    assert web.get(member_growth).status_code == 401
    assert web.get(member_growth + "?user=demo1", headers={"Authorization": user_one}).status_code == 400
    for endpoint in (member_growth, mobile_growth):
        result = web.get(endpoint, headers={"Authorization": user_one, "X-Demo-User": "demo2"})
        assert result.status_code == 200
        assert result.json()["xp"] == 5 and result.headers["cache-control"] == "no-store"
        assert "set-cookie" not in result.headers
        assert web.get(endpoint, headers={"Authorization": user_two}).json()["xp"] == 0
    assert web.get(member_growth, headers={"Authorization": "Bearer stale.member.token"}).status_code == 401
    forwarded_growth = [request for request in requests if request.url.path == GROWTH]
    assert len(forwarded_growth) == 5
    assert all(request.url.port == 8011 for request in forwarded_growth)
    assert all("x-demo-user" not in request.headers and "cookie" not in request.headers for request in forwarded_growth)
    assert web.get("/api/v1/preferences").status_code == 200

    # A valid member token alone lets the APK read its own growth but not the team web endpoint.
    web.cookies.clear()
    assert web.get(member_growth, headers={"Authorization": user_one}).status_code == 401
    assert web.get(mobile_growth, headers={"Authorization": user_one}).json()["xp"] == 5


def test_launch_web_apk_guest_budget_and_android_proxy_host(stack):
    clients, requests, _state = stack
    web = clients["web"]
    association = {"Host": "localhost", "X-Forwarded-Host": "team.example.test"}
    for route in (ASSETLINKS, "/auth/android/callback"):
        result = web.get(route, headers=association)
        assert result.status_code == 200 and result.headers["cache-control"] == "no-store"
        assert web.get(route, headers={**association, "X-Forwarded-Host": "wrong.example.test"}).status_code == 404
    assert web.get(ASSETLINKS, headers=association).json()[0]["target"]["package_name"] == "com.driveup.app"

    token = {"X-DriveUp-Guest-Token": "a" * 64}
    place = "/api/v1/places?q=fixture"
    assert web.get(place, headers={"X-DriveUp-Guest-Token": "invalid"}).status_code == 401
    assert web.get(place, headers={**token, "X-DriveUp-Team-Code": CODES["demo1"]}).status_code == 401
    assert web.get(place, headers={**token, "Authorization": next(iter(USERS))}).status_code == 401
    assert not requests
    for _ in range(2):
        result = web.get(place, headers=token)
        assert result.status_code == 200 and result.json()["items"] == [{"name": "fixture"}]
    limited = web.get(place, headers=token)
    assert limited.status_code == 429 and limited.headers["cache-control"] == "no-store"
    # A new install token cannot reset the shared provider-call cap.
    assert web.get(place, headers={"X-DriveUp-Guest-Token": "b" * 64}).status_code == 429
    assert web.get(place, headers={"X-DriveUp-Team-Code": CODES["demo1"]}).status_code == 200
    assert all(request.url.port == 8001 for request in requests)


def test_member_avatar_selection_is_shared_between_browser_and_apk(stack):
    clients, requests, _state = stack
    web = clients["web"]
    browser = "/account/api/v1/avatar"
    mobile = "/mobile-account/api/v1/avatar"
    owner, other = ({"Authorization": token} for token in USERS)
    browser_owner = {**owner, "Origin": ORIGIN}
    assert web.get(browser, headers=browser_owner).status_code == 401
    assert web.get(mobile).status_code == 401
    assert web.get(mobile, headers=owner).json() == {"avatar_kind": None}
    login = web.post("/_team/login", headers={"Origin": ORIGIN}, data={"code": CODES["demo1"]},
                     follow_redirects=False)
    assert login.status_code == 303
    assert web.get(browser + "?user=demo1", headers=browser_owner).status_code == 400
    assert web.get(browser).status_code == 401
    chosen = {"avatar_kind": "chick"}
    saved = web.put(browser, headers=browser_owner, json=chosen)
    assert saved.status_code == 200 and saved.json() == chosen
    assert saved.headers["cache-control"] == "no-store"
    assert web.get(mobile, headers=owner).json() == chosen
    assert web.put(mobile, headers=owner, json={"avatar_kind": "parrot"}).json() == chosen
    assert web.get(browser, headers=other).json() == {"avatar_kind": None}
    assert web.get("/api/v1/avatar", headers=owner).status_code == 404
    assert all(request.url.port == 8011 for request in requests)


@pytest.mark.parametrize("stack", ["com.driveup.app.v4"], indirect=True)
def test_v4_build_can_verify_app_links_and_reach_mobile_growth(stack):
    clients, requests, _state = stack
    web = clients["web"]
    link = web.get(ASSETLINKS)
    assert link.status_code == 200
    assert link.json()[0]["target"]["package_name"] == "com.driveup.app.v4"
    assert web.get("/auth/android/callback").status_code == 200
    growth = "/mobile-account" + GROWTH
    assert web.get(growth).status_code == 401
    assert web.get(growth, headers={"Authorization": next(iter(USERS))}).status_code == 200
    assert [call.url.port for call in requests] == [8011, 8011]
