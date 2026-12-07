"""Explainable v2 route comparison and conservative geometry de-duplication.

Directions does not supply stable road-segment identifiers.  A candidate is
therefore removed only when its route features agree and its polyline is within
three metres in *both* directions.  This deliberately favours retaining a
questionable alternative over hiding a nearby but separate road.
"""
import hashlib
import json
import math
from collections import Counter

from .models import Point, Preferences, Route

GEOMETRY_TOLERANCE_METERS = 3.0
DEPARTURE_CANDIDATE_COUNT = 3
DEPARTURE_MAX_OVERAGE_SEC = 30 * 60
DEPARTURE_SCORE_VERSION = "driveup-preference-v1"


def _distance_m(a: Point, b: Point) -> float:
    radius = 6_371_000
    phi1, phi2 = math.radians(a.latitude), math.radians(b.latitude)
    dphi, dlambda = phi2 - phi1, math.radians(b.longitude - a.longitude)
    h = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return 2 * radius * math.asin(min(1, math.sqrt(h)))


def _segment_projection(point: Point, start: Point, end: Point, minimum_fraction: float = 0) -> tuple[float, float]:
    """Local equirectangular point-to-segment distance; adequate at 3 m."""
    radius = 6_371_000
    reference_lat = math.radians((point.latitude + start.latitude + end.latitude) / 3)

    def xy(value: Point) -> tuple[float, float]:
        return (radius * math.radians(value.longitude) * math.cos(reference_lat),
                radius * math.radians(value.latitude))

    px, py = xy(point)
    ax, ay = xy(start)
    bx, by = xy(end)
    dx, dy = bx - ax, by - ay
    length_squared = dx * dx + dy * dy
    if not length_squared:
        return math.hypot(px - ax, py - ay), minimum_fraction
    fraction = min(1.0, max(minimum_fraction, ((px - ax) * dx + (py - ay) * dy) / length_squared))
    return math.hypot(px - (ax + fraction * dx), py - (ay + fraction * dy)), fraction


def _polyline_near(source: list[Point], target: list[Point]) -> bool:
    """Every source vertex must match the target in forward traversal order.

    Comparing vertices to *segments* makes a differently sampled representation
    of the same line comparable without accepting an adjacent parallel line.
    """
    # Unordered proximity merges loops that visit the same points in a different
    # order. Greedy nearest forward projection is conservative: an ambiguous
    # match may keep an extra candidate, but cannot jump backwards along a road.
    progress = 0.0
    for point in source:
        matches = []
        for index in range(int(progress), len(target) - 1):
            distance, fraction = _segment_projection(
                point, target[index], target[index + 1], max(0.0, progress - index))
            if distance <= GEOMETRY_TOLERANCE_METERS:
                matches.append((distance, index + fraction))
                # Later segments cannot beat zero distance or its earlier position.
                if distance == 0:
                    break
        if not matches:
            return False
        _, progress = min(matches)
    return True


def _same_route_features(candidate: Route, retained: Route) -> bool:
    """Keep physically different choices when observable route features differ."""
    return (candidate.distance_m == retained.distance_m and
            candidate.left_turns == retained.left_turns and
            candidate.right_turns == retained.right_turns and
            candidate.uturns == retained.uturns and
            candidate.complex_maneuvers == retained.complex_maneuvers and
            candidate.toll_krw == retained.toll_krw)


def _duplicate_reason(candidate: Route, retained: Route) -> str | None:
    if (len(candidate.geometry) < 2 or len(retained.geometry) < 2 or
            not _same_route_features(candidate, retained)):
        return None
    # If the provider supplied a complete road-detail hint, a disagreement is
    # positive evidence to preserve the routes (for example, grade separation).
    if (candidate.road_detail_fingerprint and retained.road_detail_fingerprint and
            candidate.road_detail_fingerprint != retained.road_detail_fingerprint):
        return None
    # Provider priorities frequently return byte-for-byte identical geometry.
    # This exact check is stronger than the 3 m rule and avoids O(n*m)
    # point-to-segment work on long motorway polylines. It comes after the
    # road-detail disagreement guard so grade-separated roads remain distinct.
    if candidate.geometry == retained.geometry:
        return "exact_geometry_and_matching_features"
    if (_distance_m(candidate.geometry[0], retained.geometry[0]) > GEOMETRY_TOLERANCE_METERS or
            _distance_m(candidate.geometry[-1], retained.geometry[-1]) > GEOMETRY_TOLERANCE_METERS):
        return None
    if _polyline_near(candidate.geometry, retained.geometry) and _polyline_near(retained.geometry, candidate.geometry):
        return "near_identical_geometry_3m"
    return None


