"""Normalize a saved public accident-hotspot table into the app's 2024 snapshot."""
import argparse
from html.parser import HTMLParser
import json
from pathlib import Path
import re

from pyproj import Transformer


SOURCE = "https://www.data.go.kr/data/15029185/standard.do"
KINDS = {"보행어린이", "보행노인", "자전거"}


class OfficialTable(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.row = None
        self.cell = None

    def handle_starttag(self, tag, attributes):
        if tag == "tr" and "contentsTr" in dict(attributes).get("class", "").split():
            self.row = []
        if tag == "td" and self.row is not None:
            self.cell = []

    def handle_data(self, text):
        if self.cell is not None:
            self.cell.append(text)

    def handle_endtag(self, tag):
        if tag == "td" and self.cell is not None:
            self.row.append("".join(self.cell).strip())
            self.cell = None
        if tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = None


def write_snapshot(page, output):
    if SOURCE not in page:
        raise ValueError("Expected the official public data page")
    table = OfficialTable()
    table.feed(page)
    if not table.rows:
        raise ValueError("No public accident hotspots found")
    projection = Transformer.from_crs(4326, 5179, always_xy=True)
    sites = []
    for row in table.rows:
        if len(row) != 16 or row[2] not in KINDS:
            raise ValueError("Unknown accident-hotspot table layout")
        geometry = json.loads(re.sub(r"\b(type|coordinates|Polygon)\b", r'"\1"', row[14]))
        if geometry["type"] != "Polygon" or len(geometry["coordinates"]) != 1:
            raise ValueError("Expected a single exterior ring")
        ring = geometry["coordinates"][0]
        x, y = projection.transform(float(row[13]), float(row[12]), errcheck=True)
        xs, ys = zip(*ring)
        if not min(xs) <= x <= max(xs) or not min(ys) <= y <= max(ys) or ring[0] != ring[-1]:
            raise ValueError("Check the published polygon projection and center")
        sites.append([row[2], row[3], row[5], int(row[6]),
                      [[round(a, 2), round(b, 2)] for a, b in ring]])
    years, dates = {row[1] for row in table.rows}, {row[15] for row in table.rows}
    if len(years) != 1 or len(dates) != 1 or len({tuple(site[:2]) for site in sites}) != len(sites):
        raise ValueError("Snapshot contains mixed periods or duplicate sites")
    meta = {"source": SOURCE, "year": int(years.pop()), "reference_date": dates.pop(), "epsg": 5179}
    rows = [json.dumps(site, ensure_ascii=False, separators=(",", ":")) for site in sites]
    output.write_text(json.dumps(meta, ensure_ascii=False)[:-1] + ', "sites": [\n' + ",\n".join(rows) + "\n]}\n",
                      encoding="utf-8")
    print(f"Verified {len(sites)} official polygons for {meta['year']}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("page", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    write_snapshot(args.page.read_text(encoding="utf-8"), args.output)
