"""Match short sequences of live fixes against server-owned route geometry.

Only the last position *along the route*, pending crossings and their deduplication
keys are persisted. No coordinate trail or device-reported passage IDs are stored.
"""
from bisect import bisect_left, bisect_right
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from math import ceil, floor, hypot, isfinite
from threading import Lock
from time import monotonic

from pyproj import Transformer

from .growth import VerifiedPassage
from .junction_controls import configured_junction_controls
from .its_traffic import TrafficUnavailable
from .navigation_speed import SpeedLimitLookup


PROJECT = Transformer.from_crs(4326, 5179, always_xy=True)
# Official Kakao Mobility navigation guide types. Other directions (including U-turns)
# do not establish any of the product's rewarded maneuver types.
GUIDE_KINDS = {1: "left", 2: "right", 86: "merge"}


@dataclass(frozen=True)
class Passage:
    key: str
    kind: str
    start: float
    end: float
    kmh: int | None = None


class PassagePlan:
    def __init__(self, bundle, speed_limits, school_zones, junction_controls=None):
        self.edges = []
        self.cells = defaultdict(set)
        offsets = []
        vertices_with_roads = []
        previous = None
        length = 0.
        raw = bundle["raw_route"]
        for section in raw["sections"]:
            for road in section["roads"]:
                vertices = road["vertexes"]
                for index, point in enumerate(zip(vertices[::2], vertices[1::2], strict=True)):
                    x, y = PROJECT.transform(*point, errcheck=True)
                    if previous is not None:
                        dx, dy = x - previous[0], y - previous[1]
                        distance = hypot(dx, dy)
                        # Never match a connector between unrelated provider road geometries.
                        if index and 0 < distance <= 10000:
                            self._add_edge(*previous, dx, dy, distance, length)
                        length += distance
                    vertices_with_roads.append(((x, y), road.get("name", "")))
                    offsets.append(length)
                    previous = x, y

        features = {}
        survey_day = date.today()
        for guide in bundle["guides"]:
            kind = GUIDE_KINDS.get(guide["type"])
            index = guide["geometry_index"]
            anchor = offsets[index]
            if junction_controls is not None and guide["type"] in (0, 1, 2) and index and anchor >= 12:
                # Choose the incoming edge at the maneuver, including duplicated road-end vertices.
                first = bisect_left(offsets, anchor - 0.5, 0, index + 1)
                before = max(0, bisect_right(offsets, anchor - 12, 0, first) - 1)
                position, incoming_road = vertices_with_roads[first]
                verified = junction_controls.match(position, vertices_with_roads[before][0], incoming_road,
                                                   guide["type"], survey_day)
                kind = verified or kind
            if kind:
                key = f"turn/{round(anchor)}"
                if 15 <= anchor <= length - 15:
                    features.setdefault(key, Passage(key, kind, anchor - 15, anchor + 15))

        school_rows = school_zones(raw) if school_zones else []
        children = self._speed_spans(school_rows, length, "school_speed_compliant")
        general = self._speed_spans(speed_limits(raw) if speed_limits else [], length, "speed_compliant")
        for span in children + general:
            # A school zone inside a larger regular-speed span is a single speed award.
            if span.kind == "speed_compliant" and any(
                    other["start"] * length < span.end and span.start < other["end"] * length for other in school_rows):
                continue
            features[span.key] = span
        self.features = features
        self.ordered = sorted(features.values(), key=lambda feature: feature.start)
        self.starts = [feature.start for feature in self.ordered]

    @staticmethod
    def _speed_spans(rows, length, kind):
        result = []
        for row in rows:
            start, end, kmh = row["start"] * length, row["end"] * length, row["kmh"]
            if 0 <= start < end <= length and end - start >= 25 and type(kmh) is int and 10 <= kmh <= 130:
                key = f"{kind}/{round(start)}-{round(end)}/{kmh}"
                result.append(Passage(key, kind, start, end, kmh))
        return result

    def _add_edge(self, x, y, dx, dy, distance, progress):
        index = len(self.edges)
        self.edges.append((x, y, dx, dy, distance, progress))
        steps = ceil(distance / 60)
        for i in range(steps + 1):
            self.cells[(floor((x + dx * i / steps) / 100), floor((y + dy * i / steps) / 100))].add(index)

    def progress(self, fix):
        if fix.accuracy_m > 12:
            return None
        x, y = PROJECT.transform(fix.longitude, fix.latitude)
        if not isfinite(x) or not isfinite(y):
            return None
        col, row = floor(x / 100), floor(y / 100)
        candidates = set()
        for i in range(col - 1, col + 2):
            for j in range(row - 1, row + 2):
                candidates.update(self.cells.get((i, j), ()))
        matches = []
        for index in candidates:
            sx, sy, dx, dy, length, start = self.edges[index]
            t = min(1., max(0., ((x - sx) * dx + (y - sy) * dy) / (length * length)))
            error = hypot(x - sx - t * dx, y - sy - t * dy)
            if error <= 12:
                matches.append((error, start + t * length))
        if not matches:
            return None
        best, progress = min(matches)
        # Parallel carriageways / a route crossing itself may have two plausible positions.
        if any(error <= best + fix.accuracy_m and abs(other - progress) > 25 for error, other in matches):
            return None
        return progress

    def crossed(self, state, fixes, since_ms, now_ms):
        earned = []
        for fix in fixes:
            stamp = fix.observed_at_ms
            if not max(since_ms, now_ms - 90_000) <= stamp <= now_ms + 1000 or stamp <= state.get("stamp", 0):
                continue
            previous = state.get("progress")
            previous_speed = state.get("speed")
            elapsed = (stamp - state.get("stamp", stamp)) / 1000
            here = self.progress(fix)
            speed = None
            if fix.speed_mps is not None and fix.speed_accuracy_mps is not None and fix.speed_accuracy_mps <= 2:
                speed = (fix.speed_mps + fix.speed_accuracy_mps) * 3.6
            state.update(stamp=stamp, progress=here, speed=speed)
            if previous is None or here is None or not .2 <= elapsed <= 5:
                state["pending"] = {}
                continue
            delta = here - previous
            if delta < -3 or delta > 55 * elapsed + 3:
                state["pending"] = {}
                continue
            pending = state.setdefault("pending", {})
            # The current pair must actually cross the entry. Joining halfway through
            # a speed zone, or regaining GPS in it, cannot verify a full passage.
            begin, end = bisect_left(self.starts, previous), bisect_right(self.starts, here)
            for feature in self.ordered[begin:end]:
                pending.setdefault(feature.key, 0)
            for key in list(pending):
                feature = self.features.get(key)
                if feature is None or here < feature.start - 3:
                    del pending[key]
                    continue
                if feature.kmh is not None and (
                        speed is None or previous_speed is None or
                        max(speed, previous_speed, max(0., delta) / elapsed * 3.6) > feature.kmh):
                    del pending[key]
                    continue
                if delta > .5 and feature.start < here < feature.end:
                    pending[key] += 1
                if here >= feature.end:
                    if pending[key] >= (2 if feature.kmh is not None else 1):
                        earned.append(VerifiedPassage(passage_id=key, kind=feature.kind))
                    del pending[key]
        return earned


def plan_loader(store, speed_limits, school_zones):
    junction_controls = configured_junction_controls()
    checked = speed_limits.checked if isinstance(speed_limits, SpeedLimitLookup) else speed_limits

    @lru_cache(maxsize=16)
    def entry(user, search_id, route_id):
        bundle = store.selected_guidance(user, search_id, route_id, 1)
        lock = Lock()
        plan = None
        retry_at = 0.

        def current():
            nonlocal plan, retry_at, bundle
            with lock:
                if bundle is None or (plan is not None and monotonic() < retry_at):
                    return plan
                try:
                    spans = checked(bundle["raw_route"]) if checked else []
                except TrafficUnavailable:
                    # Keep independently verifiable turns/zones available. Attempts to
                    # recover the same route are bounded even with concurrent samples.
                    if plan is None:
                        plan = PassagePlan(bundle, None, school_zones, junction_controls)
                    retry_at = monotonic() + 10
                else:
                    plan = PassagePlan(bundle, lambda _: spans, school_zones, junction_controls)
                    bundle = None  # Includes a verified lookup with genuinely no coverage.
                return plan
        return current

    def load(user, search_id, route_id):
        return entry(user, search_id, route_id)()
    return load
