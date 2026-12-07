"""Kakao Directions adapter; documented fields replayed against private captures."""
import hashlib
import json
import math
import httpx
from datetime import datetime, timezone
from .guidance import append_traffic_segment, snapshot_from_raw, GuidanceUnavailable

from .models import Point, Route

TRAFFIC = {1: 1.0, 2: .65, 3: .35, 4: 0.0}
KNOWN_GUIDES = {0,1,2,3,5,6,7,8,9,10,11,12,14,15,16,17,*range(18,50),61,62,*range(70,87),100,101,1000,300,301}
# Official guide types for interchanges, access roads, roundabouts, tolls, and
# branch/merge. They are only a route-instruction proxy, never lane/safety data.
COMPLEX_GUIDES = {7,8,9,10,11,12,14,15,16,17,*range(30,42),*range(42,50),*range(70,82),84,85,86}
PRIORITIES = ("RECOMMEND", "TIME", "DISTANCE")


class ProviderError(Exception):
    pass


def parse_candidates(payload: dict, priority: str, *, received_at: str | None = None) -> tuple[list[Route], dict[str, int]]:
    """Shared live/offline parsing. Only result_code=1 means no result.

    Keep parse_route's historical None return for rejected candidates, but retain
    the rejection cause here so a provider failure cannot become NO_ROUTE.
    Never include provider messages (which may contain locations) in errors.
    """
    if not isinstance(payload, dict) or not isinstance(payload.get("routes"), list) or not payload["routes"]:
        raise ProviderError("카카오 routes 응답이 없거나 비어 있어 경로 유무를 확인할 수 없습니다.")
    routes, failures = [], {}
    for item in payload["routes"]:
        try:
            route = parse_route(item, priority)
        except ProviderError:
            reason = "invalid_provider_schema"
        else:
            if route is not None:
                if received_at is not None:
                    route._guidance_received_at = received_at
                    route._guidance_source_priority = priority if priority in PRIORITIES else None
                    try:
                        route._guidance_snapshot = snapshot_from_raw(
                            item, KNOWN_GUIDES, traffic_segments=route._guidance_traffic_segments,
                        )
                        route._guidance_failure = "READY"
                    except GuidanceUnavailable as error:
                        route._guidance_failure = error.code
                routes.append(route)
                continue
            reason = "impassable" if item["result_code"] == 0 else f"result_code_{item['result_code']}"
        failures[reason] = failures.get(reason, 0) + 1
    return routes, failures


def require_usable_collection(routes: list[Route], failures: dict[str, int], request_failures: int = 0) -> None:
    """Use the existing ProviderError/HTTP 502 contract for inconclusive searches."""
    if routes or (not request_failures and failures and set(failures) == {"result_code_1"}):
        return
    if any(f"result_code_{code}" in failures for code in (105, 106, 107)) or "impassable" in failures:
        raise ProviderError("카카오가 출발지·목적지·경유지 주변 또는 경로의 교통 장애로 경로를 제공하지 못했습니다. 대안이 없다고 확정할 수 없습니다.")
    if any(f"result_code_{code}" in failures for code in (101, 102, 103, 104)):
        raise ProviderError("카카오가 요청 지점 주변 도로를 탐색하지 못했습니다. 출발지·목적지 선택을 확인하세요.")
    raise ProviderError("카카오 경로 수집 또는 응답 해석에 실패해 경로 유무를 확인할 수 없습니다. 이용 권한, 호출량과 응답 형식을 확인하세요.")