def deduplicate_with_metrics(routes: list[Route]) -> tuple[list[Route], dict]:
    result: list[Route] = []
    reasons: Counter[str] = Counter()
    for route in sorted(routes, key=lambda item: (item.duration_sec, item.id)):
        duplicate_index, reason = next(((index, reason) for index, kept in enumerate(result)
                                        if (reason := _duplicate_reason(route, kept))), (None, None))
        if duplicate_index is None:
            result.append(route)
            continue
        kept = result[duplicate_index]
        priorities = list(dict.fromkeys([*kept.source_priorities, *route.source_priorities]))
        if kept._guidance_snapshot is None and route._guidance_snapshot is not None:
            kept = route
        result[duplicate_index] = kept.model_copy(update={"source_priorities": priorities})
        reasons[reason or "unknown"] += 1
    # Parser identities historically use geometry/road detail. If conflicting
    # observations preserve two routes with that identity, sessions still need
    # distinct deterministic IDs. Do not change IDs of unambiguous old routes.
    collisions = Counter(route.id for route in result)
    variants: Counter[str] = Counter()
    for index, route in enumerate(result):
        if collisions[route.id] > 1:
            identity = [route.id, [(p.latitude, p.longitude) for p in route.geometry],
                        route.distance_m, route.left_turns, route.right_turns,
                        route.uturns, route.complex_maneuvers, route.toll_krw,
                        route.road_detail_fingerprint]
            identifier = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()[:16]
            variants[identifier] += 1
            if variants[identifier] > 1:
                # With incomplete geometry even identical observations cannot
                # prove the same road. Keep them selectable without fake data.
                identifier = hashlib.sha256(f"{identifier}:{variants[identifier]}".encode()).hexdigest()[:16]
            result[index] = route.model_copy(update={"id": identifier})
    return result, {
        "input_candidates": len(routes), "kept_candidates": len(result),
        "removed_candidates": len(routes) - len(result),
        "removed_by_reason": dict(sorted(reasons.items())),
        "geometry_method": "bidirectional_polyline_within_3m_and_matching_features",
        "road_identity_available": False,
        "road_detail_fingerprint_available_count": sum(
            route.road_detail_fingerprint is not None for route in routes),
    }


def deduplicate(routes: list[Route]) -> list[Route]:
    return deduplicate_with_metrics(routes)[0]


def _turn_density(route: Route, pref: Preferences, personalized: bool, use_complex: bool = True) -> float | None:
    if any(value is None for value in (route.left_turns, route.right_turns, route.uturns)):
        return None
    km = max(route.distance_m / 1000, 1.0)
    if personalized:
        # Preserve the legacy left/U-turn calculation when v2 preferences were
        # not sent.  New dimensions are opt-in, not hidden default changes.
        raw = 2 * route.left_turns * pref.left_turn / 4 + 4 * route.uturns * pref.uturn / 4
        if pref.right_turn is not None:
            raw += route.right_turns * pref.right_turn / 4
        if use_complex and pref.complex_maneuver is not None and route.complex_maneuvers is not None:
            raw += 2 * route.complex_maneuvers * pref.complex_maneuver / 4
    else:
        raw = route.right_turns + 2 * route.left_turns + 4 * route.uturns
        if use_complex and route.complex_maneuvers is not None:
            raw += 2 * route.complex_maneuvers
    return min(1, raw / km / 8)


def burden(route: Route, pref: Preferences, use_traffic: bool, fastest_duration_sec: int | None = None,
           allowed_extra_sec: int | None = None, *, use_complex: bool = True) -> float | None:
    inherent, personalized = _turn_density(route, pref, False, use_complex), _turn_density(route, pref, True, use_complex)
    if inherent is None or personalized is None:
        return None
    # Time is a hard candidate budget. The historical score does not weight it.
    del fastest_duration_sec, allowed_extra_sec
    if use_traffic:
        if route.congestion is None:
            return None
        preference_component = (personalized + route.congestion * pref.congestion / 4) / 2
        score = .45 * inherent + .30 * route.congestion + .25 * preference_component
    else:
        score = (.45 * inherent + .25 * personalized) / .70
    return round(score * 100, 2)


