"""Match reported ITS works and accidents to the directed links a candidate actually follows."""
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from http.client import HTTPException, HTTPSConnection
from itertools import groupby, pairwise
import logging
from math import dist, floor
from pathlib import Path
from threading import BoundedSemaphore
from time import monotonic
from urllib.parse import urlencode
from xml.etree import ElementTree as ET

from .its_link_matching import match_links
from .its_network_index import configured_index, indexed_links
from .its_overlay import network_projection
from .its_traffic import KST, MAX_BYTES, TrafficUnavailable, VerifiedLinkOverlap


@dataclass(frozen=True)
class Incident:
    kind: str
    link: str
    point: tuple[float, float]  # longitude, latitude
    start: datetime
    until: datetime | None
    road: str
    restriction: str
    source: str = "its"


def text_field(item, name):
    value = (item.findtext(name) or "").strip()
    return "" if value.lower() == "null" else value


def parse_events(body: bytes, now: datetime):
    # The national test endpoint also returns XML. Never expand an external DTD.
    if b"<!DOCTYPE" in body or b"<!ENTITY" in body:
        raise TrafficUnavailable("Invalid event document")
    try:
        response = ET.fromstring(body)
        count = int(response.findtext("body/totalCount", ""))
        if response.findtext("header/resultCode") != "0" or count < 0:
            raise ValueError
    except (ET.ParseError, ValueError):
        raise TrafficUnavailable("Invalid event response") from None
    rows = response.findall("body/items/item")
    complete = len(rows) == count
    events = []
    for row in rows:
        label = text_field(row, "eventType")
        kind = {"교통사고": "accident", "사고": "accident", "공사": "construction", "작업": "construction"}.get(label)
        if not kind:
            if label not in {"기상", "재난", "기타돌발", "기타"}:
                complete = False
            continue
        try:
            start = datetime.strptime(text_field(row, "startDate"), "%Y%m%d%H%M%S").replace(tzinfo=KST)
            end_text = text_field(row, "endDate")
            until = datetime.strptime(end_text, "%Y%m%d%H%M%S").replace(tzinfo=KST) if end_text else None
            if start > now or (until is not None and until <= now):
                continue
            if not until and now - start > timedelta(days=1):
                # An old open-ended record cannot establish that a lane is still blocked.
                complete = False
                continue
            point = float(text_field(row, "coordX")), float(text_field(row, "coordY"))
            link = text_field(row, "linkId")
            if not (124 <= point[0] <= 132 and 32 <= point[1] <= 39 and link.isascii() and link.isdigit()):
                raise ValueError
        except (ValueError, OverflowError):
            complete = False
            continue
        restrictions = dict.fromkeys(filter(None, (text_field(row, "lanesBlockType"), text_field(row, "lanesBlocked"))))
        events.append(Incident(kind, link, point, start, until, text_field(row, "roadName")[:100],
                               " · ".join(restrictions)[:100]))
    return events, complete


def fetch_events(key, bounds, *, timeout=2.5):
    west, south, east, north = bounds
    query = urlencode({"apiKey": key, "type": "all", "eventType": "all", "getType": "xml",
                       "minX": west, "minY": south, "maxX": east, "maxY": north})
    # Keep the credentialed request target out of normal HTTP client logs and exceptions.
    conn = HTTPSConnection("openapi.its.go.kr", 9443, timeout=timeout)
    try:
        conn.request("GET", "/eventInfo?" + query, headers={"Accept": "application/xml"})
        response = conn.getresponse()
        if response.status != 200:
            raise TrafficUnavailable("Event service unavailable")
        body = response.read(MAX_BYTES + 1)
        if len(body) > MAX_BYTES:
            raise TrafficUnavailable("Event response too large")
        return parse_events(body, datetime.now(timezone.utc))
    except (OSError, HTTPException):
        raise TrafficUnavailable("Event service unavailable") from None
    finally:
        conn.close()


def bounds_of(points, padding=0):
    x, y = zip(*points)
    return min(x)-padding, min(y)-padding, max(x)+padding, max(y)+padding


def grid_cells(bounds):
    x1, y1, x2, y2 = (floor(i / 1000) for i in bounds)
    return ((x, y) for x in range(x1, x2+1) for y in range(y1, y2+1))


