import pytest
from pyproj import Transformer

from app import accident_hotspots as hotspots


SQUARE = ((0, 0), (100, 0), (100, 100), (0, 100), (0, 0))


@pytest.mark.parametrize(("start", "end", "expected"), [
    ((-100, 50), (100, 50), .5),
    ((-100, 0), (150, 0), None),
    ((-50, 50), (50, 150), None),
    ((50, 40), (80, 70), 0),
    ((-100, 150), (100, 150), None),
])
def test_entry_requires_route_inside_the_area(start, end, expected):
    assert hotspots.entry_fraction(start, end, SQUARE) == expected


def test_official_area_matches_first_visit_and_keeps_empty_and_missing_distinct():
    year, grid = hotspots._snapshot()
    area = next(area for values in grid.values() for area in values)
    left, bottom, right, top = area.bounds
    x, y = (left + right) / 2, (bottom + top) / 2
    inverse = Transformer.from_crs(5179, 4326, always_xy=True)

    def route(id_, vertices):
        return {"id": id_, "distance_m": 1500, "geometry": [
            {"longitude": lon, "latitude": lat} for lon, lat in
            (inverse.transform(px, py) for px, py in vertices)]}

    hit = route("hit", [(left - 100, y), (right + 100, y), (x, y)])
    clear = route("clear", [(800000, 1750000), (800100, 1750000)])
    reverse = route("reverse", [(right + 100, y), (left - 100, y)])
    report = hotspots.accident_hotspots([hit, reverse, clear, route("missing", [])])

    items = [item for item in report["hit"]["items"] if item["id"] == f"{area.kind}:{area.code}"]
    assert len(items) == 1
    assert 0 < items[0]["distance_m"] < 750
    assert items[0]["accident_count"] == area.accidents
    reverse_item = next(item for item in report["reverse"]["items"] if item["id"] == items[0]["id"])
    entry_points = []
    for item in (items[0], reverse_item):
        px, py = hotspots.PROJECT.transform(item["longitude"], item["latitude"])
        assert py == pytest.approx(y, abs=.02)
        assert left - .02 <= px <= right + .02
        entry_points.append(px)
    assert entry_points[0] < entry_points[1]
    assert report["clear"] == {"year": year, "items": []}
    assert "missing" not in report
