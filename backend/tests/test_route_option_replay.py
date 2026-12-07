"""Replay two December 3 Busan–Gimhae observations without storing location traces."""
import pytest

from app.models import Preferences, Route
from app.routing import compare


def observed_route(label, seconds, meters, left, right, uturns, complex_guides, toll):
    return Route(id=label, duration_sec=seconds, distance_m=meters, left_turns=left,
                 right_turns=right, uturns=uturns, complex_maneuvers=complex_guides, toll_krw=toll)


@pytest.mark.parametrize("candidates, extra_seconds", [
    pytest.param([
        observed_route("A", 1733, 19548, 3, 5, 0, 7, 1000),
        observed_route("B", 1864, 15033, 5, 8, 2, 5, 0),
    ], 346, id="19h28-two-candidates"),
    pytest.param([
        observed_route("A", 1722, 19548, 3, 5, 0, 7, 1000),
        observed_route("B", 1747, 20012, 1, 2, 1, 6, 1000),
        observed_route("C", 1858, 15033, 5, 8, 2, 5, 0),
    ], 344, id="19h29-three-candidates"),
])
def test_distinct_time_and_complex_guidance_choices(candidates, extra_seconds):
    preferences = Preferences(left_turn=0, right_turn=0, uturn=0, congestion=0,
                              complex_maneuver=4, max_extra_minutes_per_100km=30)
    result = compare(candidates, preferences, "REAL", personalized=True)

    assert result["allowed_extra_sec"] == extra_seconds
    assert result["fastest_route_id"] == "A"
    assert result["recommended_route_id"] is None
    expected_order = ["B", "A"] if len(candidates) == 2 else ["C", "B", "A"]
    assert [route["id"] for route in result["routes"]] == expected_order
    assert [route["burden_score"] for route in result["routes"]] == sorted(
        route["burden_score"] for route in result["routes"]
    )