def shared_personal_scores(routes: list[Route], pref: Preferences, *, fastest: Route, limit: int,
                           use_traffic: bool, use_complex: bool) -> dict[str, float]:
    """Use one fixed scale for total personal maneuvers across eligible candidates."""
    ready = [route for route in routes if all(value is not None for value in
             (route.left_turns, route.right_turns, route.uturns))]
    if not ready:
        return {}
    terms = [(field, factor, level) for field, factor, level in (
        ("left_turns", 2, pref.left_turn), ("right_turns", 1, pref.right_turn),
        ("uturns", 4, pref.uturn), ("complex_maneuvers", 2, pref.complex_maneuver if use_complex else None),
    ) if level is not None]
    eligible = [route for route in ready if route.duration_sec <= limit]
    scale = max(8 * max(1, fastest.distance_m / 1000),
                max(sum(getattr(route, field) * factor for field, factor, _ in terms)
                    for route in eligible or ready))
    # Preserve the relative maneuver weights. Only an above-neutral preference
    # adds congestion to the ranking, once rather than in two components.
    traffic_weight = .35 * max(0, pref.congestion - 2) / 2 if use_traffic else 0.0
    scores = {}
    for route in ready:
        basic = _turn_density(route, pref, False, use_complex)
        personal = sum(getattr(route, field) * factor * level / 4 for field, factor, level in terms) / scale
        # Display scores for out-of-budget routes without letting them change the scale.
        if route.duration_sec > limit:
            personal = min(1, personal)
        maneuver_score = (.15 * basic + .50 * personal) / .65
        score = (1 - traffic_weight) * maneuver_score
        if traffic_weight:
            score += traffic_weight * route.congestion
        scores[route.id] = 100 * score
    return scores


def _quality(route: Route, score_ready: bool) -> dict:
    turns = all(value is not None for value in (route.left_turns, route.right_turns, route.uturns))
    geometry = len(route.geometry) >= 2
    traffic = route.congestion is not None and route.traffic_coverage >= .8
    available = [turns, geometry, route.complex_maneuvers is not None, traffic]
    return {"score_ready": score_ready, "turn_guides_complete": turns, "geometry_complete": geometry,
            "complex_maneuver_available": route.complex_maneuvers is not None,
            "traffic_coverage": route.traffic_coverage, "traffic_comparable": traffic,
            "completeness": round(sum(available) / len(available), 2)}


# Counts are normalized against the same maximum for every candidate. The
# congestion index already has a fixed 0–1 scale.
PREFERENCE_MEASURES = (
    ("left_turn", "left_turns"),
    ("right_turn", "right_turns"),
    ("uturn", "uturns"),
    ("complex_maneuver", "complex_maneuvers"),
    ("congestion", "congestion"),
)


def departure_scores(routes: list[Route], preferences: Preferences) -> tuple[dict[str, float], bool, list[str]]:
    totals = dict.fromkeys((route.id for route in routes), 0.0)
    total_weight = 0
    has_preference = False
    used_traffic = False
    excluded = []
    for preference, field in PREFERENCE_MEASURES:
        weight = getattr(preferences, preference) or 0
        if not weight:
            continue
        has_preference = True
        values = [getattr(route, field) for route in routes]
        is_traffic = field == "congestion"
        if any(value is None for value in values) or (is_traffic and any(route.traffic_coverage < .8 for route in routes)):
            excluded.append(preference)
            continue
        scale = 1 if is_traffic else max(1, *values)
        total_weight += weight
        used_traffic |= is_traffic
        for route, value in zip(routes, values, strict=True):
            totals[route.id] += weight * value / scale
    if total_weight:
        return {route_id: 100 * total / total_weight for route_id, total in totals.items()}, used_traffic, excluded
    return ({} if has_preference else totals), used_traffic, excluded


