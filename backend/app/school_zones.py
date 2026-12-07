"""Match reviewed child-zone pedestrian-priority road sections to a Kakao route.

Yangcheon-gu's rows explicitly give the school-zone name, both endpoints,
two-way access and a 20 km/h motor-vehicle limit on the pedestrian-priority road.
Source: https://www.data.go.kr/data/15028202/standard.do (reference 2026-08-05,
retrieved 2026-12-03, national update cycle: semiannual). No facility-radius
buffers, generic 30 km/h assumption, one-way guesses or variable limits.
"""
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from itertools import pairwise
from math import dist

from pyproj import Transformer


PROJECT = Transformer.from_crs(4326, 5179, always_xy=True)
KST = timezone(timedelta(hours=9))


@dataclass(frozen=True)
class SchoolRoad:
    name: str
    start: tuple
    end: tuple
    length: int
    kmh: int
    reference: date


# 양원초교 어린이보호구역. Keep the published longitude/latitude and length.
# Both rows independently designate pedestrian-priority road speeds of 20 km/h.
YANGWON = (
    SchoolRoad("가로공원로61길", (126.826932, 37.535775), (126.826680, 37.536614),
               95, 20, date(2026, 8, 5)),
    SchoolRoad("남부순환로30길", (126.824211, 37.538725), (126.825446, 37.538754),
               110, 20, date(2026, 8, 5)),
)


def _project_on_edge(point, a, b, length):
    dx, dy = b[0] - a[0], b[1] - a[1]
    ratio = min(1., max(0., ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length**2))
    error = dist(point, (a[0] + ratio * dx, a[1] + ratio * dy))
    return error, ratio


def _hits(point, edges):
    hits = []
    for a, b, offset, length in edges:
        error, ratio = _project_on_edge(point, a, b, length)
        if error <= 5:
            hits.append((error, offset + length * ratio))
    if not hits:
        return None
    nearest = min(hits)[1]
    # Repeated visits / instances of the same street have ambiguous endpoints.
    return nearest if all(abs(pos - nearest) <= 10 for _, pos in hits) else None


def configured_school_zones(*, today=None):
    today = today or (lambda: datetime.now(KST).date())
    zones = {z.name: (z, PROJECT.transform(*z.start), PROJECT.transform(*z.end)) for z in YANGWON}

    def lookup(raw):
        roads = [road for section in raw["sections"] for road in section["roads"]]
        if not any(road.get("name") in zones for road in roads):
            return []
        # Use the same projected route chainage as the passage verifier, including
        # distances across provider geometry breaks, but never match across a break.
        runs = []
        previous = None
        length = 0.
        previous_name = None
        for road in roads:
            name = road.get("name")
            vertices = road["vertexes"]
            points = [PROJECT.transform(x, y, errcheck=True)
                      for x, y in zip(vertices[::2], vertices[1::2], strict=True)]
            if not points:
                previous_name = None
                continue
            gap = dist(previous, points[0]) if previous is not None else 0.
            length += gap
            if name in zones and (name != previous_name or gap > 0.5):
                runs.append((name, []))
            for a, b in pairwise(points):
                segment = dist(a, b)
                if segment > 0 and name in zones:
                    runs[-1][1].append((a, b, length, segment))
                length += segment
            previous_name, previous = name, points[-1]

        matches = {}
        for name, edges in runs:
            zone, start, end = zones[name]
            if not 0 <= (today() - zone.reference).days <= 183:
                continue
            entry, exit_ = _hits(start, edges), _hits(end, edges)
            if entry is None or exit_ is None:
                continue
            low, high = sorted((entry, exit_))
            # A loop, shortcut or detour on the same named road is not the
            # published section. Both reviewed sections are straight two-way roads.
            if abs(high - low - zone.length) > 6:
                continue
            chord = dist(start, end)
            interior = (b for _, b, at, size in edges if low < at + size < high)
            if any(_project_on_edge(p, start, end, chord)[0] > 5 for p in interior):
                continue
            matches.setdefault(name, []).append({"start": low / length, "end": high / length, "kmh": zone.kmh})
        return [spans[0] for spans in matches.values() if len(spans) == 1]
    return lookup
