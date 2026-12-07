"""Conservative road-control matching and full GPS traversal of a maneuver."""
import csv
from datetime import date, timedelta

import pytest

from app.growth import passage_breakdown
from app.junction_controls import JunctionControls
from app.navigation_passages import PassagePlan
from test_navigation_passages import EPOCH, fix, point

FIELDS = ("kind", "road", "longitude", "latitude", "direction", "authority", "as_of", "source_url")
TODAY = date.today()
RECORD = dict(kind="unprotected_left", road="테스트로", longitude=point(60)[0], latitude=point(60)[1],
              direction="both", authority="검증용", as_of=TODAY.isoformat(), source_url="https://www.data.go.kr/")


def plan(tmp_path, rows, code=1):
    path = tmp_path / "controls.csv"
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    controls = JunctionControls()
    controls.read(path)
    # The guide belongs to the next road's first vertex. Match the named incoming edge.
    roads = [{"name": "테스트로", "vertexes": [*point(0), *point(60)]},
             {"name": "다른로", "vertexes": [*point(60), *point(120)]}]
    return PassagePlan({"raw_route":{"sections":[{"roads":roads}]}, "guides":[{"geometry_index":2,"type":code}]},
                       None, None, controls)


def awarded(plan):
    facts = plan.crossed({}, [fix(i*6,i) for i in range(21)], EPOCH, EPOCH + 40000)
    return passage_breakdown(facts)


@pytest.mark.parametrize("record, code, expected", [
    (RECORD, 1, "unprotected_left"),
    ({**RECORD, "direction": "90"}, 1, "unprotected_left"),
    ({**RECORD, "direction": "270"}, 1, "left"),
    ({**RECORD, "kind": "unsignalized"}, 0, "unsignalized"),
    ({**RECORD, "kind": "unsignalized"}, 2, "unsignalized"),
    (RECORD, 2, "right"),
    ({**RECORD, "road": "다른로"}, 1, "left"),
    ({**RECORD, "latitude": RECORD["latitude"] + .001}, 1, "left"),
    ({**RECORD, "source_url": "https://example.test"}, 1, "left"),
    ({**RECORD, "as_of": (TODAY - timedelta(days=184)).isoformat()}, 1, "left"),
    ({**RECORD, "as_of": (TODAY + timedelta(days=1)).isoformat()}, 1, "left"),
])
def test_verified_control_replaces_regular_turn(tmp_path, record, code, expected):
    assert awarded(plan(tmp_path, [record], code)) == [
        {"kind":expected, "count":1, "xp":4 if expected in {"unprotected_left", "unsignalized"} else 2}
    ]


def test_absent_conflicting_and_partial_evidence(tmp_path):
    assert awarded(plan(tmp_path, [], 0)) == []
    assert awarded(plan(tmp_path, [RECORD, {**RECORD, "kind": "unsignalized"}])) == [{"kind":"left","count":1,"xp":2}]
    route = plan(tmp_path, [RECORD])
    assert route.crossed({}, [fix(i*6,i) for i in range(11)], EPOCH, EPOCH + 40000) == []
