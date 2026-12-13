"""Genuine multi-sheet Excel (.xlsx) report generator using openpyxl."""

from __future__ import annotations

import datetime as dt
import io
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

EXCEL_CELL_LIMIT = 32767
EXCEL_SAFE_SLICE = 31500
_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def _safe_excel_text(value: Any) -> Any:
    """Neutralizes spreadsheet formula injection (DDE/macro formulas) in untrusted text cells."""
    if not isinstance(value, str) or not value:
        return value
    if value[0] in _FORMULA_PREFIXES:
        return "'" + value
    return value


def _is_safe_http_url(value: Any) -> bool:
    return (
        isinstance(value, str)
        and value.startswith(("http://", "https://"))
        and not any(ch in value for ch in ("\r", "\n", "\x00"))
    )

JOB_HEADERS = [
    "Job ID",
    "Job Title",
    "Company",
    "Date of Posting",
    "Date to Apply",
    "HR Contact Details",
    "HR LinkedIn Profile",
    "HR Email",
    "HR Verification Status",
    "Remote / Location",
    "Employment Type",
    "Fresher Friendly",
    "Source",
    "Apply / Source URL",
    "AI Summary",
    "Full Job Description",
    "Role Category",
]

ARCHIVE_HEADERS = [
    "Archive Ref",
    "Job ID",
    "Job Title",
    "Company",
    "Source URL",
    "Description Length",
    "Full Original Job Description",
]


