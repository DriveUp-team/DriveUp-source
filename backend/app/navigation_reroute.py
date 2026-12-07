"""Internal reward-free reroute preparation. No endpoint, credentials or live provider default.

The caller owns request ordering/cancellation and must inject both its provider and freshness guard.
This does not create or finish a driving session, nor establish multi-device atomicity.
"""
from copy import deepcopy
from dataclasses import dataclass
from typing import Callable, Awaitable
from .guidance import navigation_context
from .models import AnalyzeRequest, Point
from .accident_hotspots import accident_hotspots
from .its_overlay import compare_with_its, lookup_route_overlay
from .kakao import ProviderError


class RerouteUnavailable(ValueError):
    pass


@dataclass(frozen=True)
class PreparedReroute:
    base_search_id: str
    base_route_id: str
    base_stored_version: int
    comparison: dict
    guidance: dict


async def prepare_saved_reroute(store, user: str, search_id: str, route_id: str, stored_version: int,
                              origin: Point, *, collect: Callable[[Point, Point], Awaitable[tuple]],
                              is_current: Callable[[], bool], its_overlay=None, incident_lookup=None) -> PreparedReroute:
    base = store.selected_guidance(user, search_id, route_id, stored_version)
    if not is_current():
        raise RerouteUnavailable('STALE_REQUEST')
    try:
        context = deepcopy(base['request_snapshot'])
        request = AnalyzeRequest(origin=origin.model_dump(), destination=context['destination'], preferences=context['preferences'])
    except (KeyError, TypeError, ValueError):
        raise RerouteUnavailable('ORIGINAL_CONTEXT_UNAVAILABLE') from None
    try:
        routes, metrics = await collect(request.origin.model_copy(deep=True), request.destination.model_copy(deep=True))
    except ProviderError:
        raise RerouteUnavailable('PROVIDER_UNAVAILABLE') from None
    if not is_current():
        raise RerouteUnavailable('STALE_REQUEST')
    # Only candidates with actual guidance can represent their geometry during deduplication.
    # A faster observation without instructions must not hide another usable observation.
    routes = [route for route in routes if route._guidance_snapshot is not None]
    result = await compare_with_its(routes, request.preferences, 'REAL', its_overlay, incident_lookup,
                                    include_all_candidates=True)
    if not is_current():
        raise RerouteUnavailable('STALE_REQUEST')
    navigation = navigation_context(routes, result, request)
    fastest = min(
        (route for route in result['routes'] if navigation['routes'][route['id']]['status'] == 'READY'),
        key=lambda route: (route['duration_sec'], route['id']),
        default=None,
    )
    if fastest is None:
        raise RerouteUnavailable('NO_GUIDANCE_CANDIDATE')
    hotspots = await lookup_route_overlay(accident_hotspots, [fastest], 'Historical accident hotspots')
    if fastest['id'] in hotspots:
        fastest['accident_hotspots'] = hotspots[fastest['id']]
    result['collection'] = {**deepcopy(metrics), **result.pop('candidate_counts')}
    if not is_current():
        raise RerouteUnavailable('STALE_REQUEST')
    result['search_id'] = store.save_search(user, result, reward_search=False, navigation=navigation)
    guidance = store.selected_guidance(user, result['search_id'], fastest['id'], 1)
    # A new stored search starts at stored version 1. The app must separately advance its navigation version.
    return PreparedReroute(search_id, route_id, stored_version, result, guidance)
