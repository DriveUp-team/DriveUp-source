from copy import deepcopy

import pytest

from app.ngii_lane_context import NgiiLaneContext


def collection(features):
    return {"type": "FeatureCollection", "crs": {"properties": {"name": "EPSG:4326"}},
            "numberMatched": len(features), "numberReturned": len(features), "features": features}


def feature(identifier, props, geometry):
    return {"type": "Feature", "properties": {"id": identifier, **props}, "geometry": geometry}


def fixture():
    points = [[127, 37], [127, 37.001]]
    lanes = collection([feature("lane", {"fromnodeid": "from", "tonodeid": "to"},
                                {"type": "MultiLineString", "coordinates": [points]})])
    nodes = collection([feature(name, {"nodetype": "1"}, {"type": "Point", "coordinates": point})
                        for name, point in zip(["from", "to"], points)])
    boundaries = collection([feature("edge", {"r_linkid": "lane", "type": "212", "kind": "503"}, {})])
    ring = [[126.99999, 37.00049], [127.00001, 37.00049], [127.00001, 37.00051],
            [126.99999, 37.00051], [126.99999, 37.00049]]
    marks = collection([feature("arrow", {"linkid": "lane", "type": "1", "kind": "5381"},
                                {"type": "MultiPolygon", "coordinates": [[ring]]})])
    return lanes, nodes, boundaries, marks


def test_linked_arrow_and_endpoints_corroborate_turn_without_granting_lane_change():
    inputs = fixture(); original = deepcopy(inputs)
    result = NgiiLaneContext(*inputs).inspect("lane", 1)
    assert result["mapped_arrow_supports_requested_turn"] is True
    assert all(n["coincident"] for n in result["mapped_endpoint_nodes"])
    assert result["linked_boundaries"][0]["style"] == "WHITE_SINGLE_DASHED"
    assert result["physical_lane_start_verified"] is False
    assert result["lane_change_permission_verified"] is False
    assert inputs == original


@pytest.mark.parametrize("kind,maneuver,support", [
    ("5372", 1, True), ("5373", 2, True), ("5391", 3, True),
    ("5381", 2, False), ("212", 1, False), ("unknown", 1, False),
])
def test_codes_are_layer_specific_and_not_guessed(kind, maneuver, support):
    inputs = fixture()
    inputs[3]["features"][0]["properties"]["kind"] = kind
    assert NgiiLaneContext(*inputs).inspect("lane", maneuver)["mapped_arrow_supports_requested_turn"] is support


def test_prohibition_blocks_supporting_arrow():
    inputs = fixture()
    prohibition = deepcopy(inputs[3]["features"][0])
    prohibition["properties"].update(id="restriction", type="4", kind="511")
    inputs[3]["features"].append(prohibition)
    result = NgiiLaneContext(*inputs).inspect("lane", 1)
    assert result["prohibiting_mark_codes"] == ["511"]
    assert result["mapped_arrow_supports_requested_turn"] is False


def test_wrong_link_or_distant_polygon_cannot_corroborate_lane():
    inputs = fixture()
    inputs[3]["features"][0]["properties"]["linkid"] = "other"
    assert not NgiiLaneContext(*inputs).inspect("lane", 1)["mapped_arrow_supports_requested_turn"]
    inputs[3]["features"][0]["properties"]["linkid"] = "lane"
    for point in inputs[3]["features"][0]["geometry"]["coordinates"][0][0]:
        point[0] += .01
    result = NgiiLaneContext(*inputs).inspect("lane", 1)
    assert result["unusable_or_distant_mark_count"] == 1
    assert not result["mapped_arrow_supports_requested_turn"]


def test_node_id_alone_does_not_prove_endpoint_and_partial_query_is_visible():
    inputs = fixture()
    inputs[1]["features"][0]["geometry"]["coordinates"] = [127.01, 37]
    inputs[2]["numberMatched"] += 1
    result = NgiiLaneContext(*inputs).inspect("lane", 1)
    assert result["mapped_endpoint_nodes"][0]["coincident"] is False
    assert result["source_queries_complete"] is False


def test_duplicate_ids_and_unknown_crs_reject_context():
    inputs = fixture()
    inputs[1]["features"].append(deepcopy(inputs[1]["features"][0]))
    with pytest.raises(ValueError, match="AMBIGUOUS_CONTEXT_ID"):
        NgiiLaneContext(*inputs)
    inputs = fixture(); inputs[2]["crs"]["properties"]["name"] = "unknown"
    with pytest.raises(ValueError, match="UNVERIFIED_CONTEXT_CRS"):
        NgiiLaneContext(*inputs)


def test_missing_regulatory_subtype_stays_unresolved_despite_supporting_arrow():
    inputs = fixture()
    signs = collection([feature("sign", {"linkid": "lane", "type": "2", "subtype": None}, {})])
    result = NgiiLaneContext(*inputs, signs).inspect("lane", 1)
    assert result["mapped_arrow_supports_requested_turn"] is True
    assert result["regulatory_signs_without_subtype"] == 1
    assert "REGULATORY_SIGN_CONTENT_MISSING" in result["preparation_block_reasons"]
    assert result["lane_change_permission_verified"] is False


def test_sign_code_cannot_be_read_as_boundary_style_or_road_marking():
    inputs = fixture()
    signs = collection([feature("sign", {"linkid": "lane", "type": "2", "subtype": "214"}, {})])
    result = NgiiLaneContext(*inputs, signs).inspect("lane", 1)
    assert result["prohibiting_sign_subtypes"] == ["214"]
    assert "MAPPED_TURN_PROHIBITION" in result["preparation_block_reasons"]
    assert result["prohibiting_mark_codes"] == []
    assert result["lane_change_permission_verified"] is False
