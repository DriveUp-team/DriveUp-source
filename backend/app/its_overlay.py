"""Shared ITS map matching and experimental traffic scoring."""
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
import asyncio
import logging

import httpx
from starlette.concurrency import run_in_threadpool

from .its_link_matching import match_links
from .accident_hotspots import accident_hotspots
from .its_network_index import configured_index, indexed_links
from .its_traffic import TrafficUnavailable, fetch_observations
from .routing import compare


MIN_EFFECTIVE_COVERAGE = 0.40


async def lookup_route_overlay(lookup, routes, label):
    if lookup is None or not routes:
        return {}
    try:
        return await asyncio.wait_for(run_in_threadpool(lookup, routes), timeout=4)
    except (TrafficUnavailable, TimeoutError):
        return {}
    except Exception as error:
        logging.getLogger(__name__).warning("%s lookup failed (%s)", label, type(error).__name__)
        return {}


async def compare_with_its(routes, preferences, mode, overlay=None, incident_lookup=None, *,
                           include_all_candidates=False, road_mix_lookup=None):
    scored_routes = routes
    source = None
    if mode == "REAL" and overlay is not None and routes:
        try:
            scored_routes, source = await run_in_threadpool(overlay, routes)
        except TrafficUnavailable:
            pass
    result = compare(scored_routes, preferences, mode, personalized=mode == "REAL",
                     include_all_candidates=include_all_candidates)
    if source == "ITS_BLEND" and result.get("used_traffic"):
        result["warnings"].append("혼잡 비교에 국토교통부 교통 관측값을 반영했습니다.")
    if mode == "REAL":
        reports, road_mixes, hotspots = await asyncio.gather(
            lookup_route_overlay(incident_lookup, result["routes"], "Incident"),
            lookup_route_overlay(road_mix_lookup, result["routes"], "Road classification"),
            lookup_route_overlay(None if include_all_candidates else accident_hotspots,
                               result["routes"], "Historical accident hotspots"),
        )
        for route in result["routes"]:
            report = dict(reports.get(route["id"], {"status": "unavailable", "items": []}))
            history = report.pop("history", None)
            route["incidents"] = report
            if history and not report["items"]:
                route["incident_history"] = history
            if road_mix := road_mixes.get(route["id"]):
                route["road_mix"] = road_mix
            if accident_areas := hotspots.get(route["id"]):
                route["accident_hotspots"] = accident_areas
    return result


def network_projection(network: Path):
    from pyproj import CRS, Transformer
    crs = CRS.from_wkt((network / "MOCT_LINK.prj").read_text())
    if (not crs.is_projected or any(axis.unit_conversion_factor != 1 for axis in crs.axis_info)
            or crs != CRS.from_wkt((network / "MOCT_NODE.prj").read_text())):
        raise ValueError("ITS link and node data require the same projected metre CRS")
    return Transformer.from_crs(4326, crs, always_xy=True)