def prepare_paths(database, paths, *, limits_out=None, ranks_out=None):
    """Read nearby links once. Compare consecutive route pieces against their local roads only."""
    windows = {}
    for path in paths:
        for pair in pairwise(path):
            x1, y1, x2, y2 = bounds_of(pair, 30)
            for x, y in grid_cells((x1, y1, x2, y2)):
                bounds = max(x1, x*1000), max(y1, y*1000), min(x2, (x+1)*1000), min(y2, (y+1)*1000)
                old = windows.get((x, y), bounds)
                windows[x, y] = min(old[0], bounds[0]), min(old[1], bounds[1]), max(old[2], bounds[2]), max(old[3], bounds[3])
    links, ranks, limits = indexed_links(database, windows.values())
    if limits_out is not None:
        limits_out.update(limits)
    if ranks_out is not None:
        ranks_out.update(ranks)
    by_cell = defaultdict(dict)
    for link in links:
        for cell in grid_cells(bounds_of(link.points)):
            if cell in windows:
                by_cell[cell][link.link_id] = link
    results = []
    for path in paths:
        length = 0.
        overlaps = []
        for _, group in groupby(pairwise(path), key=lambda pair: (floor(pair[0][0]/1000), floor(pair[0][1]/1000))):
            pairs = list(group)
            chunk = (pairs[0][0], *(end for _, end in pairs))
            candidates = {}
            for cell in grid_cells(bounds_of(chunk, 30)):
                candidates.update(by_cell.get(cell, {}))
            size, matched = match_links(chunk, candidates.values(),
                                        split_proximity=limits_out is not None or ranks_out is not None)
            overlaps.extend(VerifiedLinkOverlap(m.link_id, m.start_m+length, m.end_m+length) for m in matched)
            length += size
        # Published national coverage is expressways (101) and ordinary national roads (103).
        # Only claim an empty checked route when the entire polyline matched that scope.
        covered = sum(m.end_m - m.start_m for m in overlaps if ranks.get(m.link_id) in {"101", "103"})
        results.append((overlaps, covered, length))
    return results


def event_offset(path, intervals, point):
    """The incident point must project onto the traversed portion of its own directed link."""
    best = None
    offset = 0.
    for start, end in pairwise(path):
        size = dist(start, end)
        if not size:
            continue
        dx, dy = end[0]-start[0], end[1]-start[1]
        t = ((point[0]-start[0])*dx + (point[1]-start[1])*dy) / (size*size)
        along = offset + t*size
        if 0 <= t <= 1 and any(lo-0.001 <= along <= hi+0.001 for lo, hi in intervals):
            gap = dist(point, (start[0]+t*dx, start[1]+t*dy))
            if gap <= 18 and (best is None or (gap, along) < best):
                best = gap, along
        offset += size
    return round(best[1]) if best else None


def route_report(path, match, events, complete, project, checked_at, *, national=True, regional_at=None):
    intervals = defaultdict(list)
    overlaps, covered, length = match
    for m in overlaps:
        intervals[m.link_id].append((m.start_m, m.end_m))
    items = {}
    valid_until = checked_at + timedelta(minutes=5)
    for event in events:
        if event.link not in intervals:
            continue
        if event.until is not None and event.until <= checked_at:
            continue
        offset = event_offset(path, intervals[event.link], project.transform(*event.point, errcheck=True))
        if offset is None:
            # The event's link is traversed but its position on this portion is uncertain.
            complete = False
            continue
        valid_until = min(valid_until, event.until or (event.start + timedelta(days=1)))
        identity = (event.kind, event.link, event.start, event.point)
        items.setdefault(identity, dict(kind=event.kind, longitude=event.point[0], latitude=event.point[1],
                                        road=event.road, restriction=event.restriction, distance_m=offset,
                                        source=event.source))
    # ROAD_RANK coverage describes the national feed only. The regional API
    # does not publish a link-by-link completeness contract.
    if not national:
        covered = 0
    status = "partial" if covered > 0 or items else "unavailable"
    if covered > 0 and length - covered <= 0.001 and complete:
        status = "available"
    sources = {item["source"] for item in items.values()}
    if "gyeonggi" in sources or not national:
        if regional_at is not None:
            checked_at = min(checked_at, regional_at)
            valid_until = min(valid_until, regional_at + timedelta(minutes=5))
    if not sources:
        sources = {"its"} if national else {"gyeonggi"}
    source = "its_and_gyeonggi" if len(sources) > 1 else next(iter(sources))
    return {"status": status, "source": source,
            "checked_at": checked_at.isoformat(), "valid_until": valid_until.astimezone(timezone.utc).isoformat(),
            "items": sorted(items.values(), key=lambda e: (e["distance_m"], e["kind"]))}


