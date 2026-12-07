"""Publish static speed limits only for unambiguously matched directed links."""
from functools import lru_cache
from threading import BoundedSemaphore

from .its_incidents import prepare_paths
from .its_network_index import configured_index
from .its_overlay import network_projection
from .its_traffic import TrafficUnavailable


class SpeedLimitLookup:
    def __init__(self, checked):
        self.checked = checked

    def __call__(self, raw):
        # Guidance has always omitted uncertain limits without interrupting navigation.
        try:
            return self.checked(raw)
        except TrafficUnavailable:
            return []


def configured_speed_limits(directory):
    from pyproj.exceptions import ProjError
    from shapefile import ShapefileException

    ready = configured_index(directory)
    busy = BoundedSemaphore(2)

    @lru_cache(maxsize=8)
    def spans(line, database):
        project = network_projection(directory)
        projected = tuple(project.transform(*point, errcheck=True) for point in line)
        limits = {}
        ((overlaps, _, length),) = prepare_paths(database, [projected], limits_out=limits)
        result = []
        for overlap in overlaps:
            limit = limits.get(overlap.link_id, 0)
            if not 10 <= limit <= 130 or int(limit) != limit:
                continue
            start = round(overlap.start_m / length, 8)
            end = round(overlap.end_m / length, 8)
            if end <= start:
                continue
            if result and result[-1]["end"] == start and result[-1]["kmh"] == int(limit):
                result[-1]["end"] = end
            else:
                result.append({"start": start, "end": end, "kmh": int(limit)})
        return result if len(result) <= 2000 else []

    def lookup(raw):
        line = tuple((lon, lat) for section in raw["sections"] for road in section["roads"]
                     for lon, lat in zip(road["vertexes"][::2], road["vertexes"][1::2], strict=True))
        if not 2 <= len(line) <= 20000:
            return []
        if not busy.acquire(blocking=False):
            raise TrafficUnavailable("Road speed lookup busy")
        try:
            return spans(line, ready())
        except OSError as exc:
            raise TrafficUnavailable("Road speed index temporarily unavailable") from exc
        except (ValueError, ProjError, ShapefileException):
            return []
        finally:
            busy.release()

    return SpeedLimitLookup(lookup)
