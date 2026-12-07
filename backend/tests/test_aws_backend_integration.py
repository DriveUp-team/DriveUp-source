"""Use synthetic Kakao and ITS responses to exercise the AWS entry points."""
from datetime import datetime, timedelta, timezone

import pytest
import shapefile
from pyproj import CRS, Transformer
from fastapi.testclient import TestClient

from app import its_overlay, kakao, main
from app.demo import demo_routes
from app.its_traffic import TrafficObservation, TrafficUnavailable
from app.models import Preferences
from app.routing import compare


REQUEST = {
    "origin": {"latitude": 37.0, "longitude": 127.0},
    "destination": {"latitude": 37.03, "longitude": 127.03},
}
ANALYZE = "/api/v1/routes/analyze"
GROWTH = "/api/v1/growth"


@pytest.fixture
def kakao_routes(monkeypatch):
    async def collect(*_):
        return demo_routes("normal"), {"request_count": 1, "request_success_count": 1}

    monkeypatch.setattr(kakao, "collect_with_metrics", collect)


def test_aws_guest_limit_persists_without_earning_xp(tmp_path, kakao_routes):
    path = tmp_path / "apk.db"
    guest = {"X-DriveUp-Guest-Token": "a" * 64, "X-Demo-User": "demo3"}
    other_guest = {"X-DriveUp-Guest-Token": "b" * 64}
    team = {"X-DriveUp-Team-Code": "synthetic-team-code-unit-test"}

    def create():
        return main.create_app(path, "kakao", team_codes={"demo3": team["X-DriveUp-Team-Code"]}, guest_daily_calls=3)

    with TestClient(create()) as client:
        assert client.post(ANALYZE, json=REQUEST, headers={**guest, **team}).status_code == 401
        assert client.post(ANALYZE, json=REQUEST, headers={**guest, "Authorization": "Bearer a.b.c"}).status_code == 401
        assert client.post(ANALYZE, json=REQUEST, headers={**guest, "X-DriveUp-Guest-Token": "invalid"}).status_code == 401
        search = client.post(ANALYZE, json=REQUEST, headers=guest)
        assert search.status_code == 200
        assert search.json()["mode"] == "REAL"
        assert client.get(GROWTH, headers=guest).json()["xp"] == 0
        assert client.post(ANALYZE, json=REQUEST, headers=guest).status_code == 429
        assert client.post(ANALYZE, json=REQUEST, headers=team).status_code == 200
        assert client.get(GROWTH, headers=team).json()["xp"] == 5
        assert client.get(GROWTH, headers=guest).json()["xp"] == 0
    with TestClient(create()) as restarted:
        assert restarted.post(ANALYZE, json=REQUEST, headers=other_guest).status_code == 429


@pytest.mark.parametrize("traffic", ["disabled", "unavailable", "blended"])
def test_real_analysis_keeps_aws_personalization_with_or_without_its(tmp_path, kakao_routes, traffic):
    calls = []

    def overlay(routes):
        calls.append([route.id for route in routes])
        if traffic == "unavailable":
            raise TrafficUnavailable("synthetic ITS unavailability")
        return [route.model_copy(update={"congestion": 0.1}) for route in routes], "ITS_BLEND"

    with TestClient(main.create_app(
        tmp_path / "real.db", "kakao", its_overlay=None if traffic == "disabled" else overlay,
    )) as client:
        comparison = client.post(ANALYZE, json={**REQUEST, "preferences": Preferences(congestion=4).model_dump()}).json()

    candidates = demo_routes("normal")
    baseline = compare(candidates, Preferences(congestion=4), "REAL", personalized=True)
    assert comparison["score_version"] == "driveup-preference-v1"
    assert comparison["used_traffic"] is True
    assert len(calls) == int(traffic != "disabled")
    if traffic == "blended":
        assert all(route["congestion"] == 0.1 for route in comparison["routes"])
        assert any("국토교통부" in message for message in comparison["warnings"])
        assert comparison["routes"] != baseline["routes"]
    else:
        for candidate in comparison["routes"]:
            assert candidate["incidents"] == {"status": "unavailable", "items": []}
        assert [{k: v for k, v in candidate.items() if k not in {"incidents", "accident_hotspots"}}
                for candidate in comparison["routes"]] == baseline["routes"]
        assert comparison["warnings"] == baseline["warnings"]


