"""Reported works are attached only to their traversed directed road, even on retry/reroute."""
from datetime import datetime, timedelta, timezone
from xml.etree import ElementTree as ET

import pytest
from pyproj import CRS, Transformer
import shapefile
from threading import Event

from app import gyeonggi_incidents, its_incidents, its_network_index, navigation_speed, road_mix
from app.its_traffic import KST, TrafficUnavailable, VerifiedLinkOverlap


NOW = datetime(2026, 11, 29, 1, tzinfo=timezone.utc)


def row(**changes):
    return dict({"eventType": "공사", "startDate": "20261129093000", "endDate": "",
                 "coordX": "127", "coordY": "37.001", "linkId": "100",
                 "roadName": "시험국도", "lanesBlocked": "2차로 차단"}, **changes)


def document(rows, *, total=None, code="0"):
    response = ET.Element("response")
    ET.SubElement(ET.SubElement(response, "header"), "resultCode").text = code
    body = ET.SubElement(response, "body")
    ET.SubElement(body, "totalCount").text = str(len(rows) if total is None else total)
    items = ET.SubElement(body, "items")
    for data in rows:
        item = ET.SubElement(items, "item")
        for key, val in data.items():
            ET.SubElement(item, key).text = val
    return ET.tostring(response, encoding="utf-8")


def test_active_rows_and_incomplete_reports():
    valid, complete = its_incidents.parse_events(document([
        row(eventType="교통사고"), row(eventType="작업"), row(eventType="기상"),
        row(startDate="20261129110000"), row(endDate="20261129095000"),
    ]), NOW)
    assert complete and [event.kind for event in valid] == ["accident", "construction"]
    assert its_incidents.parse_events(document([]), NOW) == ([], True)
    assert its_incidents.parse_events(document([row(linkId=""), row(startDate="20201127075753")], total=4), NOW) == ([], False)
    assert its_incidents.parse_events(document([row(endDate="unknown")]), NOW) == ([], False)
    with pytest.raises(TrafficUnavailable):
        its_incidents.parse_events(document([], code="1"), NOW)
    with pytest.raises(TrafficUnavailable):
        its_incidents.parse_events(b"<html>unavailable</html>", NOW)


def test_sample_credential_never_becomes_live_coverage(tmp_path):
    with pytest.raises(TrafficUnavailable):
        its_incidents.configured_incidents(tmp_path, "test")([])


def build_network(directory, rank, forward="100", reverse="110", reverse_limit=50, diverging_ramp=False):
    crs = CRS.from_epsg(5179)
    project = Transformer.from_crs(4326, crs, always_xy=True)
    line = [project.transform(127.0, y) for y in (37.0, 37.003)]
    ramp_end = (line[1][0] + 36, line[1][1])
    for name in ("MOCT_NODE", "MOCT_LINK"):
        (directory / (name + ".prj")).write_text(crs.to_wkt())
    with shapefile.Writer(str(directory/"MOCT_NODE"), shapeType=shapefile.POINT) as nodes:
        nodes.field("NODE_ID", "C")
        for name, point in zip(("start", "end"), line):
            nodes.point(*point)
            nodes.record(name)
        if diverging_ramp:
            nodes.point(*ramp_end)
            nodes.record("ramp")
    with shapefile.Writer(str(directory/"MOCT_LINK"), shapeType=shapefile.POLYLINE) as links:
        for field in ("LINK_ID", "F_NODE", "T_NODE", "ROAD_RANK"):
            links.field(field, "C")
        links.field("MAX_SPD", "N")
        links.line([line])
        links.record(forward, "start", "end", rank, 50)
        links.line([line[::-1]])
        links.record(reverse, "end", "start", rank, reverse_limit)
        if diverging_ramp:
            links.line([[line[0], ramp_end]])
            links.record("120", "start", "ramp", rank, 30)


def indexed_speed_lookup(directory, monkeypatch):
    # These assertions exercise direction and geometry; cold startup has its own test.
    version = its_network_index.dataset_version(directory)
    database = its_network_index.build_index(directory, version, directory / "speed-test.sqlite")
    monkeypatch.setattr(navigation_speed, "configured_index", lambda _: lambda: database)
    return navigation_speed.configured_speed_limits(directory)


