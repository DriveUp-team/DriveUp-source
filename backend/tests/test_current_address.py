import importlib.util
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app import kakao
from app.main import create_app
from app.user_auth import SupabaseUserAuth

ENDPOINT = "/api/v1/places/current-address"
POINT = {"latitude": 37.0789561558879, "longitude": 127.423084873712}
BEARER = {"Authorization": "Bearer fixture.test.member"}


@pytest.mark.parametrize(("payload", "status", "result"), [
    ({"documents": [{"road_address": {"address_name": "안성시 시험로 1", "road_name": "시험로"},
                     "address": {"region_2depth_name": "안성시", "region_3depth_name": "시험동"}}]},
     200, {"road_address": "안성시 시험로 1", "road_name": "시험로", "locality": "안성시 시험동"}),
    ({"documents": []}, 200, {"road_address": None, "road_name": None, "locality": None}),
    ({"documents": [{"road_address": None, "address": {"region_2depth_name": "안성시"}}]},
     200, {"road_address": None, "road_name": None, "locality": "안성시"}),
    ({"documents": [None]}, 502, None),
    ({"documents": [{"road_address": {"address_name": []}}]}, 502, None),
])
def test_member_address_requires_verified_member_and_only_returns_display_fields(tmp_path, monkeypatch, payload, status, result):
    calls = []
    async def geocode(_client, url, key, params):
        assert key == "fixture-only"
        calls.append((url, params))
        return payload
    monkeypatch.setattr(kakao, "get_json", geocode)
    monkeypatch.setenv("KAKAO_REST_API_KEY", "fixture-only")
    def verify(request):
        assert request.headers["Authorization"] == BEARER["Authorization"]
        return httpx.Response(200, json={"id": "11111111-1111-4111-8111-111111111111",
                                        "role": "authenticated", "is_anonymous": False})
    auth = SupabaseUserAuth("https://unit-test.supabase.co", "sb_publishable_fixture", httpx.MockTransport(verify))
    with TestClient(create_app(tmp_path / "db.sqlite", "kakao", user_auth=auth)) as client:
        assert client.post(ENDPOINT, json=POINT).status_code == 401
        assert client.post(ENDPOINT, headers=BEARER, json={**POINT, "latitude": 95}).status_code == 422
        assert not calls
        response = client.post(ENDPOINT, headers=BEARER, json=POINT)
        assert response.status_code == status
        if result is not None:
            assert response.json() == result
        assert response.headers["cache-control"] == "no-store"
    assert calls == [("https://dapi.kakao.com/v2/local/geo/coord2address.json",
                      {"x": 127.4231, "y": 37.079, "input_coord": "WGS84"})]


def test_android_and_team_web_relay_address_only_for_authorized_members(tmp_path):
    spec = importlib.util.spec_from_file_location("address_gateway", Path(__file__).resolve().parents[2] / "scripts/run_shared_web.py")
    gateway = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gateway)
    origin = "https://team.example.test"
    codes = {f"demo{i}": str(i) * 32 for i in range(1, 4)}
    (tmp_path / "index.html").write_text("fixture", encoding="utf-8")
    def upstream(request):
        assert request.url.port == 8011
        if request.url.path == "/health":
            return httpx.Response(200, json={"authentication": "SUPABASE_USER"})
        assert request.method == "POST" and request.url.path == ENDPOINT
        assert request.headers["Authorization"] == BEARER["Authorization"]
        assert "cookie" not in request.headers and "x-demo-user" not in request.headers
        return httpx.Response(200, json={"road_name": "시험로", "road_address": None, "locality": None})
    app = gateway.shared_app(tmp_path, codes, origin, transport=httpx.MockTransport(upstream), mobile_account=True, mobile_navigation=True)
    with TestClient(app, base_url=origin) as client:
        assert client.post("/mobile-account"+ENDPOINT, json=POINT).status_code == 401
        assert client.post("/mobile-account"+ENDPOINT, headers=BEARER, json=POINT).json()["road_name"] == "시험로"
        assert client.post("/account"+ENDPOINT, headers={**BEARER, "Origin": origin}, json=POINT).status_code == 401
        assert client.post("/_team/login", headers={"Origin": origin}, data={"code": codes["demo1"]}).status_code == 200
        web = client.post("/account"+ENDPOINT, headers={**BEARER, "Origin": origin}, json=POINT)
        assert web.json()["road_name"] == "시험로"
        assert web.headers["cache-control"] == "no-store"