def compare(routes: list[Route], pref: Preferences, mode: str, *, personalized: bool = False,
            include_all_candidates: bool = False) -> dict:
    score_version = DEPARTURE_SCORE_VERSION
    if include_all_candidates:
        score_version = "novice-route-personal-v4" if personalized else "novice-route-v2"
    routes, deduplication = deduplicate_with_metrics(routes)
    if not routes:
        return {"mode": mode, "status": "NO_ROUTE", "routes": [], "fastest_route_id": None,
                "recommended_route_id": None, "reason": "검색 가능한 경로가 없습니다.", "warnings": [],
                "deduplication": deduplication, "score_version": score_version,
                "candidate_counts": {"within_time_budget_count": 0, "score_ready_count": 0}}
    # ID collisions can be resolved *after* deduplication's initial sort.
    routes.sort(key=lambda route: (route.duration_sec, route.id))
    if not include_all_candidates:
        # Recorded guidance errors must not use up a recommendation slot. If
        # every guide failed, keep the comparison available for diagnostics.
        usable = [route for route in routes if route._guidance_failure in ("READY", "NOT_CAPTURED")]
        routes = (usable or routes)[:DEPARTURE_CANDIDATE_COUNT]
    fastest = routes[0]
    extra_seconds = pref.max_extra_minutes * 60
    if pref.max_extra_minutes_per_100km is not None:
        extra_seconds = pref.max_extra_minutes_per_100km * 60 * fastest.distance_m // 100_000
    extra = min(extra_seconds, math.floor(fastest.duration_sec * .20))
    limit = fastest.duration_sec + extra
    warnings = []
    if include_all_candidates:
        # Preserve the full, time-ordered pool and its historical reroute scores.
        wants_traffic = not personalized or pref.congestion > 2
        traffic = wants_traffic and all(route.congestion is not None and route.traffic_coverage >= .8 for route in routes)
        use_complex = all(route.complex_maneuvers is not None for route in routes)
        scores = (shared_personal_scores(routes, pref, fastest=fastest, limit=limit,
                                        use_traffic=traffic, use_complex=use_complex) if personalized else
                  {route.id: burden(route, pref, traffic, use_complex=use_complex) for route in routes})
    else:
        routes = [route for route in routes if route.duration_sec < limit + DEPARTURE_MAX_OVERAGE_SEC]
        scores, traffic, excluded = departure_scores(routes, pref)
        if excluded:
            warnings.append("일부 경로에서 확인할 수 없는 항목은 전체 후보의 부담 점수에서 제외했습니다.")
    if any(len(route.geometry) < 2 for route in routes):
        warnings.append("좌표선이 부족한 후보는 도로 단위 중복 여부를 확인할 수 없습니다.")
    warnings.append("연습용 가상 데이터입니다. 실제 도로 안내에 사용하지 마세요." if mode == "MOCK" else
                    "부담도는 초보 운전자 비교용 초기 기준이며 안전성·차선 변경 난이도·운전 실력을 보장하지 않습니다.")
    values = []
    for route in routes:
        raw_score = scores.get(route.id)
        score = round(raw_score, 2) if raw_score is not None else None
        item = route.model_dump()
        item.update(burden_score=score, within_time_budget=route.duration_sec <= limit,
                    turn_frequency_per_km=round((route.left_turns + route.right_turns + route.uturns) /
                                                max(route.distance_m / 1000, 1), 2)
                    if all(value is not None for value in (route.left_turns, route.right_turns, route.uturns)) else None,
                    data_quality=_quality(route, score is not None))
        values.append(item)
    counts = {"within_time_budget_count": sum(item["within_time_budget"] for item in values),
              "score_ready_count": sum(item["burden_score"] is not None for item in values)}
    status = "OK" if len(values) > 1 else "NO_ALTERNATIVE"
    if include_all_candidates:
        reason = "현재 위치에서 다시 안내할 경로를 확인합니다."
    elif not scores and len(values) > 1:
        status = "INSUFFICIENT_DATA"
        reason = "부담을 비교할 정보가 부족해 예상 시간순으로 표시합니다."
    else:
        values.sort(key=lambda item: (item["burden_score"] is None, item["burden_score"],
                                      item["duration_sec"], item["id"]))
        reason = ("예상 시간이 짧은 후보 중 부담 점수가 낮은 순서로 표시합니다."
                  if len(values) > 1 else "이번 검색에서 경로를 한 개 찾았어요.")
    return {"mode": mode, "status": status, "routes": values, "fastest_route_id": fastest.id,
            "recommended_route_id": None, "allowed_extra_sec": extra, "candidate_counts": counts,
            "max_duration_sec": limit, "used_traffic": traffic, "score_version": score_version,
            "reason": reason, "warnings": warnings, "deduplication": deduplication}