def test_speed_limits_match_direction_and_exclude_unknown_roads(tmp_path, monkeypatch):
    build_network(tmp_path, "103", reverse_limit=70)
    lookup = indexed_speed_lookup(tmp_path, monkeypatch)

    def raw(vertices):
        return {"sections": [{"roads": [{"vertexes": vertices}]}]}

    assert lookup(raw([127.0, 37.0005, 127.0, 37.002])) == [{"start": 0.0, "end": 1.0, "kmh": 50}]
    assert lookup(raw([127.0, 37.002, 127.0, 37.0005])) == [{"start": 0.0, "end": 1.0, "kmh": 70}]
    assert lookup(raw([127.01, 37.0005, 127.01, 37.002])) == []


def test_speed_limit_does_not_assign_main_road_or_ramp_inside_shared_corridor(tmp_path, monkeypatch):
    build_network(tmp_path, "103", reverse_limit=70, diverging_ramp=True)
    lookup = indexed_speed_lookup(tmp_path, monkeypatch)
    project = Transformer.from_crs(4326, 5179, always_xy=True)
    unproject = Transformer.from_crs(5179, 4326, always_xy=True)
    x, y = project.transform(127.0, 37.003)
    for end, expected in [((127.0, 37.003), 50), (unproject.transform(x + 36, y), 30)]:
        result = lookup({"sections": [{"roads": [{"vertexes": [127.0, 37.0, *end]}]}]})
        assert len(result) == 1
        assert .30 < result[0]["start"] < .37
        assert result[0]["end"] == pytest.approx(1)
        assert result[0]["kmh"] == expected


def test_road_mix_uses_total_distance_with_a_separate_unverified_share():
    matches = [VerifiedLinkOverlap(link, i * 100, (i + 1) * 100)
               for i, link in enumerate(("expressway", "national", "urban", "unknown"))]
    result = road_mix.distance_shares(matches, 500, {"expressway": "101", "national": "103", "urban": "102"})
    assert result == {"expressway_pct": 20, "national_pct": 20, "other_pct": 20, "unknown_pct": 40}
    assert sum(road_mix.distance_shares(matches[:3], 300, {"expressway": "101", "national": "103", "urban": "108"}).values()) == 100
    assert road_mix.distance_shares(matches, 500, {}) is None


@pytest.mark.parametrize(("rank", "field"), [("101", "expressway_pct"), ("103", "national_pct")])
def test_road_mix_matches_the_traversed_link(tmp_path, monkeypatch, rank, field):
    build_network(tmp_path, rank)
    version = its_network_index.dataset_version(tmp_path)
    database = its_network_index.build_index(tmp_path, version, tmp_path / "index.sqlite")
    monkeypatch.setattr(road_mix, "configured_index", lambda path: lambda: database)
    routes = [
        {"id": name, "geometry": [{"longitude": longitude, "latitude": lat} for lat in (37.0005, 37.002)]}
        for name, longitude in (("on-road", 127.0), ("outside", 127.01))
    ]
    result = road_mix.configured_road_mix(tmp_path)(routes)
    assert result["on-road"][field] == 100
    assert result["outside"] is None


