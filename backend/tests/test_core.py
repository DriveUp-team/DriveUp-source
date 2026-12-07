from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import math
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from app.main import create_app
from app.models import Preferences, Point
from app.demo import demo_routes
from app import routing
from app.routing import compare, deduplicate
from app.growth import growth_summary
from app.kakao import parse_route, ProviderError

@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(tmp_path/'test.db', 'demo')) as c: yield c

REQ={"origin":{"latitude":37,"longitude":127},"destination":{"latitude":37.03,"longitude":127.03}}

def analyze(c,scenario='normal',headers=None):
    r=c.post('/api/v1/routes/analyze',json={**REQ,'scenario':scenario},headers=headers)
    assert r.status_code==200
    return r.json()

def test_health(client):
    assert client.get('/health').json()['production_ready'] is False

def test_browser_home(client):
    r=client.get('/'); assert r.status_code==200 and 'DriveUp' in r.text

def test_docs(client): assert client.get('/docs').status_code==200

def test_openapi(client): assert '/api/v1/routes/analyze' in client.get('/openapi.json').json()['paths']

def test_demo_search(client):
    r=analyze(client)
    assert r['mode']=='MOCK' and r['recommended_route_id'] is None
    assert [item['id'] for item in r['routes']] == ['demo-long', 'demo-easy', 'demo-fast']
    assert r['max_duration_sec']==2160

def test_over_budget_marked_without_dropping_candidate(client):
    r=analyze(client)
    assert next(route for route in r['routes'] if route['id'] == 'demo-long')['within_time_budget'] is False
    assert r['deduplication']['kept_candidates'] == 3

def test_single(client):
    r=analyze(client,'single'); assert r['status']=='NO_ALTERNATIVE' and len(r['routes'])==1

def test_missing_traffic(client):
    r=analyze(client,'missing_traffic'); assert not r['used_traffic'] and r['warnings']
    assert next(x for x in r['routes'] if x['id']=='demo-easy')['congestion'] is None

def test_failure_not_mock_success(client):
    assert client.post('/api/v1/routes/analyze',json={**REQ,'scenario':'failure'}).status_code==503

def test_empty_routes(): assert compare([],Preferences(),'REAL')['status']=='NO_ROUTE'

def test_no_turn_data():
    rs=demo_routes('normal')
    for r in rs:
        r.left_turns = r.right_turns = r.uturns = r.complex_maneuvers = r.congestion = None
    out=compare(rs,Preferences(left_turn=4, uturn=0, congestion=0),'MOCK')
    assert [r["id"] for r in out["routes"]] == ["demo-fast", "demo-easy", "demo-long"]
    assert all(r["burden_score"] is None for r in out["routes"])
    assert out["status"] == "INSUFFICIENT_DATA" and out["recommended_route_id"] is None


def test_zero_extra_keeps_candidates_but_flags_overage():
    result = compare(demo_routes("normal"), Preferences(max_extra_minutes=0), "MOCK")
    assert result["allowed_extra_sec"] == 0
    assert len(result["routes"]) == 3
    assert [r["id"] for r in result["routes"] if r["within_time_budget"]] == ["demo-fast"]


def _candidate(identifier, seconds, **changes):
    return demo_routes("normal")[0].model_copy(update={
        "id": identifier, "duration_sec": seconds, "geometry": [],
        "left_turns": 8, "right_turns": 8, "complex_maneuvers": 7, "uturns": 2,
        "traffic_coverage": 1, "congestion": .75, **changes,
    })


def test_select_three_by_time_then_rank_by_preference():
    fast = _candidate("fast", 1000, left_turns=8, uturns=0)
    two = _candidate("two", 1100, left_turns=4, uturns=2)
    three = _candidate("three", 1200, left_turns=2, uturns=1)
    fourth = _candidate("fourth", 1201, left_turns=0, uturns=0)
    routes = [fourth, two, three, fast]
    left = compare(routes, Preferences(left_turn=4, uturn=0, congestion=0), "REAL")
    assert left["fastest_route_id"] == "fast"
    assert left["recommended_route_id"] is None
    assert [(r["id"], r["burden_score"]) for r in left["routes"]] == [("three", 25), ("two", 50), ("fast", 100)]
    uturn = compare(routes, Preferences(left_turn=0, uturn=4, congestion=0), "REAL")
    assert [r["id"] for r in uturn["routes"]] == ["fast", "three", "two"]