def test_configured_its_is_opt_in(tmp_path, monkeypatch, kakao_routes):
    seen = []

    def configure(path, key):
        seen.append((path, key))
        return lambda routes: (routes, "LOW_COVERAGE")

    monkeypatch.setattr(main, "configured_overlay", configure)
    monkeypatch.setenv("DRIVEUP_MODE", "kakao")
    monkeypatch.setenv("DRIVEUP_AUTH_MODE", "demo")
    monkeypatch.setenv("DRIVEUP_MEMBER_NAVIGATION", "0")
    monkeypatch.setenv("DRIVEUP_GUEST_DAILY_CALLS", "0")
    monkeypatch.setenv("DRIVEUP_TEAM_CODES_FILE", "")
    monkeypatch.setenv("DRIVEUP_DB_PATH", str(tmp_path / "configured.db"))
    monkeypatch.setenv("DRIVEUP_ITS_EXPERIMENT", "0")
    monkeypatch.delenv("DRIVEUP_ITS_NODELINK_DIR", raising=False)
    monkeypatch.delenv("ITS_TRAFFIC_API_KEY", raising=False)

    with TestClient(main.configured_app()) as client:
        assert client.post(ANALYZE, json=REQUEST).status_code == 200
    assert seen == []

    monkeypatch.setenv("DRIVEUP_ITS_EXPERIMENT", "1")
    monkeypatch.setenv("DRIVEUP_ITS_NODELINK_DIR", str(tmp_path))
    monkeypatch.setenv("ITS_TRAFFIC_API_KEY", "synthetic-key")
    with TestClient(main.configured_app()) as client:
        assert client.post(ANALYZE, json=REQUEST).status_code == 200
    assert seen == [(tmp_path, "synthetic-key")]


@pytest.mark.parametrize("age_sec,expected_congestion", [(0, 0.5), (601, 0.7)])
def test_its_uses_projected_node_links_and_ignores_expired_reads(tmp_path, monkeypatch, age_sec, expected_congestion):
    route = demo_routes("single")[0]
    crs = CRS.from_epsg(5179)
    transform = Transformer.from_crs(4326, crs, always_xy=True)
    line = [transform.transform(point.longitude, point.latitude) for point in route.geometry]
    for dataset in ("MOCT_LINK", "MOCT_NODE"):
        (tmp_path / f"{dataset}.prj").write_text(crs.to_wkt(), encoding="utf-8")
    with shapefile.Writer(str(tmp_path / "MOCT_NODE"), shapeType=shapefile.POINT) as nodes:
        nodes.field("NODE_ID", "C")
        for name, (x, y) in zip(("from", "to"), (line[0], line[-1]), strict=True):
            nodes.point(x, y)
            nodes.record(name)
    with shapefile.Writer(str(tmp_path / "MOCT_LINK"), shapeType=shapefile.POLYLINE, encoding="cp949") as links:
        for field in ("LINK_ID", "F_NODE", "T_NODE", "ROAD_RANK"):
            links.field(field, "C")
        links.field("MAX_SPD", "N")
        links.line([line])
        links.record("100", "from", "to", "시험", 50)

    async def collect(*_):
        return [route], {"request_count": 1, "request_success_count": 1}

    def fetch(*_, **__):
        stamp = datetime.now(timezone.utc) - timedelta(seconds=age_sec)
        return [TrafficObservation("100", speed_kph=25, travel_time_sec=200, created_at=stamp)]

    monkeypatch.setattr(kakao, "collect_with_metrics", collect)
    monkeypatch.setattr(its_overlay, "fetch_observations", fetch)
    overlay = its_overlay.configured_overlay(tmp_path, "synthetic-key")
    with TestClient(main.create_app(tmp_path / "real.db", "kakao", its_overlay=overlay)) as client:
        response = client.post(ANALYZE, json={**REQUEST, "preferences": Preferences(congestion=4).model_dump()})
        assert response.status_code == 200
        comparison = response.json()
    assert comparison["routes"][0]["congestion"] == pytest.approx(expected_congestion)
    assert any("국토교통부" in message for message in comparison["warnings"]) is (age_sec == 0)


@pytest.mark.parametrize("level", range(5))
def test_congestion_changes_personal_score_when_selected(level):
    route = demo_routes("normal")[0]
    scores = []
    for congestion in (0.0, 1.0):
        candidate = route.model_copy(update={"congestion": congestion, "traffic_coverage": 1.0})
        result = compare([candidate], Preferences(congestion=level), "REAL", personalized=True)
        assert result["used_traffic"] == (level > 0)
        scores.append(result["routes"][0]["burden_score"])
    assert (scores[1] > scores[0]) == (level > 0)
