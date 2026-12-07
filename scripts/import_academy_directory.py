"""Import the police fee workbook and MOIS legal district ZIP into the app directory.

Usage: uv run --no-project --with openpyxl python scripts/import_academy_directory.py FEES.xlsx DISTRICTS.zip
"""
import argparse
import hashlib
import json
import re
from pathlib import Path
from zipfile import ZipFile

from openpyxl import load_workbook

POLICE_NOTICE = "https://www.police.go.kr/user/bbs/BD_selectBbs.do?q_bbsCode=1025&q_bbscttSn=20261028172615843"
DISTRICT_SOURCE = "https://www.code.go.kr/stdcode/regCodeL.do"
FEES_2026_Q3_SHA256 = "f657c354328f5374cdef66185c2615d5dd8d1a3c8c4d652fdde9f8344b718999"
PROVINCE_ALIASES = {
    "서울특별시": ("서울",),
    "인천광역시": ("인천",),
    "부산광역시": ("부산",),
    "대구광역시": ("대구",),
    "대전광역시": ("대전",),
    "울산광역시": ("울산",),
    "경기도": ("경기",),
    "강원특별자치도": ("강원", "강원도"),
    "충청북도": ("충북",),
    "충청남도": ("충남",),
    "전북특별자치도": ("전북", "전라북도"),
    "전남광주통합특별시": ("전남", "전라남도", "광주광역시", "광주"),
    "경상북도": ("경북",),
    "경상남도": ("경남",),
    "제주특별자치도": ("제주", "제주자치도", "제주도"),
    "세종특별자치시": ("세종", "세종시"),
}
PROVINCE_BY_ALIAS = {
    alias: province
    for province, aliases in PROVINCE_ALIASES.items()
    for alias in (province, *aliases)
}
LEGACY_DISTRICTS = {
    ("경기도", "여주군"): "여주시",
    ("충청북도", "청원군"): "청주시",
}


def read_regions(path):
    with ZipFile(path) as archive:
        records = archive.read(archive.namelist()[0]).decode("cp949").splitlines()[1:]
    regions = {}
    for record in records:
        code, name, status = record.split("\t")
        if status != "존재" or not re.fullmatch(r"[0-9]{5}00000", code):
            continue
        words = name.split()
        if len(words) <= 2:
            regions[code[:5]] = name
    return regions


def resolve_region(address, districts):
    raw = address.split()
    province = PROVINCE_BY_ALIAS.get(raw[0])
    if province == "세종특별자치시":
        return "36110"
    # Some police addresses start with a municipality, without the province.
    district = raw[1] if province else raw[0]
    district = LEGACY_DISTRICTS.get((province, district), district)
    matched = [
        code for (parent, name), code in districts.items()
        if (not province or parent == province)
        and (district == name or (len(district) >= 2 and district == re.sub(r"[시군구]$", "", name)))
    ]
    if len(matched) == 1:
        return matched[0]
    return None


def amount(raw):
    if type(raw) is int and raw > 0:
        return raw
    if isinstance(raw, str) and re.fullmatch(r"[1-9]\d*(?:,\d{3})*", raw.strip()):
        return int(raw.strip().replace(",", ""))
    return None


def read_schools(fees_file, regions):
    districts = {
        tuple(name.split()): code for code, name in regions.items() if " " in name
    }
    workbook = load_workbook(fees_file, read_only=True, data_only=True)
    # The sheet named '전국' is an old template. '전 국' is the current nationwide summary.
    sheet = workbook["전 국"]
    heading = str(sheet["A1"].value)
    period = re.match(r"^(\d{4})년\s*(\d+)\s*~\s*(\d+)월", heading)
    if not period or tuple(c.value for c in sheet["P4:R4"][0]) != ("1수", "1자", "2자"):
        raise ValueError("Unexpected fee period or course headers")
    unresolved = []
    schools = []
    seen = set()
    for row in sheet.iter_rows(min_row=5, max_col=18, values_only=True):
        serial, name, contact, address = row[:4]
        if not str(serial).strip().isdigit() or not name or not address:
            continue
        serial = int(serial)
        if serial in seen:
            raise ValueError(f"Duplicate academy serial {serial}")
        seen.add(serial)
        address = " ".join(str(address).split())
        region = resolve_region(address, districts)
        if not region:
            unresolved.append((serial, address))
            continue
        fees = [amount(raw) for raw in (row[17], row[16], row[15])]
        schools.append([serial, region, " ".join(str(name).split()), address,
                        " ".join(str(contact or "").split()), *fees])
    if unresolved:
        raise ValueError(f"Unmatched police addresses: {unresolved}")
    return period.groups(), schools


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fees_file", type=Path)
    parser.add_argument("district_file", type=Path)
    args = parser.parse_args()

    regions = read_regions(args.district_file)
    (year, first, last), schools = read_schools(args.fees_file, regions)
    fee_hash = hashlib.sha256(args.fees_file.read_bytes()).hexdigest()
    if fee_hash == FEES_2026_Q3_SHA256:
        # The national summary repeats the same Pyeongtaek Samsung location with
        # a conflicting price and the same phone as its neighboring Yongin row.
        # Keep the Pyeongtaek record matching the school's address/contact.
        # https://www.ssdrv.com/page/page1
        schools = [school for school in schools if school[0] != 77]
        for school in schools:
            if school[0] == 76:
                # The official school site confirms the Yongin address and number.
                # https://sssdrive.co.kr/theme/response/company_03.php
                school[4] = "1644-7088"
    assert schools and regions
    meta = {
        "year": int(year),
        "firstMonth": int(first),
        "lastMonth": int(last),
        "feeSource": POLICE_NOTICE,
        "feeSha256": fee_hash,
        "districtSource": DISTRICT_SOURCE,
        "districtSha256": hashlib.sha256(args.district_file.read_bytes()).hexdigest(),
    }
    output = Path(__file__).resolve().parents[1] / "frontend/src/components/academy-directory.json"
    def line(value):
        return json.dumps(value, ensure_ascii=False)
    output.write_text(
        '{\n  "source": '+line(meta)+',\n  "regions": [\n    '
        + ',\n    '.join(line(item) for item in regions.items())
        + '\n  ],\n  "schools": [\n    '
        + ',\n    '.join(line(item) for item in schools)
        + '\n  ]\n}\n',
        encoding="utf-8",
    )
    print(f"{len(schools)} schools, {len(regions)} regions, {year}/{first}–{last}")


if __name__ == "__main__":
    main()
