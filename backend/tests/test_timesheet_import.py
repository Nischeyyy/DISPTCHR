import io
import sys
from datetime import date, datetime
from pathlib import Path

import openpyxl
import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from timesheet_import import parse_workbook


def workbook(rows):
    output = io.BytesIO()
    wb = openpyxl.Workbook()
    wb.active.title = "Sheet1"
    tab = wb.create_sheet("Main Sheet")
    tab.append(["NAMES", "lic", "date", "Project", "Position", "Actual_Start", "Actual_End", "total hours"])
    for row in rows:
        tab.append(row)
    tab["B2"].number_format = "00000000"
    wb.save(output)
    return output.getvalue()


def test_master_inclusive_period_and_licences():
    data = workbook([
        ["Smith {2} 00123456", 123456, datetime(2030, 1, 1), "Site", "Desk", "", "", 8.25],
        ["Smith", "00123456", "2030-01-14", "West", "Desk", "", "", "7.50"],
        ["Smith", "00123456", "2030/01/15", "Site", "Desk", "", "", 1],
    ])
    result = parse_workbook(data, ".xlsx", date(2030, 1, 1), date(2030, 1, 14))
    assert result["outside_period"] == 1 and not result["issues"]
    guard, = result["guards"]
    assert guard["lic_number"] == "00123456" and guard["guard_name"] == "Smith"
    assert guard["total_hours"] == 15.75 and guard["source_rows"] == [2, 3]


def test_ambiguous_and_invalid_rows_are_not_paid():
    row = ["Lee", "01234567", "2030-02-01", "West", "Desk", "09:00", "17:00", 8]
    problems = [row, [*row[:5], "9:00 AM", "17:00:00", 8], ["Lee", "01234567", "02/03/2030", *row[3:]],
                ["Lee 22222222", *row[1:]], ["Other", *row[1:5], "10:00", "18:00", 8]]
    problems += [[*row[:7], v] for v in ("NaN", -1, "8h", 0, 25, None, "=4+4", 1.005)]
    result = parse_workbook(workbook(problems), ".xlsx")
    assert result["guards"][0]["total_hours"] == 8
    assert [i["row"] for i in result["issues"]] == list(range(3, len(problems) + 2))
    assert "duplicate" in result["issues"][0]["reason"]


@pytest.mark.parametrize("extension", [".xls", ".xlsx", ".csv"])
def test_unreadable_workbook_does_not_leak_details(extension):
    with pytest.raises(HTTPException) as exc:
        parse_workbook(b"private contents", extension)
    assert exc.value.status_code == 422 and "private" not in exc.value.detail
