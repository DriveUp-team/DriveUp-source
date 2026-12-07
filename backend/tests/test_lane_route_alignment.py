"""Synthetic geometry tests; real captures are checked separately and privately."""
from copy import deepcopy
import importlib.util
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location(
    "lane_alignment", Path(__file__).resolve().parents[2] / "scripts/check_lane_route_alignment.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def fixture():
    def point(x, y):
        return [127 + x / 89000, 37 + y / 111000]

    paths = [[point(0, 0), point(0, 20)],
             [point(0, 20), point(-40, 60), point(-80, 60)],
             [point(-80, 60), point(-100, 60)]]
    route = paths[0] + paths[1] + paths[2]
    snapshot = {"raw_route": {"sections": [{"roads": [{"vertexes": [v for p in route for v in p]}]}]},
                "guides": [{"geometry_index": 3, "type": 1}]}
    features = [{"type": "Feature", "properties": {
        "id": str(i), "fromnodeid": str(i), "tonodeid": str(i+1),
        "linktype": "1" if i == 1 else "6", "laneno": 2},
        "geometry": {"type": "MultiLineString", "coordinates": [line]}}
        for i, line in enumerate(paths)]
    collection = {"type": "FeatureCollection", "features": features,
                  "crs": {"properties": {"name": "EPSG:4326"}}}
    return snapshot, collection


def test_connected_path_and_interior_guide_match_without_mutating_selection():
    route, data = fixture()
    before = deepcopy((route, data))
    result = module.compare(route, data, 0)
    assert result["matched_connected_paths"] == 1
    assert result["research_candidates"][0]["lane_number"] == 2
    assert result["lane_tts_ready"] is False
    assert (route, data) == before


def test_mapped_interval_stays_before_turn_and_does_not_grant_lane_change():
    route, data = fixture()
    # Provide an interior vertex on the approach, before the intersection.
    values = route["raw_route"]["sections"][0]["roads"][0]["vertexes"]
    values[2:2] = [127, 37 + 10 / 111000]
    route["guides"][0]["geometry_index"] += 1
    result = module.compare(route, data, 0)
    span = result["research_candidates"][0]["mapped_approach_interval"]
    assert span is not None
    vertices = span["vertex_span"]
    assert vertices["start_geometry_index"] <= vertices["end_geometry_index"] < route["guides"][0]["geometry_index"]
    assert span["length_on_selected_route_m"] > 0
    assert not span["is_physical_lane_start"] and not span["is_lane_change_permission"]
    assert result["lane_tts_ready"] is False


def test_sparse_vertices_do_not_turn_duplicate_points_into_a_prepare_interval():
    route, data = fixture()
    # The road centreline is offset from the lane centre; trim its uncertain edges.
    values = route["raw_route"]["sections"][0]["roads"][0]["vertexes"]
    for i in range(0, len(values), 2):
        values[i] += .00002
    result = module.compare(route, data, 0)
    span = result["research_candidates"][0]["mapped_approach_interval"]
    assert span["length_on_selected_route_m"] > 0
    assert span["vertex_span"] is None and span["requires_segment_progress"] is True
    assert not span["is_lane_change_permission"]
    assert span["start_anchor"]["segmentIndex"] == 0
    assert 0 < span["start_anchor"]["fraction"] < span["end_anchor"]["fraction"] < 1


def test_fractional_anchor_skips_duplicates_and_preserves_metric_independence():
    assert module._segment_anchor(25, [0, 0, 100]) == {"segmentIndex": 1, "fraction": .25}
    assert module._segment_anchor(0, [0, 0, 100]) == {"segmentIndex": 1, "fraction": 0}
    assert module._segment_anchor(101, [0, 0, 100]) is None
    assert module._segment_anchor(float("nan"), [0, 0, 100]) is None


@pytest.mark.parametrize("defect", ["pocket", "bus", "variable", "wrong_turn", "wrong_node", "reverse", "other_junction"])
def test_unverified_or_wrong_paths_cannot_supply_lane_numbers(defect):
    route, data = fixture()
    before = data["features"][0]
    if defect == "pocket":
        before["properties"]["laneno"] = 91
    elif defect == "bus":
        before["properties"]["linktype"] = "4"
    elif defect == "variable":
        before["properties"]["linktype"] = "5"
    elif defect == "wrong_turn":
        route["guides"][0]["type"] = 2
    elif defect == "wrong_node":
        before["properties"]["tonodeid"] = "missing"
    elif defect == "reverse":
        for feature in data["features"]:
            feature["geometry"]["coordinates"][0].reverse()
    else:
        for feature in data["features"]:
            for point in feature["geometry"]["coordinates"][0]:
                point[0] += .001
    assert module.compare(route, data, 0)["matched_connected_paths"] == 0


def test_ambiguous_source_identity_and_unknown_crs_are_rejected():
    route, data = fixture()
    data["features"].append(deepcopy(data["features"][0]))
    with pytest.raises(ValueError, match="DUPLICATE_SOURCE_LINK"):
        module.compare(route, data, 0)
    del data["crs"]
    with pytest.raises(ValueError, match="UNVERIFIED_SOURCE_CRS"):
        module.compare(route, data, 0)


def test_zero_length_or_invalid_coordinate_does_not_become_a_match():
    route, data = fixture()
    data["features"][0]["geometry"]["coordinates"][0][0][0] = float("nan")
    with pytest.raises(ValueError, match="INVALID_LINE"):
        module.compare(route, data, 0)


def test_truncated_query_is_distinct_from_complete_geographical_coverage():
    route, data = fixture()
    data.update(numberMatched=10, numberReturned=3)
    assert module.compare(route, data, 0)["source_query_complete"] is False
    data.update(numberMatched=3)
    result = module.compare(route, data, 0)
    assert result["source_query_complete"] is True
    assert result["lane_tts_ready"] is False


def test_replay_export_keeps_identity_and_never_promotes_candidate_to_evidence():
    route, data = fixture()
    route["raw_route"]["summary"] = {"distance": 200, "duration": 40}
    original = deepcopy(route)
    result = module.replay_input(route, module.compare(route, data, 0))
    bundle = result["bundle"]
    assert bundle["route_id"] == module.content_digest(route)
    assert bundle["route_version"] == 1
    assert bundle["guides"] == route["guides"]
    assert "lanePreparations" not in bundle and "laneNumbers" not in bundle
    assert result["qualification"]["lane_tts_ready"] is False
    assert route == original