@pytest.mark.parametrize("rank,expected", [("103", "available"), ("106", "partial")])
def test_events_use_link_direction_and_position_within_traversed_portion(tmp_path, monkeypatch, rank, expected):
    build_network(tmp_path, rank)
    cache = tmp_path / "cache"
    monkeypatch.setenv("DRIVEUP_ITS_INDEX_DIR", str(cache))
    version = its_network_index.dataset_version(tmp_path)
    # This test checks incident matching after the index has been published.
    its_network_index.build_index(tmp_path, version, cache / f"v1-{version}.sqlite")
    now = datetime.now(KST)
    reported_rows = [row(), row(), row(coordY="37.0028"), row(coordX="127.001"),
                     row(linkId="110", eventType="교통사고"), row(linkId="1234")]
    for record in reported_rows:
        record["startDate"] = (now - timedelta(minutes=5)).strftime("%Y%m%d%H%M%S")
    reported, complete = its_incidents.parse_events(document(reported_rows), now)
    calls = []

    def fetch(key, bounds):
        calls.append(bounds)
        return reported, complete

    monkeypatch.setattr(its_incidents, "fetch_events", fetch)
    lookup = its_incidents.configured_incidents(tmp_path, "synthetic")
    points = [{"longitude": 127.0, "latitude": y} for y in (37., 37.002)]
    reports = lookup([{"id": "a", "geometry": points}, {"id": "b", "geometry": points[::-1]}])
    assert len(calls) == 1
    assert reports["a"]["status"] == "partial"  # Two unlocated events on the traversed link.
    assert reports["b"]["status"] == expected
    assert [i["kind"] for i in reports["a"]["items"]] == ["construction"]
    assert [i["kind"] for i in reports["b"]["items"]] == ["accident"]
    assert reports["a"]["items"][0]["distance_m"] == pytest.approx(111, abs=2)
    assert reports["a"]["items"][0]["restriction"] == "2차로 차단"
    assert datetime.fromisoformat(reports["a"]["valid_until"]) > now
    monkeypatch.setattr(its_incidents, "fetch_events", lambda *args: ([], True))
    empty = lookup([{"id": "a", "geometry": points}])["a"]
    assert empty["status"] == ("available" if rank == "103" else "unavailable") and empty["items"] == []
    monkeypatch.setattr(its_incidents, "fetch_events", lambda *args: ([], False))
    assert lookup([{"id": "a", "geometry": points}])["a"]["status"] == ("partial" if rank == "103" else "unavailable")


def test_index_reuses_published_data_and_only_reads_corridor(tmp_path, monkeypatch):
    monkeypatch.setenv("DRIVEUP_ITS_INDEX_DIR", str(tmp_path / "cache"))
    build_network(tmp_path, "103")
    ready = its_network_index.configured_index(tmp_path)
    first = ready()
    version = its_network_index.dataset_version(tmp_path)
    # A different worker can reuse the published index with no shapefile scan.
    with monkeypatch.context() as m:
        def unexpected_read(*args, **kwargs):
            pytest.fail("A warm index must not reopen a national shapefile")

        m.setattr(shapefile, "Reader", unexpected_read)
        assert its_network_index.build_index(tmp_path, version, first) == first
        assert its_network_index.indexed_links(first, [(0, 0, 10, 10)]) == ([], {}, {})
        proj = Transformer.from_crs(4326, 5179, always_xy=True)
        x, y = proj.transform(127, 37.001)
        bbox = x-5, y-5, x+5, y+5
        links, ranks, limits = its_network_index.indexed_links(first, [bbox, bbox])
        assert len(links) == 2 and links[0].points == links[1].points[::-1]
        assert set(ranks.values()) == {"103"} and set(limits.values()) == {50}
    # Replacing even a single source file invalidates all previously matched routes.
    with (tmp_path / "MOCT_NODE.prj").open("a", encoding="utf-8") as out:
        out.write("\n")
    assert ready() != first


def test_first_build_does_not_hold_route_open(tmp_path, monkeypatch):
    monkeypatch.setenv("DRIVEUP_ITS_INDEX_DIR", str(tmp_path / "cache"))
    build_network(tmp_path, "103")
    started, resume = Event(), Event()
    original = its_network_index.build_index

    def slow(*args):
        started.set()
        assert resume.wait(timeout=5)
        return original(*args)

    monkeypatch.setattr(its_network_index, "build_index", slow)
    ready = its_network_index.configured_index(tmp_path)
    assert started.wait(timeout=2)
    try:
        with pytest.raises(TrafficUnavailable):
            ready()
    finally:
        resume.set()
    assert ready().is_file()


def region_document(rows, *, code="0", count=None):
    root = ET.Element("serviceresult")
    head = ET.SubElement(root, "msgheader")
    ET.SubElement(head, "headercd").text = code
    ET.SubElement(head, "itemcount").text = str(len(rows) if count is None else count)
    body = ET.SubElement(root, "msgbody")
    for row in rows:
        item = ET.SubElement(body, "itemlist")
        for key, value in row.items():
            ET.SubElement(item, key).text = value
    return ET.tostring(root, encoding="utf-8")


def region_row(**changes):
    return {"regseq": "example", "incidesc": "[공사] 부분 통제", "linkid": "1000000001",
            "startdate": "2026-11-28 10:00:00", "estenddate": "2026-12-01 10:00:00",
            "enddate": "", "coord_x": "127", "coord_y": "37.001", "inciplace1": "시험도로",
            "restricttype": "2차로", **changes}


