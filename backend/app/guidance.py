"""Private guidance snapshots; never part of Route JSON or the comparison API."""
from copy import deepcopy
import hashlib
import json
import math

TRAFFIC_LEVELS = {1: 'heavy', 2: 'slow', 3: 'slow', 4: 'clear'}


def append_traffic_segment(segments, state, start, end):
    """Use the provider's road state; leave unknown and connector edges uncolored."""
    level = TRAFFIC_LEVELS.get(state) if type(state) is int else None
    if level is None or end <= start:
        return
    if segments and segments[-1]['end_index'] == start and segments[-1]['level'] == level:
        segments[-1]['end_index'] = end
    else:
        segments.append({'start_index': start, 'end_index': end, 'level': level})


class GuidanceUnavailable(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)  # Codes only; never provider text or coordinates.


def _require(condition, code):
    if not condition:
        raise GuidanceUnavailable(code)


def _integer(value):
    _require(type(value) is int and value >= 0, 'INVALID_DISTANCE_OR_TIME')
    return value


def _point(x, y):
    _require(type(x) in (int, float) and type(y) in (int, float), 'INVALID_POSITION')
    _require(math.isfinite(x) and math.isfinite(y) and -180 <= x <= 180 and -90 <= y <= 90, 'INVALID_POSITION')
    return float(x), float(y)


def snapshot_from_raw(raw, known_types=None, *, traffic_segments=None):
    """Whitelist fields, preserve every guide, and prove exact source-link anchors."""
    try:
        _require(raw['result_code'] == 0, 'UNUSABLE_ROUTE')
        total = _integer(raw['summary']['distance'])
        duration = _integer(raw['summary']['duration'])
        _require(total > 0 and duration > 0, 'UNUSABLE_ROUTE')
        _require(isinstance(raw['sections'], list) and raw['sections'], 'MISSING_SECTIONS')
        sections, guides, vertices = [], [], []
        offset = 0
        previous_anchor = -1
        for section in raw['sections']:
            length = _integer(section['distance'])
            _require(isinstance(section['roads'], list) and section['roads'], 'MISSING_GEOMETRY')
            roads, ranges = [], []
            for road in section['roads']:
                values = road['vertexes']
                _require(isinstance(values, list) and len(values) >= 4 and len(values) % 2 == 0, 'MISSING_GEOMETRY')
                points = [_point(values[i], values[i+1]) for i in range(0, len(values), 2)]
                start = len(vertices)
                vertices.extend(points)
                ranges.append(range(start, len(vertices)))
                if traffic_segments is not None:
                    append_traffic_segment(traffic_segments, road.get('traffic_state'), start, len(vertices) - 1)
                saved_road = {'vertexes': [v for point in points for v in point]}
                name = road.get('name')
                if isinstance(name, str) and 0 < len(name.strip()) <= 100 and name.isprintable():
                    saved_road['name'] = name.strip()
                roads.append(saved_road)
            source = section['guides']
            _require(isinstance(source, list) and len(source) >= 2, 'MISSING_GUIDES')
            normalized = []
            cumulative = 0
            for i, guide in enumerate(source):
                delta = _integer(guide['distance'])
                _require(i != 0 or delta == 0, 'INVALID_GUIDE_DISTANCE')
                cumulative += delta
                _require(cumulative <= length, 'INVALID_GUIDE_DISTANCE')
                point = _point(guide['x'], guide['y'])
                kind = guide['type']
                _require(type(kind) is int and (known_types is None or kind in known_types), 'UNKNOWN_GUIDE_TYPE')
                text = guide['guidance']
                _require(isinstance(text, str) and bool(text.strip()), 'MISSING_GUIDANCE_TEXT')
                link = guide['road_index']
                _require(type(link) is int, 'INVALID_GUIDE_LINK')
                if 0 <= link < len(ranges):
                    matches = [j for j in ranges[link] if vertices[j] == point]
                elif link == -1 and i == len(source)-1 and vertices[-1] == point:
                    matches = [len(vertices)-1]
                else:
                    matches = []
                _require(matches and all(vertices[j] == point for j in range(matches[0], matches[-1]+1)), 'UNRESOLVED_GUIDE_LINK')
                anchor = matches[0]
                _require(anchor >= previous_anchor, 'REVERSED_GUIDE_ORDER')
                previous_anchor = anchor
                number = len(guides)
                entry = {'x': point[0], 'y': point[1], 'type': kind, 'guidance': text,
                         'distance': delta, 'duration': _integer(guide['duration']), 'road_index': link}
                if isinstance(guide.get('name'), str):
                    entry['name'] = guide['name']
                normalized.append(entry)
                guides.append({'guide_id': f'guide-{number}', 'source_index': number, 'type': kind,
                               'text': text, 'longitude': point[0], 'latitude': point[1],
                               'route_distance_m': offset+cumulative, 'geometry_index': anchor})
            _require(abs(cumulative-length) <= 1, 'INCOMPLETE_GUIDE_DISTANCE')
            offset += length
            sections.append({'distance': length, 'roads': roads, 'guides': normalized})
        _require(abs(offset-total) <= 1, 'INCOMPLETE_ROUTE_DISTANCE')
        return {'raw_route': {'result_code': 0, 'summary': {'distance': total, 'duration': duration}, 'sections': sections}, 'guides': guides}
    except GuidanceUnavailable:
        raise
    except (KeyError, TypeError, ValueError, OverflowError, IndexError):
        raise GuidanceUnavailable('INVALID_GUIDANCE_SCHEMA') from None


def content_digest(snapshot):
    return hashlib.sha256(json.dumps(snapshot, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')).hexdigest()


def matches_candidate(snapshot, candidate):
    raw = snapshot['raw_route']
    geometry = []
    for section in raw['sections']:
        for road in section['roads']:
            v = road['vertexes']
            for x, y in zip(v[::2], v[1::2]):
                p = {'latitude': y, 'longitude': x}
                if not geometry or geometry[-1] != p:
                    geometry.append(p)
    return (geometry == candidate['geometry'] and raw['summary']['distance'] == candidate['distance_m']
            and raw['summary']['duration'] == candidate['duration_sec']
            and len(snapshot['guides']) == candidate.get('guide_count'))


def navigation_context(routes, result, request):
    from .routing import deduplicate
    retained = {r.id: r for r in deduplicate(routes)}
    entries = {}
    for candidate in result['routes']:
        route = retained[candidate['id']]
        snapshot = route._guidance_snapshot
        entry = {'route_version': 1, 'received_at': route._guidance_received_at,
                 'source_priority': route._guidance_source_priority,
                 'provider_observed_at': None, 'status': route._guidance_failure}
        if snapshot is not None and matches_candidate(snapshot, candidate):
            entry.update(status='READY', snapshot=deepcopy(snapshot), content_sha256=content_digest(snapshot))
            # Keep the canonical guidance snapshot readable by previous releases.
            if route._guidance_traffic_segments:
                entry['traffic_segments'] = deepcopy(route._guidance_traffic_segments)
        entries[candidate['id']] = entry
    return {'schema': 1, 'route_source': 'REAL', 'request_snapshot': {
        'origin': request.origin.model_dump(), 'destination': request.destination.model_dump(),
        'preferences': request.preferences.model_dump(exclude_none=True)}, 'routes': entries}
