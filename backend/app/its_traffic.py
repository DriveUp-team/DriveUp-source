"""Read MOLIT traffic measurements independently of Kakao route scoring."""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
from math import isfinite
import re

import httpx

URL = "https://openapi.its.go.kr:9443/trafficInfo"
KST = timezone(timedelta(hours=9))
MAX_BYTES = 4 * 1024 * 1024


class TrafficUnavailable(Exception):
    pass


@dataclass(frozen=True)
class TrafficObservation:
    link_id: str
    speed_kph: float
    travel_time_sec: float
    created_at: datetime


@dataclass(frozen=True)
class VerifiedLinkOverlap:
    """A direction-verified ITS link interval measured along the Kakao route."""
    link_id: str
    start_m: float
    end_m: float


@dataclass(frozen=True)
class RouteTrafficCoverage:
    observed_m: float
    coverage: float
    mean_speed_kph: float | None


def summarize_route_traffic(route_length_m: float, overlaps: list[VerifiedLinkOverlap],
                            observations: list[TrafficObservation], *, now: datetime,
                            max_age: timedelta = timedelta(minutes=5)) -> RouteTrafficCoverage:
    """Summarize fresh measurements for previously verified, disjoint intervals."""
    if not isfinite(route_length_m) or route_length_m <= 0 or now.utcoffset() is None or max_age <= timedelta(0):
        raise ValueError("Invalid route length or observation window")
    latest = {}
    ambiguous = set()
    for row in sorted(observations, key=lambda item: item.created_at, reverse=True):
        if not timedelta(0) <= now - row.created_at <= max_age:
            continue
        first = latest.setdefault(row.link_id, row)
        if first.created_at == row.created_at and first.speed_kph != row.speed_kph:
            ambiguous.add(row.link_id)

    observed_m = weighted_speed = previous_end = 0.0
    for overlap in sorted(overlaps, key=lambda item: item.start_m):
        if not previous_end <= overlap.start_m < overlap.end_m <= route_length_m:
            raise ValueError("Link intervals must be disjoint and within the route")
        previous_end = overlap.end_m
        row = latest.get(overlap.link_id)
        if row is None or overlap.link_id in ambiguous:
            continue
        length = overlap.end_m - overlap.start_m
        observed_m += length
        weighted_speed += length * row.speed_kph
    return RouteTrafficCoverage(observed_m, observed_m / route_length_m,
                                weighted_speed / observed_m if observed_m else None)


def _fields(value):
    if not isinstance(value, dict):
        raise ValueError("Invalid ITS object")
    return {key.lower(): item for key, item in value.items()}


def parse_observations(payload) -> list[TrafficObservation]:
    try:
        envelope = _fields(payload)
        response = _fields(envelope.get("response", envelope))
        if str(_fields(response["header"])["resultcode"]) != "0":
            raise ValueError("ITS rejected request")
        body = _fields(response["body"])
        items = body.get("items", []) if str(body.get("totalcount")) == "0" else body["items"]
        if isinstance(items, dict):
            items = _fields(items)["item"]
        if isinstance(items, dict):
            items = [items]
        if not isinstance(items, list):
            raise ValueError("Invalid ITS items")
    except (KeyError, ValueError):
        raise TrafficUnavailable("ITS traffic response unavailable") from None
    observations = []
    for item in items:
        try:
            fields = _fields(item)
            link = str(fields["linkid"])
            speed = float(str(fields["speed"]))
            travel = float(str(fields["traveltime"]))
            stamp = str(fields["createddate"])
            if (not re.fullmatch(r"[0-9]+", link) or not re.fullmatch(r"[0-9]{14}", stamp)
                    or not all(isfinite(number) and number >= 0 for number in (speed, travel))):
                continue
            created = datetime.strptime(stamp, "%Y%m%d%H%M%S").replace(tzinfo=KST)
        except (KeyError, ValueError):
            continue
        observations.append(TrafficObservation(link, speed, travel, created))
    if items and not observations:
        raise TrafficUnavailable("ITS returned no usable measurements")
    return observations


def fetch_observations(client: httpx.Client, key: str, *, west: float, south: float,
                       east: float, north: float) -> list[TrafficObservation]:
    if not key.strip():
        raise TrafficUnavailable("ITS_TRAFFIC_API_KEY is missing")
    if not (124 <= west < east <= 132 and 32 <= south < north <= 39
            and east - west <= .25 and north - south <= .25):
        raise ValueError("Use a small WGS84 bounding box in Korea")
    try:
        with client.stream("GET", URL, params={
            "apiKey": key, "type": "all", "drcType": "all", "getType": "json",
            "minX": west, "minY": south, "maxX": east, "maxY": north,
        }, follow_redirects=False) as response:
            response.raise_for_status()
            body = bytearray()
            for chunk in response.iter_bytes(chunk_size=64 * 1024):
                if len(body) + len(chunk) > MAX_BYTES:
                    raise TrafficUnavailable("ITS traffic response exceeded size limit")
                body.extend(chunk)
        return parse_observations(json.loads(body))
    except httpx.HTTPStatusError as error:
        raise TrafficUnavailable(f"ITS returned HTTP {error.response.status_code}") from None
    except (httpx.HTTPError, ValueError):
        raise TrafficUnavailable("ITS transport or JSON error") from None