def parse_route(raw: dict, source_priority: str | None = None) -> Route | None:
    if not isinstance(raw, dict):
        raise ProviderError("카카오 응답 형식을 확인할 수 없습니다. 저장한 응답과 공식 문서를 비교하세요.")
    if type(raw.get("result_code")) is not int:
        raise ProviderError("카카오 경로 결과 코드 형식을 확인할 수 없습니다.")
    if raw["result_code"] != 0:
        return None
    try:
        summary = raw["summary"]
        secs, meters = summary["duration"], summary["distance"]
        if type(secs) is not int or type(meters) is not int or secs <= 0 or meters <= 0:
            raise ValueError("invalid summary")
        fare = summary.get("fare")
        toll_krw = taxi_fare_krw = None
        if fare is not None:
            if not isinstance(fare, dict): raise ValueError("invalid fare")
            for field in ("toll", "taxi"):
                value = fare.get(field)
                if value is not None and (type(value) is not int or value < 0):
                    raise ValueError("invalid fare")
            toll_krw, taxi_fare_krw = fare.get("toll"), fare.get("taxi")
        all_guides, geom, valid_dist, total_dist, traffic_sum = [], [], 0., 0., 0.
        traffic_segments = []
        speed_valid_dist, speed_sum = 0., 0.
        road_detail_parts: list[tuple[str, float]] = []
        complete_road_detail = True
        sections = raw.get("sections", [])
        guides_ok, warnings = bool(sections), []
        for section in sections:
            if not isinstance(section, dict): raise ValueError("invalid section")
            guides = section.get("guides")
            if not isinstance(guides, list) or not guides:
                guides_ok = False
            else:
                for guide in guides:
                    if not isinstance(guide, dict): raise ValueError("invalid guide")
                    guide_type = guide.get("type")
                    if type(guide_type) is not int or guide_type not in KNOWN_GUIDES: guides_ok = False
                    all_guides.append(guide_type)
            roads = section.get("roads", [])
            if not isinstance(roads, list): raise ValueError("invalid roads")
            for road in roads:
                if not isinstance(road, dict): raise ValueError("invalid road")
                distance = road.get("distance")
                if (isinstance(distance, bool) or not isinstance(distance, (int, float)) or
                        not math.isfinite(distance) or distance < 0): raise ValueError("invalid road distance")
                if road.get("traffic_state") == 6: return None
                total_dist += distance
                state = road.get("traffic_state")
                if type(state) is int and state in TRAFFIC:
                    valid_dist += distance; traffic_sum += distance * TRAFFIC[state]
                speed = road.get("traffic_speed")
                if (isinstance(speed, bool) or not isinstance(speed, (int, float)) or
                        not math.isfinite(speed) or speed < 0):
                    if speed is not None: raise ValueError("invalid traffic speed")
                else:
                    speed_valid_dist += distance; speed_sum += distance * speed
                vertices = road.get("vertexes", [])
                if not isinstance(vertices, list) or len(vertices) % 2: raise ValueError("invalid vertices")
                name = road.get("name")
                if not isinstance(name, str) or not name.strip():
                    complete_road_detail = False
                else:
                    # Names and provider-reported segment lengths are only a
                    # fingerprint hint.  They are not a road-ID substitute.
                    road_detail_parts.append((name, round(float(distance), 3)))
                start = len(geom)
                for index in range(0, len(vertices), 2):
                    longitude, latitude = vertices[index], vertices[index + 1]
                    if (isinstance(longitude, bool) or isinstance(latitude, bool) or
                            not isinstance(longitude, (int, float)) or not isinstance(latitude, (int, float)) or
                            not math.isfinite(longitude) or not math.isfinite(latitude)): raise ValueError("invalid coordinate")
                    point = Point(longitude=longitude, latitude=latitude)
                    if index == 0 and geom and geom[-1] == point:
                        start -= 1
                    if not geom or geom[-1] != point: geom.append(point)
                append_traffic_segment(traffic_segments, state, start, len(geom) - 1)
        coverage = min(1., valid_dist / max(total_dist, float(meters)))
        congestion = traffic_sum / valid_dist if valid_dist and coverage >= .8 else None
        speed_coverage = min(1., speed_valid_dist / max(total_dist, float(meters)))
        traffic_speed_kph = speed_sum / speed_valid_dist if speed_valid_dist and speed_coverage >= .8 else None
        if not guides_ok: warnings.append("회전 안내 정보가 부족하거나 알 수 없는 안내 코드가 있습니다.")
        if len(geom) < 2: warnings.append("지도에 표시할 경로 좌표가 부족합니다.")
        road_detail_fingerprint = None
        if complete_road_detail and road_detail_parts:
            road_detail_fingerprint = hashlib.sha256(
                json.dumps(road_detail_parts, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
        # A geometrically identical upper/lower road can have different
        # provider detail.  Keep that detail in the public-safe opaque route
        # identity so preserved alternatives cannot collide in sessions.
        signature = {"geometry": [(point.latitude, point.longitude) for point in geom] or summary,
                     "road_detail": road_detail_fingerprint}
        route_id = hashlib.sha256(json.dumps(signature, sort_keys=True).encode()).hexdigest()[:16]
        return Route(id=route_id, duration_sec=secs, distance_m=meters,
                     left_turns=all_guides.count(1) if guides_ok else None,
                     right_turns=all_guides.count(2) if guides_ok else None,
                     uturns=all_guides.count(3) if guides_ok else None,
                     complex_maneuvers=sum(item in COMPLEX_GUIDES for item in all_guides) if guides_ok else None,
                     congestion=congestion, traffic_coverage=coverage,
                     traffic_speed_kph=traffic_speed_kph, traffic_speed_coverage=speed_coverage,
                     guide_count=len(all_guides) if guides_ok else None,
                     toll_krw=toll_krw, taxi_fare_krw=taxi_fare_krw, geometry=geom, traffic_segments=traffic_segments,
                     road_detail_fingerprint=road_detail_fingerprint,
                     source_priorities=[source_priority] if source_priority else [], warnings=warnings)
    except (KeyError, TypeError, ValueError) as error:
        raise ProviderError("카카오 응답 형식을 확인할 수 없습니다. 저장한 응답과 공식 문서를 비교하세요.") from error


async def get_json(client: httpx.AsyncClient, url: str, key: str, params: dict) -> dict:
    if not key: raise ProviderError("KAKAO_REST_API_KEY가 없습니다. .env에 키를 설정하세요.")
    try:
        response = await client.get(url, params=params, headers={"Authorization": f"KakaoAK {key}"})
        response.raise_for_status()
        data = response.json()
        if not isinstance(data, dict): raise ValueError("invalid response")
        return data
    except (httpx.HTTPError, ValueError) as error:
        raise ProviderError("카카오 요청에 실패했습니다. 키, 이용 권한, 호출량과 인터넷 연결을 확인하세요.") from error


async def collect_with_metrics(origin: Point, destination: Point, key: str, *, course_deg: int | None = None) -> tuple[list[Route], dict]:
    """Collect the three documented neutral priorities, without using `avoid`."""
    routes, requests, failures = [], [], {}
    origin_param = f"{origin.longitude},{origin.latitude}"
    if course_deg is not None:
        origin_param += f",angle={course_deg}"
    async with httpx.AsyncClient(timeout=15) as client:
        for priority in PRIORITIES:
            try:
                raw = await get_json(client, "https://apis-navi.kakaomobility.com/v1/directions", key, {
                    "origin": origin_param, "destination": f"{destination.longitude},{destination.latitude}",
                    "priority": priority, "alternatives": "true", "road_details": "true", "summary": "false"})
                parsed, rejected = parse_candidates(raw, priority, received_at=datetime.now(timezone.utc).isoformat())
            except ProviderError:
                requests.append({"priority": priority, "success": False, "raw_candidates": 0,
                                 "failure_reason": "request_failed_or_invalid_routes"})
                continue
            requests.append({"priority": priority, "success": True, "raw_candidates": len(raw["routes"])})
            routes.extend(parsed)
            for reason, count in rejected.items():
                failures[reason] = failures.get(reason, 0) + count
    if not any(request["success"] for request in requests):
        raise ProviderError("카카오 경로 요청이 모두 실패했습니다. 키, 이용 권한, 호출량과 인터넷 연결을 확인하세요.")
    require_usable_collection(routes, failures, sum(not request["success"] for request in requests))
    raw_count = sum(request["raw_candidates"] for request in requests)
    return routes, {"request_count": len(requests), "request_success_count": sum(request["success"] for request in requests),
                    "request_success_rate": sum(request["success"] for request in requests) / len(requests), "requests": requests,
                    "raw_candidate_count": raw_count, "parsed_candidate_count": len(routes),
                    "parse_failure_count": raw_count - len(routes), "parse_failures": dict(sorted(failures.items())),
                    "candidate_strategy": {"priorities": list(PRIORITIES), "alternatives": True, "road_details": True, "avoid": None}}


async def collect(origin: Point, destination: Point, key: str) -> list[Route]:
    return (await collect_with_metrics(origin, destination, key))[0]


async def places(query: str, key: str) -> list[dict]:
    async with httpx.AsyncClient(timeout=15) as client:
        raw = await get_json(client, "https://dapi.kakao.com/v2/local/search/keyword.json", key, {"query": query, "size": 10})
    if not isinstance(raw.get("documents"), list): raise ProviderError("장소 응답 형식을 확인할 수 없습니다.")
    try:
        return [{"id": item["id"], "name": item["place_name"], "address": item.get("road_address_name") or item.get("address_name", ""),
                 **Point(latitude=float(item["y"]), longitude=float(item["x"])).model_dump()} for item in raw["documents"]]
    except (KeyError, ValueError, TypeError) as error:
        raise ProviderError("장소 좌표를 확인할 수 없습니다.") from error


async def current_address(point: Point, key: str) -> dict:
    async with httpx.AsyncClient(timeout=4) as client:
        raw = await get_json(client, "https://dapi.kakao.com/v2/local/geo/coord2address.json", key, {
            "x": round(point.longitude, 4), "y": round(point.latitude, 4), "input_coord": "WGS84",
        })
    documents = raw.get("documents")
    if not isinstance(documents, list):
        raise ProviderError("현재 주소를 확인할 수 없습니다.")
    item = documents[0] if documents else {}
    if not isinstance(item, dict):
        raise ProviderError("현재 주소를 확인할 수 없습니다.")
    road = item.get("road_address") or {}
    lot = item.get("address") or {}
    if not isinstance(road, dict) or not isinstance(lot, dict):
        raise ProviderError("현재 주소를 확인할 수 없습니다.")
    def label(part):
        if part is not None and not isinstance(part, str):
            raise ProviderError("현재 주소를 확인할 수 없습니다.")
        return part.strip() or None if part else None

    locality = " ".join(filter(None, (label(lot.get("region_2depth_name")), label(lot.get("region_3depth_name")))))
    return {"road_address": label(road.get("address_name")), "road_name": label(road.get("road_name")),
            "locality": locality or None}
