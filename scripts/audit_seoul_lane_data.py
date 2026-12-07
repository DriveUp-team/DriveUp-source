"""Read Seoul T-DATA MAP CSVs offline; emit counts, never coordinates or rows.

This is source qualification, not a route/lane-number adapter. LANE_ID is an
identifier, not a physical lane number. Offset units, physical lane numbering,
lane starts, restrictions, freshness and selected-route alignment remain gates.
No network calls or application/DB mutations are performed.
"""
from __future__ import annotations

import argparse
import csv
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re


FILES = {
    "crossroads": ("v2xCrossroadMapInformation.csv", {
        "ITST_ID", "MAP_CTPT_INT_LAT", "MAP_CTPT_INT_LOT", "REG_DT",
    }),
    "lanes": ("v2xLaneMapInformation.csv", {
        "ITST_ID", "LANE_ID", "PERM_DRC_CD", "LANE_TYPE_CD",
        "LANE_PERM_MUVR_CN", "REG_DT",
    }),
    "connections": ("v2xSignalConnectionMapInformation.csv", {
        "ITST_ID", "LANE_ID", "LANE_CNNC_ID", "SIGNL_PERM_MUVR_NM", "REG_DT",
    }),
    "nodes": ("v2xNodeMapInformation.csv", {
        "ITST_ID", "LANE_ID", "NODE_ORDR", "OFST_XAXS_CRDNT",
        "OFST_YAXS_CRDNT", "REG_DT",
    }),
}
MOVEMENTS = {
    "maneuverStraightAllowed": "straight",
    "maneuverLeftAllowed": "left",
    "maneuverRightAllowed": "right",
    "maneuverUTurnAllowed": "uturn",
}
TOKEN = re.compile("|".join(map(re.escape, MOVEMENTS)))


def movements(value: str) -> frozenset[str] | None:
    """Accept exact observed names, joined or comma/space separated.

    Unknown suffixes/typos invalidate the entire value, even when a known name
    is a substring. Blank is unknown, not permission to do anything.
    """
    if not value.strip():
        return None
    residue = TOKEN.sub("", value)
    if residue.strip(" ,\t\r\n"):
        return None
    return frozenset(MOVEMENTS[m.group()] for m in TOKEN.finditer(value)) or None


def integer(value: str) -> int:
    # Actual CSV exports numeric identifiers and offsets as e.g. 25.0.
    # Never round fractional values or pass identifiers through binary floats.
    if not re.fullmatch(r"-?[0-9]+(?:\.0+)?", value):
        raise ValueError("Invalid integral numeric value")
    return int(value.split(".")[0])


def _key(row):
    return row["ITST_ID"], str(integer(row["LANE_ID"]))


