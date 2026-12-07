"""Match the police fee directory to public store locations and reviewed campus points.

Reviewed parcel points are inside the land parcel for the verified training address
(MOLIT parcel polygons in EPSG:5179, converted to WGS84). They mark the campus
for map selection and do not identify a vehicle entrance.
"""

import argparse
import csv
from collections import defaultdict
import hashlib
import io
import json
from pathlib import Path
import re
import unicodedata
import zipfile

SOURCE = "https://www.data.go.kr/data/15083033/fileData.do"
CAMPUS_SNAPSHOT = Path(__file__).with_name("academy-campus-locations.json")
ADDRESS = re.compile(r"(\S+(?:로|길))\s*(\d+)(?:-(\d+))?(?=\s|,|\(|$)")
DRIVING_ACADEMY = "P10623"
# Current police district codes and the legacy Gwangju/Jeonnam codes in the store file.
PROVINCES = {"29": "12", "46": "12", "42": "51", "45": "52"}
# Changes and autonomous districts with a different prefix from the police directory.
DISTRICTS = {"28170": "28177", "47720": "27720"}
HAN = re.compile(r"[^0-9a-z가-힣]")


def normalize(value):
    return HAN.sub("", unicodedata.normalize("NFC", value).lower())


def school_key(name):
    name = re.sub(r"^\([^)]*\)", "", name.strip())
    return normalize(re.sub(r"(?:자동차|운전면허|운전|전문|학원|일반)", "", name))


def address_key(address):
    address = re.sub(r"([로길])\s+(\d+번길)", r"\1\2", address)
    match = ADDRESS.search(address)
    if not match:
        return None
    road, number, part = match.groups()
    return normalize(road), int(number), int(part or 0)


def district(code):
    code = DISTRICTS.get(code, code)
    return PROVINCES.get(code[:2], code[:2]) + code[2:]


def sha(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def same_district(police_code, store_code, address, store_address):
    if district(store_code) == police_code:
        return True
    # Non-autonomous wards are represented by their parent city in the fee file.
    if police_code.endswith("0") and district(store_code)[:4] == police_code[:4]:
        return True
    # Administrative code transitions can leave the city name unchanged.
    a = set(re.findall(r"\S+[시군구](?=\s)", address))
    b = set(re.findall(r"\S+[시군구](?=\s)", store_address))
    return district(store_code)[:2] == police_code[:2] and bool(a & b)


def coordinate(row):
    try:
        lon, lat = float(row["경도"]), float(row["위도"])
    except ValueError:
        return None
    return (
        (round(lon, 6), round(lat, 6))
        if 124 <= lon <= 132 and 33 <= lat <= 39
        else None
    )


def match_locations(directory, archive):
    wanted = defaultdict(list)
    by_road_school = defaultdict(list)
    observations = defaultdict(set)
    named_neighbors = defaultdict(set)
    for number, code, name, addr, *_ in directory["schools"]:
        if key := address_key(addr):
            record = f"{code}-{number}", code, name, addr
            wanted[key].append(record)
            if len(school_key(name)) >= 2:
                by_road_school[key[0], school_key(name)].append((*record, key[1]))

    with zipfile.ZipFile(archive) as zip_file:
        for member in zip_file.namelist():
            if not member.endswith(".csv"):
                continue
            with (
                zip_file.open(member) as raw,
                io.TextIOWrapper(raw, encoding="utf-8-sig", newline="") as file,
            ):
                for row in csv.DictReader(file):
                    road = row["도로명"].rsplit(" ", 1)[-1]
                    number = row["건물본번지"]
                    if not road or not number.isdecimal():
                        continue
                    part = row["건물부번지"]
                    key = (
                        normalize(road),
                        int(number),
                        int(part) if part.isdecimal() else 0,
                    )
                    if row["상권업종소분류코드"] == DRIVING_ACADEMY:
                        named = by_road_school.get(
                            (key[0], school_key(row["상호명"])), ()
                        )
                        for id_, code, _, addr, building in named:
                            if abs(building - key[1]) <= 15 and same_district(
                                code, row["시군구코드"], addr, row["도로명주소"]
                            ):
                                if point := coordinate(row):
                                    named_neighbors[id_].add(point)
                    for id_, code, name, addr in wanted.get(key, ()):
                        if not same_district(
                            code, row["시군구코드"], addr, row["도로명주소"]
                        ):
                            continue
                        if point := coordinate(row):
                            school = row["상권업종소분류코드"] == DRIVING_ACADEMY
                            named = normalize(name.replace("(주)", "")) in normalize(
                                row["상호명"]
                            )
                            observations[id_].add((school and named, *point))
    locations = {}
    for id_, observed in observations.items():
        coordinates = [(lon, lat) for _, lon, lat in observed]
        named = [(lon, lat) for exact, lon, lat in observed if exact]
        candidates = sorted(set(named or coordinates))
        # When the same building is associated with multiple points, accept only a tight cluster.
        lon, lat = zip(*candidates)
        if max(lon) - min(lon) <= 0.00045 and max(lat) - min(lat) <= 0.00035:
            locations[id_] = candidates[len(candidates) // 2]
    for id_, points in named_neighbors.items():
        # Training grounds sometimes use a separate adjacent building number.
        # Only accept a unique business whose academy name, street and district match.
        if id_ not in locations and len(points) == 1:
            locations[id_] = next(iter(points))
    return dict(sorted(locations.items()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, required=True)
    parser.add_argument("--store-zip", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    directory = json.loads(args.directory.read_text(encoding="utf-8"))
    locations = match_locations(directory, args.store_zip)
    store_hash = sha(args.store_zip)
    reviewed = json.loads(CAMPUS_SNAPSHOT.read_text(encoding="utf-8"))
    addresses = {}
    # Police serial numbers and conflicting store records can change between releases.
    if (reviewed["feeSha256"], reviewed["storeSha256"]) == (
        directory["source"]["feeSha256"],
        store_hash,
    ):
        schools = {
            f"{code}-{serial}": name for serial, code, name, *_ in directory["schools"]
        }
        for id_, row in reviewed["schools"].items():
            lon, lat = row["location"]
            if schools.get(id_) != row["name"] or not (124 <= lon <= 132 and 33 <= lat <= 39):
                raise ValueError(f"Invalid reviewed academy location: {id_}")
            locations[id_] = (lon, lat)
            if "campusAddress" in row:
                addresses[id_] = row["campusAddress"]
    data = {
        "source": {
            "storeDataset": SOURCE,
            "storeSha256": store_hash,
            "feeSha256": directory["source"]["feeSha256"],
        },
        "locations": dict(sorted(locations.items())),
        "campusAddresses": dict(sorted(addresses.items())),
    }
    args.output.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"Address matches: {len(locations)}/{len(directory['schools'])}")


if __name__ == "__main__":
    main()