def test_regional_wire_format_and_category_are_strict():
    rows = [region_row(), region_row(), region_row(incidesc="[교통사고] 신고", regseq="second"),
            region_row(incidesc="[장애물] 사고 주의"), region_row(incidesc="[차량고장] 사고 주의"),
            region_row(incidesc="[도로폐쇄] 공사 인근"), region_row(incidesc="이전 공사와 무관"),
            region_row(enddate="2026-11-29 09:00:00"), region_row(estenddate="2026-11-28 12:00:00"),
            region_row(startdate="2026-12-25 08:00:00"), region_row(linkid="1234"),
            region_row(coord_x=""), region_row(coord_y="900"), region_row(estenddate="unknown")]
    events = gyeonggi_incidents.parse_gyeonggi_events(region_document(rows), NOW)
    assert [e.kind for e in events] == ["construction", "accident"]
    assert events[0].restriction == "2차로" and events[0].source == "gyeonggi"
    assert not gyeonggi_incidents.parse_gyeonggi_events(region_document([], code="4"), NOW)
    for invalid in (region_document([], code="8"), region_document([], count=2), b"<html/>",
                    b'<!DOCTYPE a [<!ENTITY x "bad">]><a/>'):
        with pytest.raises(TrafficUnavailable):
            gyeonggi_incidents.parse_gyeonggi_events(invalid, NOW)


def test_regional_match_survives_national_failure_and_preserves_freshness(tmp_path, monkeypatch):
    build_network(tmp_path, "103", "1000000001", "1000000002")
    received = datetime.now(timezone.utc) - timedelta(minutes=2)
    events = (its_incidents.Incident("construction", "1000000001", (127., 37.001),
                                    received - timedelta(hours=1), received + timedelta(days=1),
                                    "시험도로", "2차로", "gyeonggi"),)
    calls = []

    def fetch(key):
        calls.append(key)
        return events, received

    def down(*args, **kwargs):
        raise TrafficUnavailable("national lookup unavailable")

    monkeypatch.setattr(gyeonggi_incidents, "fetch_gyeonggi_events", fetch)
    monkeypatch.setattr(its_incidents, "fetch_events", down)
    lookup = its_incidents.configured_incidents(tmp_path, "national", gyeonggi_key="regional")
    coords = [{"longitude": 127., "latitude": y} for y in (37., 37.002)]
    routes = [{"id": "f", "geometry": coords}, {"id": "r", "geometry": coords[::-1]}]
    for _ in range(2):
        result = lookup(routes)
        assert result["f"]["source"] == "gyeonggi" and result["f"]["status"] == "partial"
        assert result["f"]["items"][0]["distance_m"] == pytest.approx(111, abs=2)
        assert result["f"]["items"][0]["source"] == "gyeonggi"
        assert datetime.fromisoformat(result["f"]["valid_until"]) == received + timedelta(minutes=5)
        assert result["r"]["status"] == "unavailable" and not result["r"]["items"]
    assert calls == ["regional", "regional"]

    # Two independent, active events from different sources on the same road.
    accident = its_incidents.Incident("accident", "1000000001", (127., 37.0015),
                                     received, received + timedelta(hours=1), "시험도로", "")
    monkeypatch.setattr(its_incidents, "fetch_events", lambda *a, **kw: ([accident], True))
    combined = lookup(routes)["f"]
    assert combined["source"] == "its_and_gyeonggi"
    assert [item["source"] for item in combined["items"]] == ["gyeonggi", "its"]


def test_history_without_live_provider_reuses_directed_geometry(tmp_path):
    build_network(tmp_path, "103")
    captured = []

    def history(project, paths, matches, now):
        captured.append(matches[0][0][0].link_id)
        return [{"checked_at": now.isoformat()}]

    lookup = its_incidents.configured_incidents(tmp_path, "", history_lookup=history)
    result = lookup([{"id": "route", "geometry": [
        {"longitude": 127., "latitude": 37.}, {"longitude": 127., "latitude": 37.002}]}])["route"]
    assert captured == ["100"] and result["history"]["checked_at"]
    assert result["status"] == "unavailable" and result["items"] == []
