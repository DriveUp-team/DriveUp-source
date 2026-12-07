"""Source qualification only; these tiny fixtures are synthetic, not road data."""
import csv
import importlib.util
from pathlib import Path

import pytest


spec = importlib.util.spec_from_file_location(
    "seoul_lane_audit", Path(__file__).resolve().parents[2] / "scripts/audit_seoul_lane_data.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def fixture(tmp_path):
    tables = {
        "crossroads": [{"ITST_ID": "7"}],
        "lanes": [
            {"ITST_ID": "7", "LANE_ID": "25", "LANE_PERM_MUVR_CN": "maneuverLeftAllowed"},
            {"ITST_ID": "7", "LANE_ID": "40", "LANE_PERM_MUVR_CN": "maneuverStraightAllowed"},
        ],
        "connections": [{"ITST_ID": "7", "LANE_ID": "25", "LANE_CNNC_ID": "40",
                         "SIGNL_PERM_MUVR_NM": "maneuverLeftAllowed"}],
        "nodes": [
            {"ITST_ID": "7", "LANE_ID": lane, "NODE_ORDR": str(order),
             "OFST_XAXS_CRDNT": "0", "OFST_YAXS_CRDNT": str(order)}
            for lane in ["25", "40"] for order in [1, 2]
        ],
    }

    def write():
        for kind, (name, fields) in module.FILES.items():
            with (tmp_path / name).open("w", encoding="utf-8-sig", newline="") as stream:
                writer = csv.DictWriter(stream, fieldnames=sorted(fields))
                writer.writeheader()
                for row in tables[kind]:
                    writer.writerow({**dict.fromkeys(fields, ""), "REG_DT": "2026-10-20", **row})
    return tables, write


def test_exact_movements_and_ambiguous_values():
    assert module.movements("maneuverStraightAllowedmaneuverLeftAllowed") == {"straight", "left"}
    assert module.movements("maneuverStraightAllowed, maneuverRightAllowed") == {"straight", "right"}
    for value in ["", "maneuverStraightAllowedd", "maneuverLeftAllowedUNKNOWN", "notLeft"]:
        assert module.movements(value) is None


def test_integral_csv_numbers_are_exact_and_fractional_values_rejected():
    assert module.integer("25.0") == 25
    assert module.integer("-100.00") == -100
    for value in ["25.1", "nan", "1e2", "", " 25"]:
        with pytest.raises(ValueError):
            module.integer(value)


def test_identifier_is_not_lane_number_and_source_never_enables_tts(tmp_path):
    tables, write = fixture(tmp_path)
    for row in tables["lanes"]:
        row["LANE_ID"] += ".0"
    write()
    before = {p.name: p.read_bytes() for p in tmp_path.iterdir()}
    report = module.audit(tmp_path)
    assert report["quality"]["structural_left_source_candidates"] == 1
    assert report["lane_tts_ready"] is False
    assert "physical_lane_numbering" in report["unverified_gates"]
    assert "lane_numbers" not in str(report)
    assert before == {p.name: p.read_bytes() for p in tmp_path.iterdir()}


@pytest.mark.parametrize("defect", ["missing_target", "conflict", "duplicate_lane", "invalid_node", "gap_node"])
def test_incomplete_or_conflicting_link_is_not_candidate(tmp_path, defect):
    tables, write = fixture(tmp_path)
    if defect == "missing_target":
        tables["connections"][0]["LANE_CNNC_ID"] = "99"
    elif defect == "conflict":
        tables["lanes"][0]["LANE_PERM_MUVR_CN"] = "maneuverStraightAllowed"
    elif defect == "duplicate_lane":
        tables["lanes"].append(dict(tables["lanes"][0]))
    elif defect == "invalid_node":
        tables["nodes"].append({**tables["nodes"][0], "NODE_ORDR": "invalid"})
    else:
        tables["nodes"][1]["NODE_ORDR"] = "3"
    write()
    assert module.audit(tmp_path)["quality"]["structural_left_source_candidates"] == 0


def test_missing_columns_fail_without_dumping_source(tmp_path):
    name = module.FILES["crossroads"][0]
    (tmp_path / name).write_text("wrong\nprivate-value\n", encoding="utf-8")
    with pytest.raises(ValueError, match="required columns missing") as error:
        module.audit(tmp_path)
    assert "private-value" not in str(error.value)
