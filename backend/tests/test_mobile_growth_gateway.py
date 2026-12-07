import importlib.util
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from app.growth import growth_summary


GATEWAY_PATH = Path(__file__).resolve().parents[2] / "scripts" / "run_shared_web.py"
spec = importlib.util.spec_from_file_location("shared_web", GATEWAY_PATH)
gateway = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gateway)

ORIGIN = "https://team.example.test"
GROWTH_PATH = "/mobile-account/api/v1/growth"
TEAM_CODES = {f"demo{i}": str(i) * 32 for i in range(1, 4)}


def test_mobile_growth_requires_navigation_mode_and_forwards_only_bearer(tmp_path):
    (tmp_path / "index.html").write_text("<html>built app</html>", encoding="utf-8")
    calls = []
    record = growth_summary(5, 0, first_search=True)

    def upstream(request):
        calls.append(request)
        if request.url.path == "/health":
            return httpx.Response(200, json={"authentication": "SUPABASE_USER"})
        if request.headers["authorization"] == "Bearer expired.test.member":
            return httpx.Response(401)
        return httpx.Response(200, json=record, headers={"Set-Cookie": "ignored=1"})

    settings = {
        "mobile_account": True,
        "transport": httpx.MockTransport(upstream),
    }
    valid_bearer = {"Authorization": "Bearer example.test.member"}

    app = gateway.shared_app(tmp_path, TEAM_CODES, ORIGIN, **settings)
    with TestClient(app, base_url=ORIGIN) as legacy:
        assert legacy.get(GROWTH_PATH, headers=valid_bearer).status_code == 404

    app = gateway.shared_app(tmp_path, TEAM_CODES, ORIGIN, mobile_navigation=True, **settings)
    with TestClient(app, base_url=ORIGIN) as client:
        missing = client.get(GROWTH_PATH, headers={"X-Demo-User": "demo1"})
        assert missing.status_code == 401
        assert missing.headers["www-authenticate"] == "Bearer"
        assert missing.headers["cache-control"] == "no-store"
        assert client.post(GROWTH_PATH, headers=valid_bearer, json={}).status_code == 404
        assert client.get(GROWTH_PATH + "?user=demo1", headers=valid_bearer).status_code == 400
        assert not calls

        response = client.get(
            GROWTH_PATH,
            headers={
                **valid_bearer,
                "Cookie": "ignored=1",
                "X-Demo-User": "demo2",
                "X-DriveUp-Team-Code": TEAM_CODES["demo1"],
            },
        )
        assert response.status_code == 200
        assert response.json() == record
        assert response.headers["cache-control"] == "no-store"
        assert "set-cookie" not in response.headers

        expired = client.get(GROWTH_PATH, headers={"Authorization": "Bearer expired.test.member"})
        assert expired.status_code == 401
        assert expired.headers["cache-control"] == "no-store"

    assert [(r.method, r.url.path) for r in calls] == [
        ("GET", "/health"),
        ("GET", "/api/v1/growth"),
        ("GET", "/health"),
        ("GET", "/api/v1/growth"),
    ]
    health, growth = calls[:2]
    assert growth.url.host == "127.0.0.1" and growth.url.port == 8011
    assert growth.headers["authorization"] == valid_bearer["Authorization"]
    assert "authorization" not in health.headers
    assert all(not {"cookie", "x-demo-user", "x-driveup-team-code"} & r.headers.keys() for r in calls)


