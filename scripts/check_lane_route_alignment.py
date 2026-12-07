"""Offline NGII A2_LINK / selected Kakao route comparison, not a TTS supplier.

Read private captures; print counts and distances only. Spatial agreement does
not verify current restrictions, the lane's physical beginning or earlier exits.
Never convert pocket identifiers (91+) into spoken physical lane numbers.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import sys

from pyproj import Transformer

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from app.guidance import snapshot_from_raw, content_digest

PROJECT = Transformer.from_crs(4326, 5179, always_xy=True)


def _line(coordinates):
    if not isinstance(coordinates, list) or len(coordinates) < 2:
        raise ValueError("INVALID_LINE")
    result = []
    for point in coordinates:
        if (not isinstance(point, list) or len(point) not in (2, 3)
                or any(type(v) not in (int, float) or not math.isfinite(v) for v in point)
                or not 124 <= point[0] <= 132 or not 32 <= point[1] <= 40):
            raise ValueError("INVALID_LINE")
        result.append(PROJECT.transform(*point[:2]))
    if len(set(result)) < 2:
        raise ValueError("INVALID_LINE")
    return result


def _length(line):
    return sum(math.dist(a, b) for a, b in zip(line, line[1:]))


def _heading(a, b):
    return math.degrees(math.atan2(b[0] - a[0], b[1] - a[1]))


def _turn(first, last):
    angle = (_heading(*last[-2:]) - _heading(*first[:2]) + 180) % 360 - 180
    if abs(angle) >= 150:
        return 3
    if -150 < angle <= -45:
        return 1
    if 45 <= angle < 150:
        return 2
    return 0


def _project(point, line):
    """Nearest segment distance, progress and heading in metric CRS."""
    best = (math.inf, 0.0, 0.0)
    offset = 0.0
    for a, b in zip(line, line[1:]):
        length = math.dist(a, b)
        if length == 0:
            continue
        fraction = max(0.0, min(1.0, sum((p - q) * (r - q)
            for p, q, r in zip(point, a, b)) / length ** 2))
        nearest = tuple(x + fraction * (y - x) for x, y in zip(a, b))
        candidate = (math.dist(point, nearest), offset + fraction * length, _heading(a, b))
        if candidate[0] < best[0]:
            best = candidate
        offset += length
    return best


def _segment_anchor(progress, offsets):
    """Express a source projection as a position on the unchanged geometry.

    The receiving client resolves this fraction with its own metric. Do not pass
    EPSG:5179 metres as browser/native tangent-plane metres.
    """
    if not math.isfinite(progress) or progress < 0 or progress > offsets[-1]:
        return None
    for i, (start, end) in enumerate(zip(offsets, offsets[1:])):
        if end > start and start <= progress <= end:
            return {"segmentIndex": i, "fraction": (progress-start)/(end-start)}
    return None


def compare(snapshot, collection, guide_index, context=None):
    """Qualify connected incoming/intersection/outgoing paths as research matches.

    Ten metres is a screening tolerance for road-centre/lane-centre differences,
    not lane localization accuracy. This result cannot activate lane-change TTS.
    """
    before_digest = content_digest(snapshot)
    if (collection.get("type") != "FeatureCollection"
            or collection.get("crs", {}).get("properties", {}).get("name")
            not in {"urn:ogc:def:crs:EPSG::4326", "EPSG:4326"}):
        raise ValueError("UNVERIFIED_SOURCE_CRS")
    features = collection.get("features")
    if not isinstance(features, list) or len(features) > 10000:
        raise ValueError("INVALID_SOURCE_SIZE")
    route = []
    for section in snapshot["raw_route"]["sections"]:
        for road in section["roads"]:
            values = road["vertexes"]
            route.extend([values[i:i+2] for i in range(0, len(values), 2)])
    route = _line(route)
    guide = snapshot["guides"][guide_index]
    if guide["type"] not in (1, 2, 3):
        raise ValueError("UNSUPPORTED_MANEUVER")
    anchor = guide["geometry_index"]
    if not 0 < anchor < len(route) - 1:
        raise ValueError("INVALID_GUIDE_ANCHOR")
    route_lengths = [0.0]
    for a, b in zip(route, route[1:]):
        route_lengths.append(route_lengths[-1] + math.dist(a, b))
    route_progress = route_lengths[anchor]
    links, incoming, outgoing = {}, defaultdict(list), defaultdict(list)
    rejected, pockets, restricted = 0, 0, 0
    for feature in features:
        prop = feature.get("properties", {})
        geometry = feature.get("geometry") or {}
        if (not all(isinstance(prop.get(k), str) and prop[k] for k in ("id", "fromnodeid", "tonodeid"))
                or geometry.get("type") != "MultiLineString"
                or len(geometry.get("coordinates", [])) != 1):
            rejected += 1
            continue
        # A duplicated source ID makes the supplied network ambiguous.
        if prop["id"] in links:
            raise ValueError("DUPLICATE_SOURCE_LINK")
        line = _line(geometry["coordinates"][0])
        link = {"properties": prop, "line": line}
        links[prop["id"]] = link
        incoming[prop["tonodeid"]].append(link)
        outgoing[prop["fromnodeid"]].append(link)
        pockets += type(prop.get("laneno")) is int and prop["laneno"] >= 91
        restricted += prop.get("linktype") in {"4", "5"}
    candidates = []
    for mid in links.values():
        p = mid["properties"]
        if p.get("linktype") != "1":
            continue
        for first in incoming[p["fromnodeid"]]:
            for last in outgoing[p["tonodeid"]]:
                fp, lp = first["properties"], last["properties"]
                number = fp.get("laneno")
                if (fp.get("linktype") != "6" or lp.get("linktype") != "6"
                        or type(number) is not int or not 1 <= number <= 12
                        or _turn(first["line"], last["line"]) != guide["type"]):
                    continue
                chain = first["line"] + mid["line"] + last["line"]
                samples = [_project(point, route) for point in chain]
                # Reject a different junction/path, reverse progression, or
                # source nodes whose geometries do not actually connect.
                if (max(v[0] for v in samples) > 10
                        or any(b[1] + 2 < a[1] for a, b in zip(samples, samples[1:]))
                        or math.dist(first["line"][-1], mid["line"][0]) > 1
                        or math.dist(mid["line"][-1], last["line"][0]) > 1
                        # A Kakao guide can lie inside an intersection path,
                        # not necessarily at the NGII path's beginning.
                        or _project(route[anchor], mid["line"])[0] > 10
                        or _project(mid["line"][0], route)[1] > route_progress + 10
                        or _project(mid["line"][-1], route)[1] < route_progress - 10):
                    continue
                source_heading = _heading(*first["line"][-2:])
                route_heading = _project(first["line"][-2], route)[2]
                if abs((source_heading - route_heading + 180) % 360 - 180) > 30:
                    continue
                candidate = {
                    "lane_number": number,
                    "max_centreline_distance_m": round(max(v[0] for v in samples), 2),
                    "approach_link_length_m": round(_length(first["line"]), 2),
                }
                # Locate the interior of the matched source link on the exact
                # selected geometry. This is mapped lane presence, not lane
                # birth or an interval approved for changing lanes.
                margin = max(v[0] for v in samples)
                start_progress = _project(first["line"][0], route)[1] + margin
                end_progress = _project(first["line"][-1], route)[1] - margin
                indices = [i for i, value in enumerate(route_lengths)
                           if start_progress <= value <= end_progress and i < anchor]
                vertex_span = ({"start_geometry_index": indices[0], "end_geometry_index": indices[-1]}
                               if len(indices) >= 2 and route_lengths[indices[-1]] - route_lengths[indices[0]] > 0.01
                               else None)
                candidate["mapped_approach_interval"] = ({
                    "distance_basis": "SELECTED_GEOMETRY_METRES",
                    "start_progress_m": round(start_progress, 2), "end_progress_m": round(end_progress, 2),
                    "length_on_selected_route_m": round(end_progress - start_progress, 2),
                    "start_anchor": _segment_anchor(start_progress, route_lengths),
                    "end_anchor": _segment_anchor(end_progress, route_lengths),
                    "vertex_span": vertex_span,
                    "requires_segment_progress": vertex_span is None,
                    "is_physical_lane_start": False, "is_lane_change_permission": False,
                } if end_progress - start_progress > 0.01 else None)
                if context is not None:
                    candidate["map_context"] = context.inspect(fp["id"], guide["type"])
                candidates.append(candidate)
    assert before_digest == content_digest(snapshot), "Selected route was changed"
    return {
        "selected_route_unchanged": True,
        "guide_type": guide["type"], "source_features": len(features),
        "rejected_source_features": rejected,
        "source_query_complete": (collection.get("numberMatched") == len(features)
                                  and collection.get("numberReturned") == len(features)),
        "other_link_types_not_used": sum(link["properties"].get("linktype") not in {"1", "4", "5", "6"}
                                         for link in links.values()),
        "pocket_identifiers_not_spoken": pockets,
        "bus_or_variable_links_not_recommended": restricted,
        "matched_connected_paths": len(candidates),
        "research_candidates": candidates,
        "lane_tts_ready": False,
        "unverified": ["full_approach_and_intervening_exit_coverage",
                       "physical_lane_start_and_marking", "current_vehicle_time_restrictions",
                       "source_road_revision", "all_usable_lanes_enumerated"],
    }


def replay_input(snapshot, qualification):
    """Reuse the exact selected geometry/anchors for a private simulated replay.

    No lane-change evidence is produced from spatial research candidates.
    IDs identify an isolated local trial; no operating member session is used.
    """
    geometry = []
    for section in snapshot["raw_route"]["sections"]:
        for road in section["roads"]:
            values = road["vertexes"]
            geometry.extend({"longitude": values[i], "latitude": values[i+1]}
                            for i in range(0, len(values), 2))
    summary = snapshot["raw_route"]["summary"]
    return {"qualification": qualification, "bundle": {
        "navigation_attempt_id": "public-lane-trial-attempt",
        "search_id": "public-lane-trial-search", "route_id": content_digest(snapshot),
        "route_version": 1, "stored_route_version": 1,
        "location_source": "LIVE", "route_source": "REAL",
        "geometry": geometry, "guides": snapshot["guides"],
        "distance_m": summary["distance"], "duration_sec": summary["duration"],
        "received_at": datetime.now(timezone.utc).isoformat(),
        "request_snapshot": {"origin": geometry[0], "destination": geometry[-1], "preferences": {}},
    }}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--response", type=Path, required=True)
    parser.add_argument("--lanes", type=Path, required=True)
    parser.add_argument("--route-index", type=int, default=0)
    parser.add_argument("--guide-index", type=int, required=True)
    parser.add_argument("--nodes", type=Path)
    parser.add_argument("--boundaries", type=Path)
    parser.add_argument("--marks", type=Path)
    parser.add_argument("--signs", type=Path)
    parser.add_argument("--replay-output", type=Path,
                        help="Create a new private replay input; refuses overwriting or paths outside private/")
    args = parser.parse_args()
    try:
        if args.route_index < 0 or args.guide_index < 0:
            raise ValueError("INVALID_INDEX")
        raw = json.loads(args.response.read_bytes())["routes"][args.route_index]
        snapshot = snapshot_from_raw(raw)
        lanes = json.loads(args.lanes.read_bytes())
        context = None
        if any((args.nodes, args.boundaries, args.marks, args.signs)):
            if not all((args.nodes, args.boundaries, args.marks)):
                raise ValueError("INCOMPLETE_CONTEXT_INPUT")
            from app.ngii_lane_context import NgiiLaneContext
            context = NgiiLaneContext(lanes, json.loads(args.nodes.read_bytes()),
                                      json.loads(args.boundaries.read_bytes()), json.loads(args.marks.read_bytes()),
                                      json.loads(args.signs.read_bytes()) if args.signs else None)
        result = compare(snapshot, lanes, args.guide_index, context)
        if args.replay_output:
            private_root = Path(__file__).resolve().parents[1] / "private"
            output = args.replay_output.resolve()
            if not output.is_relative_to(private_root.resolve()):
                raise ValueError("OUTPUT_MUST_BE_PRIVATE")
            # Fail instead of replacing an existing capture or review result.
            with output.open("x", encoding="utf-8") as stream:
                json.dump(replay_input(snapshot, result), stream, ensure_ascii=True)
    except (ValueError, OSError, KeyError, IndexError, TypeError):
        parser.exit(2, "Lane comparison failed: missing or invalid source/selection.\n")
    print(json.dumps(result, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