def audit(directory: Path) -> dict:
    manifest = {}
    tables = {}
    for kind, (name, required) in FILES.items():
        path = directory / name
        if path.stat().st_size > 64 * 1024 * 1024:
            raise ValueError(f"{name}: exceeds 64 MiB limit")
        with path.open(encoding="utf-8-sig", newline="") as stream:
            reader = csv.DictReader(stream)
            if not required <= set(reader.fieldnames or []):
                raise ValueError(f"{name}: required columns missing")
            rows = list(reader)
        # Do not include raw values in validation errors or printed reports.
        if any(None in row or any(row.get(k) is None for k in required) for row in rows):
            raise ValueError(f"{name}: malformed CSV row")
        if any(not row["ITST_ID"].isdigit() for row in rows):
            raise ValueError(f"{name}: invalid intersection identifier")
        if kind != "crossroads":
            for row in rows:
                if integer(row["LANE_ID"]) < 0:
                    raise ValueError(f"{name}: invalid lane identifier")
        dates = [row["REG_DT"] for row in rows if row["REG_DT"]]
        manifest[kind] = {
            "file": name, "rows": len(rows), "bytes": path.stat().st_size,
            "sha256": sha256(path.read_bytes()).hexdigest(),
            "registration_min": min(dates, default=None),
            "registration_max": max(dates, default=None),
        }
        tables[kind] = rows

    cross_counts = Counter(r["ITST_ID"] for r in tables["crossroads"])
    lane_counts = Counter(_key(r) for r in tables["lanes"])
    lane_rows = {_key(r): r for r in tables["lanes"] if lane_counts[_key(r)] == 1}
    parsed = {key: movements(row["LANE_PERM_MUVR_CN"]) for key, row in lane_rows.items()}
    node_orders = defaultdict(list)
    invalid_node_keys = set()
    invalid_node_rows = 0
    for row in tables["nodes"]:
        try:
            order = integer(row["NODE_ORDR"])
            integer(row["OFST_XAXS_CRDNT"])
            integer(row["OFST_YAXS_CRDNT"])
            if order < 0:
                raise ValueError
            node_orders[_key(row)].append(order)
        except ValueError:
            invalid_node_rows += 1
            invalid_node_keys.add(_key(row))
    good_nodes = {
        key for key, orders in node_orders.items()
        if key not in invalid_node_keys
        and len(orders) >= 2 and len(orders) == len(set(orders))
        and max(orders) - min(orders) + 1 == len(orders)
    }
    missing_from = missing_to = unknown_connections = conflicting_movements = 0
    structural_left_sources = set()
    for row in tables["connections"]:
        source = _key(row)
        target = row["ITST_ID"], str(integer(row["LANE_CNNC_ID"]))
        missing_from += source not in lane_rows
        missing_to += target not in lane_rows
        permission = movements(row["SIGNL_PERM_MUVR_NM"])
        if permission is None:
            unknown_connections += 1
            continue
        allowed = parsed.get(source)
        if allowed is not None and not permission <= allowed:
            conflicting_movements += 1
            continue
        if ("left" in permission and allowed is not None and "left" in allowed
                and source in good_nodes and target in good_nodes
                and target in lane_rows and cross_counts[source[0]] == 1):
            # A research candidate only. No assumed ingress code, lane number,
            # coordinate conversion, or unrestricted vehicle access.
            structural_left_sources.add(source)

    return {
        "source": "Seoul Metropolitan Government / T-DATA C-ITS MAP",
        "files": manifest,
        "quality": {
            "lane_intersections": len({r["ITST_ID"] for r in tables["lanes"]}),
            "duplicate_lane_keys": sum(v > 1 for v in lane_counts.values()),
            "duplicate_crossroad_keys": sum(v > 1 for v in cross_counts.values()),
            "lanes_without_crossroad": sum(cross_counts[k[0]] != 1 for k in lane_rows),
            "blank_lane_movements": sum(not r["LANE_PERM_MUVR_CN"].strip() for r in lane_rows.values()),
            "unrecognized_nonblank_lane_movements": sum(
                bool(r["LANE_PERM_MUVR_CN"].strip()) and parsed[k] is None
                for k, r in lane_rows.items()),
            "left_permission_lanes": sum(p is not None and "left" in p for p in parsed.values()),
            "bus_type_lanes": sum(r["LANE_TYPE_CD"] == "3" for r in lane_rows.values()),
            "unknown_lane_type_lanes": sum(not r["LANE_TYPE_CD"].strip() for r in lane_rows.values()),
            "invalid_node_rows": invalid_node_rows,
            "node_groups_with_contiguous_unique_order": len(good_nodes),
            "connections_missing_source_lane": missing_from,
            "connections_missing_target_lane": missing_to,
            "unrecognized_connection_movements": unknown_connections,
            "connections_conflicting_with_lane_permission": conflicting_movements,
            "structural_left_source_candidates": len(structural_left_sources),
        },
        "lane_tts_ready": False,
        "unverified_gates": [
            "physical_lane_numbering", "offset_units_origin_and_axis",
            "node_order_travel_direction", "lane_start_and_intervening_exits",
            "vehicle_and_time_restrictions", "road_revision_freshness",
            "selected_route_and_version_alignment",
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, required=True)
    args = parser.parse_args()
    try:
        result = audit(args.directory)
    except (OSError, ValueError, csv.Error):
        parser.exit(2, "MAP audit failed: missing, oversized or malformed source files.\n")
    print(json.dumps(result, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
