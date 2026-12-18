"""Read the company master without evaluating formulas or fetching linked workbooks."""
import hashlib
import io
import json
import re
import zipfile
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation

import openpyxl
import xlrd
from fastapi import HTTPException

MAX_ROWS = 50_000
HEADERS = {
    0: {"names", "name", "guard", "guardname", "employee", "employeename"},
    1: {"lic", "licence", "license", "licencenumber", "licensenumber", "licnumber"},
    2: {"date", "shiftdate", "workdate"},
    3: {"project", "site", "projectname", "sitename"},
    7: {"totalhours", "hours", "hoursworked"},
}


def choose_sheet(names):
    if len(names) == 1:
        return names[0]
    for title in ("main sheet", "sheet1"):
        for name in names:
            if name.strip().lower() == title:
                return name
    raise HTTPException(422, "Choose one worksheet or name the timesheet tab Main Sheet.")


def rows(data, extension):
    stream = io.BytesIO(data)
    if extension == ".xlsx":
        with zipfile.ZipFile(stream) as archive:
            files = archive.infolist()
            if len(files) > 2000 or sum(f.file_size for f in files) > 48 * 1024 * 1024:
                raise HTTPException(413, "Workbook too large after expansion. Split it into smaller workbooks.")
        stream.seek(0)
        book = openpyxl.load_workbook(stream, read_only=True, data_only=True, keep_links=False)
        try:
            sheet = book[choose_sheet(book.sheetnames)]
            if sheet.max_row and sheet.max_row > MAX_ROWS + 1:
                raise HTTPException(413, "Limit each workbook to 50,000 shift rows.")
            # Ignore incorrect saved worksheet dimensions when streaming.
            sheet.reset_dimensions()
            for cells in sheet.iter_rows(min_row=1, min_col=1, max_col=8):
                values = [c.value for c in cells]
                licence = cells[1]
                if isinstance(licence.value, int) and re.fullmatch("0{2,80}", licence.number_format or ""):
                    values[1] = str(licence.value).zfill(len(licence.number_format))
                yield values
        finally:
            book.close()
    elif extension == ".xls":
        book = xlrd.open_workbook(file_contents=data, on_demand=True, formatting_info=True, logfile=io.StringIO())
        try:
            sheet = book.sheet_by_name(choose_sheet(book.sheet_names()))
            for row in range(sheet.nrows):
                values = [None] * 8
                for column in range(min(sheet.ncols, 8)):
                    cell = sheet.cell(row, column)
                    value = cell.value
                    if cell.ctype == xlrd.XL_CELL_DATE:
                        dt = xlrd.xldate_as_datetime(value, book.datemode)
                        value = dt.time() if value < 1 else dt
                    elif cell.ctype in (xlrd.XL_CELL_ERROR, xlrd.XL_CELL_BOOLEAN):
                        value = None
                    elif column == 1 and cell.ctype == xlrd.XL_CELL_NUMBER and value.is_integer():
                        fmt = book.format_map[book.xf_list[cell.xf_index].format_key].format_str
                        if re.fullmatch("0{2,80}", fmt):
                            value = str(int(value)).zfill(len(fmt))
                    values[column] = value
                yield values
        finally:
            book.release_resources()
    else:
        raise HTTPException(422, "Upload an Excel .xlsx or .xls workbook.")


def text(value):
    return " ".join(str(value).split()) if value is not None else ""


def time_key(value):
    """Compare Excel clock values and equivalent 12- or 24-hour text."""
    if isinstance(value, datetime):
        value = value.time()
    if isinstance(value, time):
        return value.isoformat(timespec="seconds")
    raw = text(value).upper()
    if raw:
        for pattern in ("%H:%M", "%H:%M:%S", "%I:%M %p", "%I:%M:%S %p"):
            try:
                return datetime.strptime(raw, pattern).time().isoformat()
            except ValueError:
                continue
    return raw


def shift_date(value):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    raw = text(value).replace("/", "-")
    if re.fullmatch(r"\d{4}-\d\d-\d\d", raw):
        try:
            return date.fromisoformat(raw)
        except ValueError:
            pass
    raise ValueError("Missing or invalid date. Use an Excel date or YYYY-MM-DD.")


