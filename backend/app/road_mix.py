"""Project candidate paths onto standard road links and count their distance by class."""
from math import floor
from threading import BoundedSemaphore

from .its_incidents import prepare_paths
from .its_network_index import configured_index
from .its_overlay import network_projection
from .its_traffic import TrafficUnavailable


def distance_shares(overlaps, length, ranks):
    if length <= 0:
        return None
    classified = {"expressway_pct": 0., "national_pct": 0., "other_pct": 0.}
    for match in overlaps:
        rank = ranks.get(match.link_id)
        if rank == "101":
            field = "expressway_pct"
        elif rank == "103":
            field = "national_pct"
        elif rank in {"102", "104", "105", "106", "107", "108"}:
            field = "other_pct"
        else:
            continue
        classified[field] += match.end_m - match.start_m
    covered = sum(classified.values())
    if not covered:
        return None
    classified["unknown_pct"] = max(0., length - covered)
    # Apportion tenths of a percent so displayed shares always add to 100%.
    units = {field: 1000 * meters / max(length, covered) for field, meters in classified.items()}
    whole = {field: floor(amount) for field, amount in units.items()}
    remainders = sorted(units, key=lambda field: units[field] - whole[field], reverse=True)
    for field in remainders[:1000 - sum(whole.values())]:
        whole[field] += 1
    return {field: amount / 10 for field, amount in whole.items()}


def configured_road_mix(directory):
    ready = configured_index(directory)
    busy = BoundedSemaphore(2)

    def lookup(routes):
        eligible = [route for route in routes if 2 <= len(route["geometry"]) <= 20000]
        if not eligible:
            return {}
        if not busy.acquire(blocking=False):
            raise TrafficUnavailable("Road classification busy")
        try:
            project = network_projection(directory)
            paths = [
                tuple(project.transform(point["longitude"], point["latitude"], errcheck=True)
                      for point in route["geometry"])
                for route in eligible
            ]
            ranks = {}
            matched = prepare_paths(ready(), paths, ranks_out=ranks)
            return {route["id"]: distance_shares(overlaps, length, ranks)
                    for route, (overlaps, _, length) in zip(eligible, matched, strict=True)}
        finally:
            busy.release()

    return lookup