def configured_overlay(network: Path, key: str):
    import shapefile
    from pyproj.exceptions import ProjError

    if not key.strip():
        raise ValueError("ITS experiment requires ITS_TRAFFIC_API_KEY")
    project = network_projection(network)
    network_index = configured_index(network)
    budget_lock = Lock()
    budget_date = None
    requests_today = 0

    def overlay(routes):
        nonlocal budget_date, requests_today
        if not routes or any(len(route.geometry) < 2 for route in routes):
            return routes, "LOW_COVERAGE"
        if any(route.congestion is None or route.traffic_coverage < .8 for route in routes):
            return routes, "BASELINE_TRAFFIC_UNAVAILABLE"
        points = [(p.longitude, p.latitude) for route in routes for p in route.geometry]
        lon, lat = zip(*points)
        bounds = dict(west=min(lon) - .002, east=max(lon) + .002,
                      south=min(lat) - .002, north=max(lat) + .002)
        if bounds["east"] - bounds["west"] > .25 or bounds["north"] - bounds["south"] > .25:
            return routes, "AREA_TOO_LARGE"
        with budget_lock:
            today = datetime.now(timezone.utc).date()
            if today != budget_date:
                budget_date, requests_today = today, 0
            if requests_today >= 10:
                return routes, "EXPERIMENT_BUDGET"
            requests_today += 1
        try:
            with httpx.Client(timeout=3, trust_env=False) as client:
                observations = fetch_observations(client, key, **bounds)
            if not observations:
                return routes, "NO_ACTIVE_OBSERVATIONS"
            paths = [
                tuple(project.transform(p.longitude, p.latitude, errcheck=True) for p in route.geometry)
                for route in routes
            ]
            x, y = zip(*(point for path in paths for point in path))
            links, _, limits = indexed_links(network_index(), [(min(x)-30, min(y)-30, max(x)+30, max(y)+30)])
            matches = [match_links(path, links) for path in paths]
            now = datetime.now(timezone.utc)
            snapshot = matched_snapshot(matches, observations, limits, now)
            scored, _, source = score_snapshot(routes, matches, snapshot, limits, now)
            return scored, source
        except (TrafficUnavailable, ValueError, OSError, ProjError, shapefile.ShapefileException):
            return routes, "UNAVAILABLE"

    return overlay


def matched_snapshot(matches, observations, speed_limits, now):
    relevant = {overlap.link_id for _, overlaps in matches for overlap in overlaps} & speed_limits.keys()
    latest = {}
    ambiguous = set()
    for row in sorted(observations, key=lambda item: item.created_at, reverse=True):
        if row.link_id not in relevant or row.created_at > now:
            continue
        first = latest.setdefault(row.link_id, row)
        if first.created_at == row.created_at and first.speed_kph != row.speed_kph:
            ambiguous.add(row.link_id)
    return {link_id: row for link_id, row in latest.items() if link_id not in ambiguous}


def score_snapshot(routes, matches, latest, speed_limits, now, *, min_coverage=MIN_EFFECTIVE_COVERAGE):
    scored_routes = []
    diagnostics = []
    coverages = []
    for route, (length, overlaps) in zip(routes, matches):
        coverage = weighted_deficit = 0.0
        measured_m = slowed_m = 0.0
        for overlap in overlaps:
            row = latest.get(overlap.link_id)
            if row is None:
                continue
            age_sec = (now - row.created_at).total_seconds()
            weight = max(0.0, min(1.0, (600 - age_sec) / 300))
            if weight == 0:
                continue
            segment_m = overlap.end_m - overlap.start_m
            limit = speed_limits[row.link_id]
            measured_m += segment_m
            if row.speed_kph <= 0.5 * limit:
                slowed_m += segment_m
            share = weight * segment_m / length
            coverage += share
            weighted_deficit += share * max(0.0, 1 - row.speed_kph / limit)
        congestion = route.congestion
        if congestion is not None:
            congestion = congestion * max(0.0, 1 - coverage) + weighted_deficit
        scored_routes.append(route.model_copy(update={"congestion": congestion}))
        coverages.append(coverage)
        diagnostics.append({
            "measured_m": round(measured_m),
            "at_or_below_half_speed_limit_m": round(slowed_m),
            "effective_coverage_pct": round(100 * coverage, 1),
        })
    if not latest or not any(coverages):
        source = "NO_ACTIVE_OBSERVATIONS"
    elif any(route.congestion is None or route.traffic_coverage < .8 for route in routes):
        source = "BASELINE_TRAFFIC_UNAVAILABLE"
    elif all(coverage >= min_coverage for coverage in coverages):
        source = "ITS_BLEND"
    else:
        source = "LOW_COVERAGE"
    selected_routes = scored_routes if source == "ITS_BLEND" else routes
    for route, metrics in zip(selected_routes, diagnostics):
        metrics["congestion"] = round(route.congestion, 4) if route.congestion is not None else None
    return selected_routes, diagnostics, source
