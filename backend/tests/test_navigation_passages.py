"""Synthetic GNSS fixes check passage attribution, not real-world legal compliance."""
import pytest

from app.member_navigation import PassageFix
from app.navigation_passages import PassagePlan, PROJECT
from pyproj import Transformer


INVERSE = Transformer.from_crs(5179, 4326, always_xy=True)
X, Y = PROJECT.transform(127, 37)
EPOCH = 1_800_000_000_000


def point(m):
    return INVERSE.transform(X + m, Y)


def fixture(kind=1, general=(), schools=()):
    vertices = [v for m in (0, 60, 120) for v in point(m)]
    raw = {"sections": [{"roads": [{"vertexes": vertices}]}]}
    bundle = {"raw_route": raw, "guides": [{"geometry_index": 1, "type": kind}]}
    return PassagePlan(bundle, lambda _: general, lambda _: schools)


def fix(m, i, **changes):
    lon, lat = point(m)
    data = dict(latitude=lat, longitude=lon, observed_at_ms=EPOCH + i*1000, accuracy_m=3,
                speed_mps=6, speed_accuracy_mps=.3)
    return PassageFix(**{**data, **changes})


def score(plan, fixes):
    return [p.kind for p in plan.crossed({}, fixes, EPOCH, EPOCH + 40_000)]


@pytest.mark.parametrize("code,expected", [(1, "left"), (2, "right"), (86, "merge"), (3, None), (5, None)])
def test_confirmed_maneuver_both_sides_and_known_types(code, expected):
    trace = [fix(i*6,i) for i in range(21)]
    assert score(fixture(code), trace) == ([expected] if expected else [])
    assert score(fixture(code), trace[10:]) == []
    assert score(fixture(code), trace[:10]) == []


def test_speed_requires_measured_full_continuous_passage_and_no_school_overlap():
    trace = [fix(i*6,i) for i in range(21)]
    normal = [{"start": .15, "end": .85, "kmh": 50}]
    school = [{"start": .2, "end": .8, "kmh": 30}]
    assert score(fixture(0, normal), trace) == ["speed_compliant"]
    assert score(fixture(0, normal, school), trace) == ["school_speed_compliant"]
    assert score(fixture(0, normal, [{**school[0], "kmh": None}]), trace) == []
    for bad in [dict(speed_mps=12), dict(speed_accuracy_mps=None), dict(accuracy_m=19),
                dict(speed_mps=None), dict(speed_accuracy_mps=2.5), dict(latitude=37.05)]:
        assert score(fixture(0, normal, school), [*trace[:10], fix(60,10,**bad), *trace[11:]]) == []
    assert score(fixture(0, normal, school), trace[:6] + trace[14:]) == []
    assert score(fixture(0, normal, school), trace[8:]) == []
    assert score(fixture(0, normal, school), trace[:14]) == []


def test_ambiguous_return_road_does_not_verify_crossing():
    coords = [point(m) for m in (0, 60, 120, 60, 0)]
    raw = {"sections": [{"roads": [{"vertexes":[v for p in coords for v in p]}]}]}
    route = PassagePlan({"raw_route":raw,"guides":[{"type":1,"geometry_index":1}]}, None, None)
    assert score(route, [fix(i*6,i) for i in range(21)]) == []


@pytest.mark.parametrize("limits", [[], [{"start": .15, "end": .85, "kmh": 50}]])
def test_original_route_recovers_cold_speed_index_once_and_caches_even_no_coverage(monkeypatch, limits):
    from app import navigation_passages, navigation_speed
    from app.its_traffic import TrafficUnavailable

    class Store:
        def selected_guidance(self, *args):
            coords = [v for m in (0, 60, 120) for v in point(m)]
            return {"raw_route": {"sections": [{"roads": [{"vertexes": coords}]}]},
                    "guides": [{"geometry_index": 1, "type": 1}]}

    calls, now = [], [100.]
    def checked(raw):
        calls.append(now[0])
        if now[0] < 110:
            raise TrafficUnavailable("index preparing")
        return limits

    provider = navigation_speed.SpeedLimitLookup(checked)
    assert provider({}) == []  # Public guidance keeps its existing shape.
    calls.clear()
    monkeypatch.setattr(navigation_passages, "monotonic", lambda: now[0])
    load = navigation_passages.plan_loader(Store(), provider, None)
    identity = ("member", "search", "route")
    provisional = load(*identity)
    assert [f.kind for f in provisional.ordered] == ["left"]
    now[0] = 109.9
    assert load(*identity) is provisional and calls == [100.]
    now[0] = 110.
    confirmed = load(*identity)
    assert {f.kind for f in confirmed.ordered} == ({"left", "speed_compliant"} if limits else {"left"})
    now[0] = 160.
    assert load(*identity) is confirmed and calls == [100., 110.]