def build_excel_workbook(captures: list[dict[str, Any]]) -> bytes:
    """
    Generates a formatted .xlsx workbook containing:
    - Job Opportunities (with Date of Posting, Date to Apply, HR Contact/LinkedIn/Email, Full Description)
    - Job Description Archive (safe overflow & full verbatim text reference)
    - Summary (totals and run timestamp)
    """
    wb = Workbook()
    ws = wb.active
    ws.title = "Job Opportunities"
    ws.freeze_panes = "A2"

    header_fill = PatternFill(start_color="F472B6", end_color="F472B6", fill_type="solid")
    header_font = Font(bold=True, color="FFFFFF", size=11)
    link_font = Font(color="1D4ED8", underline="single", size=10)
    wrap_top = Alignment(wrap_text=True, vertical="top")

    status_fills = {
        "VERIFIED": PatternFill(start_color="D1FAE5", end_color="D1FAE5", fill_type="solid"),
        "UNVERIFIED": PatternFill(start_color="FEF3C7", end_color="FEF3C7", fill_type="solid"),
        "NOT_AVAILABLE": PatternFill(start_color="F3F4F6", end_color="F3F4F6", fill_type="solid"),
    }

    ws.append(JOB_HEADERS)
    for col_idx in range(1, len(JOB_HEADERS) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(wrap_text=True, vertical="center")
    ws.row_dimensions[1].height = 24

    ws_archive = wb.create_sheet("Job Description Archive")
    ws_archive.freeze_panes = "A2"
    ws_archive.append(ARCHIVE_HEADERS)
    for col_idx in range(1, len(ARCHIVE_HEADERS) + 1):
        cell = ws_archive.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font

    fresher_count = 0
    hr_available_count = 0

    for row_idx, item in enumerate(captures, start=2):
        s = item.get("structured") or {}
        hints = item.get("hints") or {}
        title = item.get("title") or s.get("title") or "unavailable"
        company = item.get("company") or s.get("company") or "unavailable"
        date_posted = item.get("date_posted") or "unavailable"
        apply_by = item.get("apply_by_date") or "unavailable"
        hr_name = item.get("hr_contact_name") or "unavailable"
        hr_linkedin = item.get("hr_linkedin_url") or "unavailable"
        hr_email = item.get("hr_email") or "unavailable"
        hr_status = item.get("hr_verification_status") or "NOT_AVAILABLE"

        loc = s.get("location") or "unavailable"
        remote = s.get("remote") or "unknown"
        remote_loc = f"{loc} (Remote: {remote})" if remote != "unknown" else loc
        emp_type = s.get("employment_type") or "unavailable"
        fresher = s.get("fresher_accepted") or ("yes" if hints.get("fresher_mentioned") else "unknown")
        if fresher == "yes":
            fresher_count += 1
        if hr_email != "unavailable" or hr_linkedin != "unavailable" or hr_name != "unavailable":
            hr_available_count += 1

        apply_url = item.get("apply_url") or item.get("url") or "unavailable"
        summary = s.get("summary") or "unavailable"
        full_desc = item.get("full_text") or "unavailable"
        archive_ref = f"ARC_{item.get('id', row_idx)}"

        if len(full_desc) > EXCEL_CELL_LIMIT:
            cell_desc = f"{full_desc[:EXCEL_SAFE_SLICE]}\n\n[TRUNCATED AT 32,767 CHAR EXCEL LIMIT — SEE {archive_ref}]"
        else:
            cell_desc = full_desc

        row_values = [
            item.get("id", ""),
            _safe_excel_text(title),
            _safe_excel_text(company),
            _safe_excel_text(date_posted),
            _safe_excel_text(apply_by),
            _safe_excel_text(hr_name),
            _safe_excel_text(hr_linkedin),
            _safe_excel_text(hr_email),
            _safe_excel_text(hr_status),
            _safe_excel_text(remote_loc),
            _safe_excel_text(emp_type),
            _safe_excel_text(fresher),
            _safe_excel_text(item.get("source_id") or "user_capture"),
            _safe_excel_text(apply_url),
            _safe_excel_text(summary),
            _safe_excel_text(cell_desc),
            _safe_excel_text(item.get("role_category") or "Other"),
        ]
        ws.append(row_values)

        for col_idx in range(1, len(JOB_HEADERS) + 1):
            ws.cell(row=row_idx, column=col_idx).alignment = wrap_top

        # Hyperlink HR LinkedIn (col 7) & Apply URL (col 14)
        if _is_safe_http_url(hr_linkedin):
            li_cell = ws.cell(row=row_idx, column=7)
            li_cell.hyperlink = hr_linkedin
            li_cell.font = link_font
        if _is_safe_http_url(apply_url):
            url_cell = ws.cell(row=row_idx, column=14)
            url_cell.hyperlink = apply_url
            url_cell.font = link_font

        st_cell = ws.cell(row=row_idx, column=9)
        if hr_status in status_fills:
            st_cell.fill = status_fills[hr_status]

        ws_archive.append([
            archive_ref,
            item.get("id", ""),
            _safe_excel_text(title),
            _safe_excel_text(company),
            _safe_excel_text(apply_url),
            len(full_desc),
            _safe_excel_text(full_desc[:EXCEL_CELL_LIMIT]),
        ])

    max_row = max(1, len(captures) + 1)
    ws.auto_filter.ref = f"A1:{get_column_letter(len(JOB_HEADERS))}{max_row}"
    ws_archive.auto_filter.ref = f"A1:{get_column_letter(len(ARCHIVE_HEADERS))}{max_row}"

    widths = [10, 28, 20, 15, 15, 24, 30, 26, 20, 22, 16, 15, 14, 32, 36, 52, 16]
    for idx, width in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(idx)].width = width
    for idx, width in enumerate([14, 10, 28, 20, 32, 18, 70], start=1):
        ws_archive.column_dimensions[get_column_letter(idx)].width = width

    ws_sum = wb.create_sheet("Summary")
    ws_sum.freeze_panes = "A2"
    ws_sum.append(["Metric", "Value"])
    for col_idx in (1, 2):
        ws_sum.cell(row=1, column=col_idx).fill = header_fill
        ws_sum.cell(row=1, column=col_idx).font = header_font
    ws_sum.append(["Generated At (UTC)", dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")])
    ws_sum.append(["Total Opportunities", len(captures)])
    ws_sum.append(["Fresher-Friendly Roles", fresher_count])
    ws_sum.append(["Listings With Public HR Contact/LinkedIn", hr_available_count])
    ws_sum.column_dimensions["A"].width = 36
    ws_sum.column_dimensions["B"].width = 28

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
