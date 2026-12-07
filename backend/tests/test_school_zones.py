from datetime import date

import pytest

from app.guidance import snapshot_from_raw
from app.school_zones import YANGWON, configured_school_zones


def road(name, points):
    return {"name": name, "vertexes": [coord for pair in points for coord in pair]}


def route(*roads):
    return {"sections": [{"roads": list(roads)}]}


def interpolate(a, b, ratio):
    return tuple(start + (end - start) * ratio for start, end in zip(a, b))


lookup = configured_school_zones(today=lambda: date(2026, 12, 3))


@pytest.mark.parametrize("zone", YANGWON)
@pytest.mark.parametrize("reverse", [False, True])
def test_both_boundaries_match_a_complete_named_two_way_school_road(zone, reverse):
    a, b = (zone.end, zone.start) if reverse else (zone.start, zone.end)
    before, after = interpolate(a, b, -0.5), interpolate(a, b, 1.5)
    middle = interpolate(a, b, 0.5)
    [span] = lookup(route(road("교차도로", [before, a]),
                          road(zone.name, [a, middle]), road(zone.name, [middle, b, after])))
    assert span["start"] == pytest.approx(0.25, abs=.001)
    assert span["end"] == pytest.approx(0.75, abs=.001)
    assert span["kmh"] == 20


def test_adjacent_parallel_crossing_and_partial_school_road_are_ineligible():
    zone = YANGWON[1]
    a, b = zone.start, zone.end
    mid = interpolate(a, b, .5)
    assert lookup(route(road("주변도로", [a, b]))) == []
    assert lookup(route(road(zone.name, [mid, b]))) == []
    assert lookup(route(road(zone.name, [(a[0], a[1]+.0001), (b[0], b[1]+.0001)]))) == []
    assert lookup(route(road(zone.name, [a, (mid[0], mid[1]+.0002), b]))) == []
    assert lookup(route(road(zone.name, [a, mid]), road("샛길", [mid, b]))) == []
    assert lookup(route(road(zone.name, [a, interpolate(a,b,.1)]),
                        road(zone.name, [interpolate(a,b,.9), b]))) == []
    assert lookup(route(road(zone.name, [a, b, a]))) == []


def test_stale_designations_are_not_awarded():
    zone = YANGWON[0]
    old = configured_school_zones(today=lambda: date(2027, 7, 1))
    assert old(route(road(zone.name, [zone.start, zone.end]))) == []


def test_internal_guidance_snapshot_retains_road_identity_and_reads_old_snapshots():
    zone = YANGWON[1]
    segment = road(zone.name, [zone.start, zone.end])
    guides = [
        {"x": lon, "y": lat, "type": kind, "guidance": text, "distance": distance,
         "duration": seconds, "road_index": link}
        for (lon, lat), kind, text, distance, seconds, link in
        [(zone.start, 100, "출발", 0, 0, 0), (zone.end, 101, "도착", 110, 30, -1)]
    ]
    raw = {"result_code": 0, "summary": {"distance": 110, "duration": 30},
           "sections": [{"distance": 110, "duration": 30, "roads": [segment], "guides": guides}]}
    current = snapshot_from_raw(raw)
    assert snapshot_from_raw(current["raw_route"]) == current
    assert lookup(current["raw_route"])[0]["kmh"] == 20
    del segment["name"]
    legacy = snapshot_from_raw(raw)
    assert snapshot_from_raw(legacy["raw_route"]) == legacy
    assert lookup(legacy["raw_route"]) == []
