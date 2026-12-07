"""Intersect a route with official historical accident-hotspot areas."""
from collections import defaultdict
from dataclasses import dataclass
from functools import lru_cache
from itertools import pairwise
import json
from math import dist, floor
from pathlib import Path

from pyproj import Transformer
from pyproj.enums import TransformDirection


SOURCE = "https://www.data.go.kr/data/15029185/standard.do"
PROJECT = Transformer.from_crs(4326, 5179, always_xy=True)
CELL_M = 1000


@dataclass(frozen=True)
class Area:
    kind: str
    code: str
    name: str
    accidents: int
    ring: tuple
    bounds: tuple


def _cells(bounds):
    x1, y1, x2, y2 = (floor(value / CELL_M) for value in bounds)
    return ((x, y) for x in range(x1, x2 + 1) for y in range(y1, y2 + 1))


@lru_cache(maxsize=1)
def _snapshot():
    data = json.loads(Path(__file__).with_name("accident_hotspots.json").read_bytes())
    if data["epsg"] != 5179 or data["source"] != SOURCE:
        raise ValueError("Unexpected accident area dataset")
    index = defaultdict(list)
    for kind, code, name, accidents, points in data["sites"]:
        ring = tuple(map(tuple, points))
        xs, ys = zip(*ring)
        bounds = (min(xs), min(ys), max(xs), max(ys))
        area = Area(kind, code, name, accidents, ring, bounds)
        for cell in _cells(bounds):
            index[cell].append(area)
    return data["year"], index


def _cross(a, b):
    return a[0] * b[1] - a[1] * b[0]


def _inside(point, ring):
    x, y = point
    # A midpoint on the boundary does not count as driving through the area.
    inside = False
    for (ax, ay), (bx, by) in pairwise(ring):
        delta = _cross((bx - ax, by - ay), (x - ax, y - ay))
        if (abs(delta) < 1e-6 and min(ax, bx) <= x <= max(ax, bx)
                and min(ay, by) <= y <= max(ay, by)):
            return False
        if (ay > y) != (by > y) and x < ax + (bx - ax) * (y - ay) / (by - ay):
            inside = not inside
    return inside


def entry_fraction(start, end, ring):
    direction = (end[0] - start[0], end[1] - start[1])
    cuts = {0., 1.}
    for a, b in pairwise(ring):
        edge = (b[0] - a[0], b[1] - a[1])
        divider = _cross(direction, edge)
        if abs(divider) < 1e-9:
            continue
        relative = (a[0] - start[0], a[1] - start[1])
        along = _cross(relative, edge) / divider
        across = _cross(relative, direction) / divider
        if 0 < along < 1 and 0 <= across <= 1:
            cuts.add(along)
    for low, high in pairwise(sorted(cuts)):
        fraction = (low + high) / 2
        point = (start[0] + direction[0] * fraction, start[1] + direction[1] * fraction)
        if _inside(point, ring):
            return low
    return None


def accident_hotspots(routes):
    year, grid = _snapshot()
    result = {}
    for route in routes:
        geometry = route["geometry"]
        if not 2 <= len(geometry) <= 20000:
            continue
        points = [PROJECT.transform(point["longitude"], point["latitude"], errcheck=True) for point in geometry]
        offset = 0.
        found = {}
        for start, end in pairwise(points):
            length = dist(start, end)
            if not 0 < length:
                continue
            x1, x2 = sorted((start[0], end[0]))
            y1, y2 = sorted((start[1], end[1]))
            for area in {area for cell in _cells((x1, y1, x2, y2)) for area in grid.get(cell, ())}:
                key = area.kind, area.code
                ax1, ay1, ax2, ay2 = area.bounds
                if key in found or x2 < ax1 or x1 > ax2 or y2 < ay1 or y1 > ay2:
                    continue
                entry = entry_fraction(start, end, area.ring)
                if entry is not None:
                    x = start[0] + (end[0] - start[0]) * entry
                    y = start[1] + (end[1] - start[1]) * entry
                    lon, lat = PROJECT.transform(x, y, direction=TransformDirection.INVERSE)
                    found[key] = offset + length * entry, area, lon, lat
            offset += length
        if offset:
            items = [
                {"id": f"{area.kind}:{area.code}", "name": area.name, "kind": area.kind,
                 "accident_count": area.accidents, "distance_m": round(position / offset * route["distance_m"]),
                 "latitude": round(lat, 7), "longitude": round(lon, 7)}
                for position, area, lon, lat in sorted(found.values(), key=lambda hit: (hit[0], hit[1].kind, hit[1].code))
            ]
            result[route["id"]] = {"year": year, "items": items}
    return result