def test_equal_scores_use_time_and_ignore_axes_with_incomplete_observations():
    first = _candidate("first", 1000, left_turns=6, congestion=.5)
    second = _candidate("second", 1001, left_turns=None, congestion=.1, traffic_coverage=.79)
    result = compare([second, first], Preferences(left_turn=4, uturn=1, congestion=4), "REAL")
    assert not result["used_traffic"]
    assert [(r["id"], r["burden_score"]) for r in result["routes"]] == [("first", 100), ("second", 100)]
    zero = compare([second, first], Preferences(left_turn=0, uturn=0, congestion=0), "REAL")
    assert [(r["id"], r["burden_score"]) for r in zero["routes"]] == [("first", 0), ("second", 0)]


def test_departure_excludes_routes_at_thirty_minutes_over_allowed_time():
    fastest = _candidate("fastest", 3600, distance_m=100_000)
    just_under = _candidate("just-under", 5699, left_turns=5)
    at_limit = _candidate("at-limit", 5700, left_turns=0)
    preferences = Preferences(max_extra_minutes_per_100km=5)
    routes = [at_limit, fastest, just_under]

    result = compare(routes, preferences, "REAL")
    assert result["max_duration_sec"] == 3900
    assert {route["id"]: route["within_time_budget"] for route in result["routes"]} == {
        "fastest": True, "just-under": False,
    }
    single = compare([fastest, at_limit], preferences, "REAL")
    assert single["status"] == "NO_ALTERNATIVE"
    assert [route["id"] for route in single["routes"]] == ["fastest"]

    reroute = compare(routes, preferences, "REAL", include_all_candidates=True)
    assert [route["id"] for route in reroute["routes"]] == ["fastest", "just-under", "at-limit"]


def test_reroute_keeps_full_time_ordered_pool():
    routes = [*demo_routes("normal"), _candidate("fourth", 4800, left_turns=0)]
    result = compare(routes, Preferences(max_extra_minutes=0), "REAL", include_all_candidates=True)
    assert [r["id"] for r in result["routes"]] == ["demo-fast", "demo-easy", "demo-long", "fourth"]
    assert result["candidate_counts"] == {"within_time_budget_count": 1, "score_ready_count": 4}


def test_duplicate_same_geometry():
    rs=demo_routes('normal'); rs.append(rs[0].model_copy(update={'id':'duplicate'}))
    assert len(deduplicate(rs))==3

def test_differently_sampled_route_stops_scanning_after_exact_match(monkeypatch):
    path = [Point(latitude=37, longitude=127 + i * 0.0001) for i in range(80)]
    midpoint = Point(latitude=37, longitude=(path[39].longitude + path[40].longitude) / 2)
    denser = path[:40] + [midpoint] + path[40:]
    base = demo_routes('normal')[0]
    routes = [base.model_copy(update={'id': name, 'geometry': geometry})
              for name, geometry in [('first', path), ('second', denser)]]
    projections = 0
    project = routing._segment_projection

    def count_projections(*args):
        nonlocal projections
        projections += 1
        return project(*args)

    monkeypatch.setattr(routing, '_segment_projection', count_projections)
    result = compare(routes, Preferences(), 'REAL', personalized=True)
    assert [r['id'] for r in result['routes']] == ['first']
    assert result['deduplication']['removed_by_reason'] == {'near_identical_geometry_3m': 1}
    assert projections <= 4 * len(denser)

def test_forward_matching_uses_nearest_occurrence_then_earliest_exact_tie():
    start = Point(latitude=37, longitude=127)
    corner = Point(latitude=37, longitude=127.0002)
    nearby = Point(latitude=37.00001, longitude=corner.longitude)
    north = Point(latitude=37.0002, longitude=corner.longitude)
    east = Point(latitude=37, longitude=127.0004)
    source = [start, corner, north]
    # Taking a merely nearby first corner would falsely preserve a forward match.
    assert not routing._polyline_near(source, [start, nearby, north, corner, east])
    assert routing._polyline_near(source, [start, corner, north, corner, east])

def test_same_time_not_same_road():
    rs=demo_routes('normal'); rs[1].duration_sec=rs[0].duration_sec; rs[1].distance_m=rs[0].distance_m
    assert len(deduplicate(rs))==3

def test_preferences_saved(client):
    p={'left_turn':4,'uturn':4,'congestion':0,'max_extra_minutes':5}
    assert client.put('/api/v1/preferences',json=p).json()==p
    assert client.get('/api/v1/preferences').json()==p

@pytest.mark.parametrize('field,value',[('left_turn',-1),('left_turn',5),('uturn',True),('congestion',1.5),('max_extra_minutes',31),('max_extra_minutes',-1)])
def test_invalid_preferences(client,field,value):
    assert client.put('/api/v1/preferences',json={field:value}).status_code==422

@pytest.mark.parametrize('lat,lon',[(91,0),(-91,0),(0,181),(0,-181),(float('nan'),0),(0,float('inf'))])
def test_invalid_points(lat,lon):
    with pytest.raises(ValidationError): Point(latitude=lat,longitude=lon)

