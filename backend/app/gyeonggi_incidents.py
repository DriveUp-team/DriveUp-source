"""Read the Gyeonggi Traffic Information Center's province-wide incident XML."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.client import HTTPException, HTTPSConnection
from threading import Lock
from urllib.parse import urlencode
from xml.etree import ElementTree as ET

from .its_incidents import Incident, text_field
from .its_traffic import KST, MAX_BYTES, TrafficUnavailable


def local_time(text):
    return datetime.strptime(text, "%Y-%m-%d %H:%M:%S").replace(tzinfo=KST)


def parse_gyeonggi_events(body: bytes, now: datetime):
    if b"\x00" in body or b"<!DOCTYPE" in body or b"<!ENTITY" in body:
        raise TrafficUnavailable("Invalid regional event document")
    try:
        root = ET.fromstring(body)
        # The manual lists camelCase fields; its wire example uses lowercase.
        for node in root.iter():
            node.tag = node.tag.lower()
        header = root.find("msgheader")
        if root.tag != "serviceresult" or header is None:
            raise ValueError
        code = text_field(header, "headercd")
        items = root.findall("msgbody/itemlist")
        if code == "4" and not items:
            return ()
        if code != "0" or int(text_field(header, "itemcount")) != len(items):
            raise ValueError
    except (ET.ParseError, ValueError):
        raise TrafficUnavailable("Invalid regional event response") from None

    events = {}
    for item in items:
        description = text_field(item, "incidesc")
        # Only use an explicit category label. Mentions of an accident inside
        # descriptions of obstructions, weather or restrictions are ambiguous.
        tag, separator, _ = description.partition("]")
        kind = {"[공사": "construction", "[사고": "accident", "[교통사고": "accident"}.get(tag.strip())
        if not separator or not kind:
            continue
        link = text_field(item, "linkid")
        event_id = text_field(item, "regseq")
        if not (event_id and len(link) == 10 and link.isascii() and link.isdigit()):
            continue
        # A populated endDate is a completed incident, regardless of its estimate.
        if text_field(item, "enddate"):
            continue
        try:
            start = local_time(text_field(item, "startdate"))
            estimate = text_field(item, "estenddate")
            until = local_time(estimate) if estimate else start + timedelta(days=1)
            if not start <= now < until:
                continue
            point = float(text_field(item, "coord_x")), float(text_field(item, "coord_y"))
            if not (124 <= point[0] <= 132 and 32 <= point[1] <= 39):
                continue
        except (ValueError, OverflowError):
            continue
        events[(event_id, link)] = Incident(kind, link, point, start, until,
            text_field(item, "inciplace1")[:100], text_field(item, "restricttype")[:100], "gyeonggi")
    return tuple(events.values())


def fetch_gyeonggi_events(key):
    conn = HTTPSConnection("openapigits.gg.go.kr", timeout=1.5)
    try:
        conn.request("GET", "/api/rest/getIncidentInfo?" + urlencode({"serviceKey": key}),
                     headers={"Accept": "application/xml"})
        response = conn.getresponse()
        if response.status != 200:
            raise TrafficUnavailable("Regional event service unavailable")
        body = response.read(MAX_BYTES + 1)
        if len(body) > MAX_BYTES:
            raise TrafficUnavailable("Regional event response too large")
        received = datetime.now(timezone.utc)
        return parse_gyeonggi_events(body, received), received
    except (OSError, HTTPException):
        # HTTP request targets contain the key.
        raise TrafficUnavailable("Regional event service unavailable") from None
    finally:
        conn.close()


def configured_gyeonggi(key):
    """Fetch on demand for each search, sharing only an in-flight province-wide request."""
    executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="gyeonggi-events")
    lock = Lock()
    pending = None

    def request():
        nonlocal pending
        with lock:
            if pending is None or pending.done():
                pending = executor.submit(fetch_gyeonggi_events, key)
            return pending

    return request
