"""Identify surveyed intersection controls on the actual route approach.

The default source is the local-government national road safety sign register.
An optional reviewed inventory may also explicitly certify an unsignalized
approach. Missing traffic signals in another inventory never establish one.
"""
import csv
import logging
import os
from collections import defaultdict
from datetime import date, timedelta
from functools import lru_cache
from math import atan2, degrees, dist, floor
from pathlib import Path
from urllib.parse import urlsplit

from pyproj import Transformer


PROJECT = Transformer.from_crs(4326, 5179, always_xy=True)
LOCAL_SIGNS = Path(__file__).with_name("junction_controls.csv")


class JunctionControls:
    def __init__(self):
        self.cells = defaultdict(list)

    def read(self, path):
        with path.open(encoding="utf-8-sig", newline="") as stream:
            rows = csv.DictReader(stream)
            for row in rows:
                try:
                    kind, road, direction = row["kind"], row["road"].strip(), row["direction"]
                    authority = row["authority"].strip()
                    origin = urlsplit(row["source_url"])
                    if (kind not in {"unprotected_left", "unsignalized"} or not road or not authority
                            or origin.scheme != "https" or not (origin.hostname or "").endswith(".go.kr")):
                        continue
                    heading = None if direction == "both" else float(direction)
                    if heading is not None and not 0 <= heading < 360:
                        continue
                    lon, lat = float(row["longitude"]), float(row["latitude"])
                    if not (124 <= lon <= 132 and 32 <= lat <= 40):
                        continue
                    survey = date.fromisoformat(row["as_of"])
                except (AttributeError, KeyError, TypeError, ValueError):
                    continue
                xy = PROJECT.transform(lon, lat)
                self.cells[floor(xy[0] / 100), floor(xy[1] / 100)].append((xy, kind, road, heading, survey))

    def match(self, position, approach, road, guide_type, today):
        if not road or guide_type not in (0, 1, 2) or dist(position, approach) < 5:
            return None
        heading = degrees(atan2(position[0] - approach[0], position[1] - approach[1])) % 360
        col, row = (floor(v / 100) for v in position)
        kinds = set()
        for i in range(col - 1, col + 2):
            for j in range(row - 1, row + 2):
                for xy, kind, road_name, bearing, survey in self.cells.get((i, j), ()):
                    if (road_name != road or dist(position, xy) > 12 or not today - timedelta(days=183) <= survey <= today
                            or (bearing is not None and abs((heading-bearing + 180) % 360 - 180) > 20)):
                        continue
                    kinds.add(kind)
        # Conflicting traffic controls are unusable for every movement.
        if len(kinds) != 1:
            return None
        kind = next(iter(kinds))
        return kind if kind == "unsignalized" or guide_type == 1 else None


@lru_cache(maxsize=4)
def _read(path):
    result = JunctionControls()
    try:
        result.read(path)
    except (OSError, UnicodeError, csv.Error):
        logging.getLogger(__name__).warning("Junction evidence unavailable; specialized maneuver XP disabled.")
        return JunctionControls()
    return result


def configured_junction_controls():
    path = os.getenv("DRIVEUP_JUNCTION_CONTROLS_FILE")
    return _read(Path(path) if path else LOCAL_SIGNS)
