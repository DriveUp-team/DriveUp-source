"""Join saved NGII lane/node/marking data without claiming live lane permission.

Internal evidence only: no API/DB changes, network calls, TTS, or coordinate logs.
Code meanings verified against NGII's public hdmapCodeMap.js (2026-11-26).
Codes are scoped to their own layer; e.g. a B2 style is not a B3 prohibition.
"""
from collections import Counter
import math

from pyproj import Transformer

_PROJECT = Transformer.from_crs(4326, 5179, always_xy=True)
_CRS = {"EPSG:4326", "urn:ogc:def:crs:EPSG::4326"}
_ARROWS = {"5372": {1}, "5373": {2}, "5374": {1, 2},
           "5381": {0, 1}, "5382": {0, 2}, "5383": {0, 3},
           "5391": {3}, "5392": {1, 3}}
_PROHIBITIONS = {"510": {2}, "511": {1}, "513": {1, 2}, "514": {3}}
# B1 subtype codes differ from both B2 line styles and B3 road markings.
_SIGN_PROHIBITIONS = {"213": {2}, "214": {1}, "216": {3}}
_STYLES = {"111": "YELLOW_SINGLE_SOLID", "211": "WHITE_SINGLE_SOLID",
           "212": "WHITE_SINGLE_DASHED"}
_KINDS = {"501": "CENTRE_LINE", "503": "LANE_LINE"}


def _index(collection):
    if (not isinstance(collection, dict) or collection.get("type") != "FeatureCollection"
            or collection.get("crs", {}).get("properties", {}).get("name") not in _CRS):
        raise ValueError("UNVERIFIED_CONTEXT_CRS")
    features = collection.get("features")
    if not isinstance(features, list) or len(features) > 10000:
        raise ValueError("INVALID_CONTEXT_SIZE")
    indexed = {}
    for feature in features:
        props = feature.get("properties", {})
        identifier = props.get("id")
        if not isinstance(identifier, str) or not identifier or identifier in indexed:
            raise ValueError("AMBIGUOUS_CONTEXT_ID")
        indexed[identifier] = feature
    complete = (type(collection.get("numberMatched")) is int
                and type(collection.get("numberReturned")) is int
                and collection["numberMatched"] == collection["numberReturned"] == len(features))
    return indexed, complete


def _point(value):
    if (not isinstance(value, list) or len(value) not in (2, 3)
            or any(type(v) not in (int, float) or not math.isfinite(v) for v in value)
            or not 124 <= value[0] <= 132 or not 32 <= value[1] <= 40):
        raise ValueError("INVALID_CONTEXT_POSITION")
    return _PROJECT.transform(*value[:2])


def _mark_near_line(feature, line):
    geometry = feature.get("geometry") or {}
    if geometry.get("type") == "MultiPolygon":
        polygons = geometry.get("coordinates")
    elif geometry.get("type") == "Polygon":
        polygons = [geometry.get("coordinates")]
    else:
        return False
    try:
        points = []
        for polygon in polygons:
            ring = polygon[0]
            if len(ring) < 4 or ring[0] != ring[-1]:
                return False
            points.extend(_point(p) for p in ring[:-1])
        if not points:
            return False
        centre = tuple(sum(p[i] for p in points) / len(points) for i in (0, 1))
        projected = [_point(p) for p in line]
        distances = []
        for a, b in zip(projected, projected[1:]):
            length2 = sum((v-u)**2 for u, v in zip(a, b))
            if not length2:
                continue
            t = max(0, min(1, sum((p-u)*(v-u) for p, u, v in zip(centre, a, b)) / length2))
            distances.append(math.dist(centre, tuple(u+t*(v-u) for u, v in zip(a, b))))
        # Screening only; never a lane positioning or legal crossing tolerance.
        return bool(distances) and min(distances) <= 5
    except (ValueError, TypeError, IndexError):
        return False