def test_web_navigation_requires_team_session_and_member_bearer(tmp_path):
    (tmp_path / "index.html").write_text("<html>built app</html>", encoding="utf-8")
    seen = []

    def upstream(request):
        if request.url.path == "/health":
            return httpx.Response(200, json={"authentication": "SUPABASE_USER"})
        seen.append((request.method, request.url.path, request.headers["authorization"]))
        assert "cookie" not in request.headers
        return httpx.Response(200, json={"member_navigation": True})

    app = gateway.shared_app(tmp_path, TEAM_CODES, ORIGIN, transport=httpx.MockTransport(upstream))
    with TestClient(app, base_url=ORIGIN) as client:
        status = "/account/api/v1/preview-status"
        sessions = "/account/api/v1/navigation/sessions"
        reroute = sessions + "/11111111-1111-4111-8111-111111111111/reroute"
        bearer = {"Authorization": "Bearer example.test.member"}
        assert client.get(status, headers=bearer).status_code == 401
        assert client.post("/_team/login", headers={"Origin": ORIGIN}, data={"code": TEAM_CODES["demo1"]}).status_code == 200
        assert client.get(status).status_code == 401
        assert client.get(sessions + "/unknown", headers=bearer).status_code == 404
        assert client.post(reroute, headers=bearer, json={}).status_code == 403
        assert client.get(status, headers=bearer).json() == {"member_navigation": True}
        assert client.get(sessions + "/active", headers=bearer).status_code == 200
        assert client.post(reroute, headers={**bearer, "Origin": ORIGIN}, json={}).status_code == 200
    assert [(method, path) for method, path, _ in seen] == [
        ("GET", "/api/v1/preview-status"), ("GET", "/api/v1/navigation/sessions/active"),
        ("POST", "/api/v1/navigation/sessions/11111111-1111-4111-8111-111111111111/reroute"),
    ]


def test_reconnect_diagnostics_forward_only_known_reasons_and_keep_gateway_timeouts(tmp_path):
    (tmp_path / "index.html").write_text("<html>built app</html>", encoding="utf-8")
    reason_header = "X-DriveUp-Navigation-Reason"
    path = "/mobile-account/api/v1/navigation/sessions/11111111-1111-4111-8111-111111111111"
    reason = "POSITION_OFF_ROUTE"

    def upstream(request):
        if request.url.path == "/health":
            return httpx.Response(200, json={"authentication": "SUPABASE_USER"})
        if request.url.path.endswith("/reroute"):
            raise httpx.ReadTimeout("private transport detail", request=request)
        return httpx.Response(409, json={"detail": "private response detail"}, headers={reason_header: reason})

    app = gateway.shared_app(tmp_path, TEAM_CODES, ORIGIN, transport=httpx.MockTransport(upstream),
                             mobile_account=True, mobile_navigation=True)
    with TestClient(app, base_url=ORIGIN) as client:
        bearer = {"Authorization": "Bearer example.test.member"}
        match = client.post(path + "/matched", headers=bearer, json={})
        assert match.status_code == 409 and match.headers[reason_header] == "POSITION_OFF_ROUTE"
        assert "private" not in match.text
        assert reason_header not in client.post(path + "/finish", headers=bearer, json={}).headers
        reason = "arbitrary upstream text"
        assert reason_header not in client.post(path + "/matched", headers=bearer, json={}).headers
        timed_out = client.post(path + "/reroute", headers=bearer, json={})
        assert timed_out.status_code == 504 and timed_out.headers[reason_header] == "TIMEOUT"

def test_original_passage_samples_use_authenticated_member_gateway(tmp_path):
    (tmp_path / "index.html").write_text("<html>built app</html>", encoding="utf-8")
    session = "/api/v1/navigation/sessions/11111111-1111-4111-8111-111111111111/samples"
    received = []
    body = {"route_version": 1, "fixes": [{"accuracy_m": 5.0, "observed_at_ms": 123}]}
    bearer = {"Authorization": "Bearer example.test.member"}
    def upstream(request):
        if request.url.path == "/health":
            return httpx.Response(200, json={"authentication": "SUPABASE_USER"})
        assert request.method == "POST" and request.url.path == session
        assert request.headers["authorization"] == bearer["Authorization"]
        received.append(request.content)
        return httpx.Response(200, json={"accepted": True})

    app = gateway.shared_app(tmp_path, TEAM_CODES, ORIGIN, transport=httpx.MockTransport(upstream),
                             mobile_account=True, mobile_navigation=True)
    with TestClient(app, base_url=ORIGIN) as client:
        assert client.post("/mobile-account" + session, json=body).status_code == 401
        assert client.post("/mobile-account" + session, headers=bearer, json=body).json() == {"accepted": True}
        client.post("/_team/login", headers={"Origin": ORIGIN}, data={"code": TEAM_CODES["demo1"]}).raise_for_status()
        assert client.post("/account" + session, headers=bearer, json=body).status_code == 403
        assert client.post("/account" + session, headers={**bearer, "Origin": ORIGIN}, json=body).json() == {"accepted": True}
    assert len(received) == 2 and received[0] == received[1]
