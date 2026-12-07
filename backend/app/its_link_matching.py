"""Conservative offline matching in a common projected metre coordinate system."""
from dataclasses import dataclass
from math import cos, hypot, isfinite, radians, sqrt

from .its_traffic import VerifiedLinkOverlap

XY = tuple[float, float]


@dataclass(frozen=True)
class DirectedLink:
    link_id: str
    # Geometry must run from the standard link's F_NODE to T_NODE.
    points: tuple[XY, ...]


def _distance_boundaries(px, py, vx, vy, size, ux, uy, radius):
    """Route offsets where distance to the finite link could enter/leave its corridor."""
    # The corridor follows the straight link with a circular cap at either end.
    slope = ux * vy - uy * vx
    if abs(slope) > 1e-9:
        initial = py * vx - px * vy
        for side in (-radius, radius):
            yield (side - initial) / slope
    for x, y in ((px, py), (px + size * vx, py + size * vy)):
        lateral = x * uy - y * ux
        if abs(lateral) < radius:
            along = x * ux + y * uy
            reach = sqrt(radius * radius - lateral * lateral)
            yield along - reach
            yield along + reach


def match_links(route: tuple[XY, ...], links: list[DirectedLink], *, split_proximity=False) -> tuple[float, list[VerifiedLinkOverlap]]:
    """Match short route intervals, omitting conflicting same-direction links."""
    segments = []
    for link in links:
        for start, end in zip(link.points, link.points[1:]):
            dx, dy = end[0] - start[0], end[1] - start[1]
            length = hypot(dx, dy)
            if length > 0:
                segments.append((link.link_id, start, dx / length, dy / length, length))
    distance_limit = 12
    direction_limit = cos(radians(25))
    overlaps = []
    offset = 0.0
    for start, end in zip(route, route[1:]):
        dx, dy = end[0] - start[0], end[1] - start[1]
        length = hypot(dx, dy)
        if not isfinite(length):
            raise ValueError("Invalid route geometry")
        if not length:
            continue
        ux, uy = dx / length, dy / length
        # Split at projected link endpoints so adjoining links cannot both
        # claim an interval straddling their shared node.
        cuts = {0.0, length}
        candidates = []
        for link_id, point, vx, vy, size in segments:
            alignment = ux * vx + uy * vy
            if alignment < direction_limit:
                continue
            px, py = point[0] - start[0], point[1] - start[1]
            left = max(0.0, px * ux + py * uy)
            right = min(length, px * ux + py * uy + size * alignment)
            if right <= left or abs(px * uy - py * ux) > distance_limit + size:
                continue
            cuts.update((left, right))
            if split_proximity:
                cuts.update(t for t in _distance_boundaries(px, py, vx, vy, size, ux, uy, distance_limit)
                            if left < t < right)
            candidates.append((link_id, left, right, px, py, vx, vy, size))
        ordered = sorted(cuts)
        for left, right in zip(ordered, ordered[1:]):
            matches = set()
            for link_id, lo, hi, px, py, vx, vy, size in candidates:
                if lo > left or hi < right:
                    continue
                errors = []
                # Between distance boundaries, the entire interval is either
                # inside or outside. A midpoint avoids round-off at a tangent.
                probes = ((left + right) / 2,) if split_proximity else (left, right)
                for position in probes:
                    x, y = position * ux - px, position * uy - py
                    along = max(0.0, min(size, x * vx + y * vy))
                    errors.append(hypot(x - along * vx, y - along * vy))
                if max(errors) <= distance_limit:
                    matches.add(link_id)
            if len(matches) == 1:
                start_m, end_m = offset + left, offset + right
                if start_m < end_m:
                    overlaps.append(VerifiedLinkOverlap(matches.pop(), start_m, end_m))
        offset += length
    return offset, overlaps