def configured_incidents(directory: Path, key: str, *, gyeonggi_key="", history_lookup=None):
    from pyproj.exceptions import ProjError
    from shapefile import ShapefileException
    from .gyeonggi_incidents import configured_gyeonggi

    busy = BoundedSemaphore(4)
    national_key = key.strip() if key.strip().lower() not in {"test", "sample"} else ""
    regional = (configured_gyeonggi(gyeonggi_key.strip())
                if gyeonggi_key.strip().lower() not in {"", "sample", "test"} else None)
    network_index = configured_index(directory) if national_key or regional or history_lookup else None

    @lru_cache(maxsize=8)
    def network_for(lines, database):
        project = network_projection(directory)
        paths = [tuple(project.transform(*point, errcheck=True) for point in line) for line in lines]
        return project, paths, prepare_paths(database, paths)

    def lookup(routes):
        if network_index is None:
            raise TrafficUnavailable("Live incident credentials unavailable")
        if not busy.acquire(blocking=False):
            raise TrafficUnavailable("Incident lookup busy")
        try:
            candidates = [r for r in routes if len(r["geometry"]) >= 2]
            if not candidates:
                return {}
            lines = tuple(tuple((p["longitude"], p["latitude"]) for p in r["geometry"]) for r in candidates)
            bounds = bounds_of((p for line in lines for p in line), 0.002)
            if not (124 <= bounds[0] < bounds[2] <= 132 and 32 <= bounds[1] < bounds[3] <= 39):
                raise TrafficUnavailable("Outside incident coverage")
            before = monotonic()
            pending = regional() if regional else None
            database = network_index()
            project, paths, matches = network_for(lines, database)
            events, complete, national = [], False, False
            if national_key:
                try:
                    if pending is None:
                        events, complete = fetch_events(national_key, bounds)
                    else:
                        # Leave a slow national host enough room to fail without
                        # discarding regional data under the outer 4 s deadline.
                        remaining = 3.4 - (monotonic() - before)
                        if remaining > 0.1:
                            events, complete = fetch_events(national_key, bounds, timeout=min(1.5, remaining))
                        else:
                            raise TrafficUnavailable("National event lookup timed out")
                    national = True
                except TrafficUnavailable:
                    pass
            regional_at = None
            if pending is not None:
                try:
                    wait = min(1.6, max(0., 3.6 - (monotonic() - before)))
                    extras, received = pending.result(timeout=wait)
                    if received + timedelta(minutes=5) > datetime.now(timezone.utc):
                        west, south, east, north = bounds
                        events = [*events, *(e for e in extras if west <= e.point[0] <= east and south <= e.point[1] <= north)]
                        regional_at = received
                except (TimeoutError, TrafficUnavailable):
                    pass
            now = datetime.now(timezone.utc)
            reports = {}
            for r, path, match in zip(candidates, paths, matches, strict=True):
                reports[r["id"]] = (route_report(path, match, events, complete, project, now,
                                                  national=national, regional_at=regional_at)
                                    if national or regional_at is not None else {"status": "unavailable", "items": []})
            if history_lookup is not None:
                try:
                    histories = history_lookup(project, paths, matches, now)
                    for r, history in zip(candidates, histories, strict=True):
                        if history:
                            reports[r["id"]]["history"] = history
                except Exception as error:
                    logging.getLogger(__name__).warning("Incident history unavailable (%s)", type(error).__name__)
            return reports
        except (OSError, ValueError, ProjError, ShapefileException):
            raise TrafficUnavailable("Incident data unavailable") from None
        finally:
            busy.release()

    return lookup