def shift_hours(value):
    if isinstance(value, time):
        value = timedelta(hours=value.hour, minutes=value.minute, seconds=value.second)
    if isinstance(value, timedelta):
        value = value.total_seconds() / 3600
    try:
        hours = Decimal(text(value))
        if hours.is_finite() and 0 < hours <= 24 and hours == hours.quantize(Decimal("0.01")):
            return hours
    except InvalidOperation:
        pass
    raise ValueError("Enter positive hours up to 24 with at most two decimals. Recalculate formulas in Excel.")


def employee(raw_name, raw_lic):
    name = re.sub(r"\s*\{\d+\}", "", text(raw_name)).strip()
    suffix = re.search(r"\s+(\d{7,10})$", name)
    if isinstance(raw_lic, float) and raw_lic.is_integer():
        raw_lic = int(raw_lic)
    lic = text(raw_lic) or (suffix[1] if suffix else "")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 -]{0,79}", lic):
        raise ValueError("Missing or invalid licence. Use text for leading zeroes.")
    if suffix:
        if suffix[1] != lic:
            raise ValueError("Licence in the name differs from the licence column.")
        name = name[:suffix.start()].strip()
    if not name or len(name) > 200:
        raise ValueError("Missing or invalid guard name.")
    return name, lic


def parse_workbook(data, extension, first=None, last=None):
    iterator = rows(data, extension)
    try:
        header = next(iterator, [])
        if not header or any(re.sub("[^a-z]", "", text(header[i]).lower()) not in aliases
                             for i, aliases in HEADERS.items()):
            raise HTTPException(422, "Expected columns A–D: Name, Licence, Date, Project. Column H must be Hours.")
        return summarize(iterator, first, last)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(422, "Cannot read this Excel workbook. Check the format and remove password protection.") from exc
    finally:
        iterator.close()


def summarize(iterator, first, last):
    guards, seen, issues = {}, {}, []
    daily = defaultdict(Decimal)
    outside = 0
    for index, row in enumerate(iterator, 2):
        if index > MAX_ROWS + 1:
            raise HTTPException(413, "Limit each workbook to 50,000 shift rows.")
        if not any(text(value) for value in row):
            continue
        try:
            day = shift_date(row[2])
            if (first and day < first) or (last and day > last):
                outside += 1
                continue
            name, lic = employee(row[0], row[1])
            hours = shift_hours(row[7])
            project, position = map(text, row[3:5])
            start, end = map(time_key, row[5:7])
            if len(project) > 200:
                raise ValueError("Project exceeds 200 characters.")
            key = [lic.casefold(), day.isoformat(), project.casefold(), position.casefold(), start, end]
            if not start and not end:
                key.append(str(hours.quantize(Decimal("0.01"))))
            digest = hashlib.sha256(json.dumps(key).encode()).hexdigest()
            if digest in seen:
                raise ValueError(f"Possible duplicate of row {seen[digest]}. Check the shift times.")
            group = guards.setdefault(lic, {
                "lic_number": lic, "guard_name": name, "projects": [], "total_hours": Decimal(0),
                "shift_dates": [], "source_rows": [], "shift_keys": [],
            })
            if name.casefold() != group["guard_name"].casefold():
                raise ValueError("The same licence has different names. Check the employee.")
            if daily[lic, day] + hours > 24:
                raise ValueError("This guard would exceed 24 hours on the same date.")
            if group["total_hours"] + hours > 1000 or len(group["source_rows"]) >= 1000:
                raise HTTPException(413, "Choose a shorter pay period. A guard exceeds 1,000 hours or shifts.")
            daily[lic, day] += hours
            seen[digest] = index
            group["total_hours"] += hours
            group["shift_dates"].append(day.isoformat())
            group["source_rows"].append(index)
            group["shift_keys"].append(digest)
            if project and project not in group["projects"] and len(group["projects"]) < 5:
                group["projects"].append(project)
        except ValueError as exc:
            issues.append({"row": index, "reason": str(exc)})
    for group in guards.values():
        dates = group["shift_dates"]
        group.update(total_hours=float(group["total_hours"]), shift_count=len(dates),
                     period_start=first.isoformat() if first else min(dates),
                     period_end=last.isoformat() if last else max(dates))
    return {"guards": sorted(guards.values(), key=lambda g: g["guard_name"].casefold()),
            "issues": issues, "outside_period": outside}
