"""Refresh the conservative subset of the official Korean road safety sign register."""
import argparse
import csv
import json
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen


PORTAL = "https://www.data.go.kr"
PUBLIC_ID = "15028194"
FIELDS = ("kind", "road", "longitude", "latitude", "direction", "authority", "as_of", "source_url")


def download():
    def read(path, params):
        with urlopen(f"{PORTAL}/download/{path}?" + urlencode(params, doseq=True), timeout=60) as reply:
            return json.load(reply)

    meta = read("columList.json", {"pk": PUBLIC_ID, "ext": "csv"})
    count = int(meta["totalCount"])
    columns = meta["tableVO"]["colNmList"]
    for offset in range(0, count, 10000):
        rows = read("standard.json", {
            "publicDataPk": PUBLIC_ID, "colNmList": columns, "totalCount": count,
            "svcTableNm": meta["tableVO"]["svcTableNm"], "perPage": 10000, "page": offset // 10000 + 1,
        })
        if len(rows) != min(10000, count - offset):
            raise ValueError("Incomplete road sign export")
        yield from rows


def verified_signs(items, today):
    records = set()
    for row in items:
        if not (str(row.get("SFLBL_SE", "")).zfill(2) == "03" and row.get("ASORT_SN") == "329"
                and str(row.get("ROAD_ROUTE_DRC", "")).zfill(2) == "03"
                and "".join(row.get("SFLBL_DC", "").split()) == "비보호좌회전"):
            continue
        try:
            survey = date.fromisoformat(row["REFERENCE_DATE"])
            lon, lat = float(row["LONGITUDE"]), float(row["LATITUDE"])
        except (KeyError, ValueError, TypeError):
            continue
        road, authority = row.get("ROAD_ROUTE_NM", "").strip(), row.get("INSTITUTION_NM", "").strip()
        if not (today - timedelta(days=183) <= survey <= today and road and authority and 124 <= lon <= 132 and 32 <= lat <= 40):
            continue
        records.add(("unprotected_left", road, lon, lat, "both", authority, survey.isoformat(),
                     f"{PORTAL}/data/{PUBLIC_ID}/standard.do"))
    return sorted(records)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    records = verified_signs(download(), date.today())
    if not records:
        parser.exit(1, "No qualifying records in the official snapshot.\n")
    with args.output.open("w", encoding="utf-8", newline="") as file:
        writer = csv.writer(file, lineterminator="\n")
        writer.writerow(FIELDS)
        writer.writerows(records)
    print(f"{len(records)} qualifying bidirectional notices")