def test_same_point(client):
    req=deepcopy(REQ); req['destination']=req['origin']
    assert client.post('/api/v1/routes/analyze',json=req).status_code==422

def test_unknown_request_field(client):
    assert client.put('/api/v1/preferences',json={'xp':999}).status_code==422

def test_unknown_demo_user(client): assert client.get('/api/v1/growth',headers={'X-Demo-User':'admin'}).status_code==400

def test_demo_users_separate(client):
    client.put('/api/v1/preferences',headers={'X-Demo-User':'demo1'},json={'left_turn':4})
    assert client.get('/api/v1/preferences',headers={'X-Demo-User':'demo2'}).json()['left_turn']==2

def test_search_reward_once(client):
    analyze(client); analyze(client)
    assert client.get('/api/v1/growth').json()['xp']==0

def test_no_search_cannot_finish(client): assert client.post('/api/v1/sessions/nonexistent/finish').status_code==404

def test_fake_route_rejected(client):
    r=analyze(client)
    assert client.post('/api/v1/sessions',json={'search_id':r['search_id'],'route_id':'fake'}).status_code==404

def test_create_and_complete(client):
    r=analyze(client); body={'search_id':r['search_id'],'route_id':r['routes'][-1]['id']}
    s=client.post('/api/v1/sessions',json=body).json()
    assert s['verification']=='SELF_REPORTED'
    out=client.post('/api/v1/sessions/'+s['session_id']+'/finish').json()
    assert out['xp']==0 and out['awarded_xp']==0

def test_repeated_create_and_finish(client):
    r=analyze(client); b={'search_id':r['search_id'],'route_id':r['routes'][-1]['id']}
    s1=client.post('/api/v1/sessions',json=b).json(); s2=client.post('/api/v1/sessions',json=b).json()
    assert s1==s2
    p='/api/v1/sessions/'+s1['session_id']+'/finish'
    assert client.post(p).json()['awarded_xp']==0
    assert client.post(p).json()['awarded_xp']==0
    assert client.get('/api/v1/growth').json()['xp']==0

def test_cross_demo_session_rejected(client):
    r=analyze(client); b={'search_id':r['search_id'],'route_id':r['routes'][-1]['id']}
    assert client.post('/api/v1/sessions',json=b,headers={'X-Demo-User':'demo2'}).status_code==404
    s=client.post('/api/v1/sessions',json=b).json()
    assert client.post('/api/v1/sessions/'+s['session_id']+'/finish',headers={'X-Demo-User':'demo2'}).status_code==404

def test_changed_route_same_search_conflict(client):
    r=analyze(client); b={'search_id':r['search_id'],'route_id':'demo-easy'}
    client.post('/api/v1/sessions',json=b); b['route_id']='demo-fast'
    assert client.post('/api/v1/sessions',json=b).status_code==409

def test_parallel_rewards(client):
    r=analyze(client); s=client.post('/api/v1/sessions',json={'search_id':r['search_id'],'route_id':'demo-easy'}).json()
    p='/api/v1/sessions/'+s['session_id']+'/finish'
    with ThreadPoolExecutor(max_workers=4) as pool: rows=list(pool.map(lambda _:client.post(p).json(),range(8)))
    assert sum(x['awarded_xp'] for x in rows)==0
    assert client.get('/api/v1/growth').json()['xp']==0

@pytest.mark.parametrize('xp,level',[(0,1),(99,1),(100,2),(249,2),(250,3),(449,3),(450,4),(9999,4)])
def test_levels(xp,level): assert growth_summary(xp,0)['level']==level

def test_negative_growth():
    with pytest.raises(ValueError): growth_summary(-1,0)

def test_host_rejected(client): assert client.get('/health',headers={'Host':'evil.example'}).status_code==400

def test_remote_rejected(tmp_path):
    with TestClient(create_app(tmp_path/'x.db','demo'),client=('203.0.113.1',123)) as c:
        assert c.get('/health').status_code==403

def test_real_no_key_no_fallback(tmp_path,monkeypatch):
    monkeypatch.delenv('KAKAO_REST_API_KEY',raising=False)
    with TestClient(create_app(tmp_path/'x.db','kakao')) as c:
        assert c.post('/api/v1/routes/analyze',json=REQ).status_code==502

def test_real_scenario_rejected(tmp_path):
    with TestClient(create_app(tmp_path/'x.db','kakao')) as c:
        assert c.post('/api/v1/routes/analyze',json={**REQ,'scenario':'single'}).status_code==400