class NgiiLaneContext:
    def __init__(self, lanes, nodes, boundaries, marks, signs=None):
        self.lanes, a = _index(lanes)
        self.nodes, b = _index(nodes)
        self.boundaries, c = _index(boundaries)
        self.marks, d = _index(marks)
        self.queries_complete = a and b and c and d
        self.signs, self.signs_complete = _index(signs) if signs is not None else ({}, False)

    def inspect(self, lane_id, maneuver):
        """Return source observations for the already spatially matched approach.

        A matching arrow corroborates the map's maneuver, not current access or
        permission to cross a boundary. No physical lane start is inferred.
        """
        lane = self.lanes[lane_id]
        props = lane["properties"]
        if type(maneuver) is not int or maneuver not in (1, 2, 3):
            raise ValueError("UNSUPPORTED_CONTEXT_MANEUVER")
        geometry = lane.get("geometry") or {}
        if geometry.get("type") != "MultiLineString" or len(geometry.get("coordinates", [])) != 1:
            raise ValueError("INVALID_CONTEXT_LANE")
        line = geometry["coordinates"][0]
        if len(line) < 2:
            raise ValueError("INVALID_CONTEXT_LANE")
        start, end = _point(line[0]), _point(line[-1])
        endpoints = []
        for key, position in [("fromnodeid", start), ("tonodeid", end)]:
            node = self.nodes.get(props.get(key))
            if not node or (node.get("geometry") or {}).get("type") != "Point":
                endpoints.append({"found": False, "coincident": False, "node_type": None})
                continue
            endpoints.append({"found": True,
                              "coincident": math.dist(position, _point(node["geometry"]["coordinates"])) <= 1,
                              "node_type": node["properties"].get("nodetype")})
        linked_features = [m for m in self.marks.values()
                           if m["properties"].get("linkid") == lane_id]
        linked_marks = [m["properties"] for m in linked_features if _mark_near_line(m, line)]
        unusable_marks = len(linked_features) - len(linked_marks)
        supporting = [m["kind"] for m in linked_marks if m.get("type") == "1"
                      and maneuver in _ARROWS.get(m.get("kind"), set())]
        prohibiting = [m["kind"] for m in linked_marks
                       if maneuver in _PROHIBITIONS.get(m.get("kind"), set())]
        unknown_arrows = sum(m.get("type") == "1" and m.get("kind") not in _ARROWS
                             for m in linked_marks)
        boundaries = []
        for feature in self.boundaries.values():
            p = feature["properties"]
            if lane_id not in (p.get("r_linkid"), p.get("l_linkid")):
                continue
            boundaries.append({"style_code": p.get("type"), "style": _STYLES.get(p.get("type")),
                               "kind_code": p.get("kind"), "kind": _KINDS.get(p.get("kind"))})
        # A source endpoint on a junction is not the beginning of a new lane.
        predecessors = [f["properties"] for f in self.lanes.values()
                        if f["properties"].get("tonodeid") == props.get("fromnodeid")]
        signs = [f["properties"] for f in self.signs.values()
                 if f["properties"].get("linkid") == lane_id]
        regulatory = [s for s in signs if s.get("type") == "2"]
        sign_prohibitions = [s.get("subtype") for s in regulatory
                             if maneuver in _SIGN_PROHIBITIONS.get(s.get("subtype"), set())]
        missing_subtypes = sum(not isinstance(s.get("subtype"), str)
                               or not s["subtype"].strip() for s in regulatory)
        blockers = []
        if not self.queries_complete:
            blockers.append("INCOMPLETE_MAP_QUERIES")
        if not self.signs_complete:
            blockers.append("SIGN_QUERY_UNVERIFIED")
        if any(not n["coincident"] for n in endpoints):
            blockers.append("ENDPOINT_NODE_UNVERIFIED")
        if not supporting:
            blockers.append("NO_SUPPORTING_TURN_ARROW")
        if prohibiting or sign_prohibitions:
            blockers.append("MAPPED_TURN_PROHIBITION")
        if unknown_arrows or unusable_marks:
            blockers.append("ARROW_EVIDENCE_UNVERIFIED")
        if missing_subtypes:
            blockers.append("REGULATORY_SIGN_CONTENT_MISSING")
        # Even a complete query with a supporting arrow cannot resolve these
        # from the link endpoint or a single boundary-style code alone.
        blockers.extend(["PREPARATION_INTERVAL_UNVERIFIED", "CURRENT_ACCESS_CONDITIONS_UNVERIFIED"])
        return {
            "source_queries_complete": self.queries_complete,
            "mapped_endpoint_nodes": endpoints,
            "linked_mark_count": len(linked_features),
            "unusable_or_distant_mark_count": unusable_marks,
            "supporting_arrow_codes": sorted(set(supporting)),
            "prohibiting_mark_codes": sorted(set(prohibiting)),
            "unknown_arrow_count": unknown_arrows,
            "mapped_arrow_supports_requested_turn": bool(supporting) and not prohibiting and unknown_arrows == 0 and unusable_marks == 0,
            "linked_boundaries": boundaries,
            "upstream_connected_links": len(predecessors),
            "upstream_link_types": dict(Counter(p.get("linktype", "UNKNOWN") for p in predecessors)),
            "signs_query_complete": self.signs_complete,
            "linked_sign_count": len(signs),
            "linked_regulatory_sign_count": len(regulatory),
            "regulatory_signs_without_subtype": missing_subtypes,
            "prohibiting_sign_subtypes": sorted(set(sign_prohibitions)),
            "preparation_block_reasons": blockers,
            "physical_lane_start_verified": False,
            "lane_change_permission_verified": False,
        }