RAW={'result_code':0,'summary':{'distance':1000,'duration':180},'sections':[{'guides':[{'type':100},{'type':1},{'type':2},{'type':3},{'type':101}], 'roads':[{'distance':1000,'traffic_state':4,'vertexes':[127,37,127.01,37.01]}]}]}

def test_parse_guides():
    r=parse_route(deepcopy(RAW)); assert (r.left_turns,r.right_turns,r.uturns)==(1,1,1)
    assert r.geometry[0].longitude==127 and r.geometry[0].latitude==37

def test_unknown_traffic_is_not_clear():
    r=deepcopy(RAW); r['sections'][0]['roads'][0]['traffic_state']=0
    route = parse_route(r)
    assert route.congestion is None
    assert route.traffic_segments == []

def test_traffic_spans_match_comparison_and_guidance_vertex_orders(tmp_path):
    from app.guidance import navigation_context, snapshot_from_raw
    from app.kakao import parse_candidates
    from app.models import AnalyzeRequest
    from app.store import Store

    raw = deepcopy(RAW)
    raw['sections'] = [{
        'distance': 1000,
        'roads': [
            {'distance': 200, 'traffic_state': state, 'vertexes': [start, 37, end, 37]}
            for start, end, state in [(127, 127.01, 4), (127.01, 127.02, 3),
                                      (127.02, 127.03, 0), (127.04, 127.05, 1),
                                      (127.05, 127.06, 2)]
        ],
        'guides': [
            {'type': 100, 'x': 127, 'y': 37, 'distance': 0, 'duration': 0, 'guidance': '출발', 'road_index': 0},
            {'type': 101, 'x': 127.06, 'y': 37, 'distance': 1000, 'duration': 180, 'guidance': '도착', 'road_index': -1},
        ],
    }]
    route = parse_route(raw)
    assert [(s.start_index, s.end_index, s.level) for s in route.traffic_segments] == [
        (0, 1, 'clear'), (1, 2, 'slow'), (4, 5, 'heavy'), (5, 6, 'slow'),
    ]
    traffic_segments = []
    snapshot = snapshot_from_raw(raw, traffic_segments=traffic_segments)
    assert [(s['start_index'], s['end_index'], s['level']) for s in traffic_segments] == [
        (0, 1, 'clear'), (2, 3, 'slow'), (6, 7, 'heavy'), (8, 9, 'slow'),
    ]
    assert snapshot_from_raw(snapshot['raw_route']) == snapshot
    routes, failures = parse_candidates({'routes': [raw]}, 'RECOMMEND', received_at='2026-11-21T00:00:00+00:00')
    assert not failures
    request = AnalyzeRequest.model_validate(REQ)
    result = compare(routes, request.preferences, 'REAL')
    navigation = navigation_context(routes, result, request)
    store = Store(tmp_path/'traffic.db')
    search_id = store.save_search('demo1', result, reward_search=False, navigation=navigation)
    bundle = store.selected_guidance('demo1', search_id, route.id)
    assert bundle['traffic_segments'] == traffic_segments
    assert bundle['raw_route'] == snapshot['raw_route']
    for road in raw['sections'][0]['roads']:
        road.pop('traffic_state')
    legacy = snapshot_from_raw(raw)
    assert snapshot == legacy == snapshot_from_raw(legacy['raw_route'])

def test_low_coverage():
    r=deepcopy(RAW); r['sections'][0]['roads'][0]['distance']=500
    assert parse_route(r).congestion is None

def test_unknown_guide_holds_score():
    r=deepcopy(RAW); r['sections'][0]['guides'].append({'type':9999})
    assert parse_route(r).left_turns is None

def test_missing_guides():
    r=deepcopy(RAW); del r['sections'][0]['guides']
    assert parse_route(r).left_turns is None

def test_impassable_route():
    r=deepcopy(RAW); r['sections'][0]['roads'][0]['traffic_state']=6
    assert parse_route(r) is None

def test_provider_result_failure(): assert parse_route({'result_code':104}) is None

@pytest.mark.parametrize('field,value',[('distance',0),('duration',-1),('distance',True),('duration','100')])
def test_bad_summary(field,value):
    r=deepcopy(RAW); r['summary'][field]=value
    with pytest.raises(ProviderError): parse_route(r)

def test_odd_coordinates():
    r=deepcopy(RAW); r['sections'][0]['roads'][0]['vertexes']=[127,37,128]
    with pytest.raises(ProviderError): parse_route(r)

def test_saved_across_restart(tmp_path):
    p=tmp_path/'persist.db'
    with TestClient(create_app(p,'demo')) as c: c.put('/api/v1/preferences',json={'left_turn':4})
    with TestClient(create_app(p,'demo')) as c: assert c.get('/api/v1/preferences').json()['left_turn']==4
