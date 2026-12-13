"""Transactional email alerting (Resend) and smart Excel report delivery (Email or Webhook)."""

from __future__ import annotations

import base64
import datetime as dt
import logging
import os
from typing import Any
from urllib.parse import urlparse

import httpx

from . import security, store

logger = logging.getLogger("vritthi.alerts")

RESEND_ENDPOINT = "https://api.resend.com/emails"
DEFAULT_FROM = "Vritthi <onboarding@resend.dev>"
XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


async def send(
    subject: str,
    text: str,
    *,
    to_email: str | None = None,
    html: str | None = None,
    attachments: list[dict[str, str]] | None = None,
    idempotency_key: str | None = None,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """
    Sends an alert or report email via Resend (`POST https://api.resend.com/emails`).
    Optional: if RESEND_API_KEY or recipient is unconfigured, logs cleanly and returns not_configured.
    Never raises on network or HTTP errors so alerts cannot break an API request.
    """
    provider = store.get_provider() or {}
    api_key = os.environ.get("RESEND_API_KEY", "").strip()
    recipient = (to_email or provider.get("alert_email") or "").strip()

    if not api_key or not recipient:
        logger.info("Email logged (not configured): %s — %s", subject, security.redact_secrets(text[:200]))
        return {"sent": False, "status": "not_configured", "detail": "RESEND_API_KEY or recipient email not set."}

    if not security.is_valid_email(recipient):
        return {"sent": False, "status": "invalid_destination", "detail": "Invalid recipient email address."}

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "User-Agent": "vritthi/0.4.0",
    }
    safe_idem = security.sanitize_header_value(idempotency_key, max_len=256)
    if safe_idem:
        headers["Idempotency-Key"] = safe_idem

    payload: dict[str, Any] = {
        "from": os.environ.get("ALERT_FROM", DEFAULT_FROM),
        "to": [recipient],
        "subject": subject.replace("\r", " ").replace("\n", " "),
        "text": text,
    }
    if html:
        payload["html"] = html
    if attachments:
        payload["attachments"] = attachments

    try:
        if client is not None:
            resp = await client.post(RESEND_ENDPOINT, headers=headers, json=payload)
        else:
            async with httpx.AsyncClient(timeout=25.0, follow_redirects=False) as local_client:
                resp = await local_client.post(RESEND_ENDPOINT, headers=headers, json=payload)
        if 200 <= resp.status_code < 300:
            body = resp.json() if resp.content else {}
            return {"sent": True, "status": "sent", "id": body.get("id")}
        logger.warning("Resend returned HTTP %s for '%s'", resp.status_code, subject)
        return {"sent": False, "status": "failed", "detail": f"Resend HTTP {resp.status_code}"}
    except Exception as exc:
        safe_err = security.redact_secrets(str(exc))
        logger.warning("Resend email failed (%s): %s", type(exc).__name__, safe_err)
        return {"sent": False, "status": "failed", "detail": safe_err}


async def deliver_report_to_destination(
    *,
    destination: str,
    workbook_bytes: bytes,
    jobs: list[dict[str, Any]],
    idempotency_key: str | None = None,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """
    Smart auto-detect delivery:
    - Email address (contains '@') -> Resend email with Base64 .xlsx attachment
    - HTTP(S) URL -> Webhook JSON POST containing job list + Base64 .xlsx workbook
    """
    dest = (destination or "").strip()
    if not dest:
        return {"sent": False, "delivery_mode": "none", "status": "not_configured", "detail": "No destination configured."}

    today = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d")
    filename = f"vritthi_jobs_{today}.xlsx"
    b64_xlsx = base64.b64encode(workbook_bytes).decode("ascii")

    if "@" in dest and not dest.startswith(("http://", "https://")):
        if not security.is_valid_email(dest):
            return {
                "sent": False,
                "delivery_mode": "invalid",
                "status": "invalid_destination",
                "detail": "Destination email address is malformed.",
            }
        lines = [
            f"Vritthi found {len(jobs)} job listing(s) ({today}).",
            "Attached is your Excel workbook containing job titles, posting dates, apply deadlines, HR contacts/LinkedIn/emails, and full descriptions.",
            "",
        ]
        for j in jobs[:15]:
            s = j.get("structured") or {}
            title = j.get("title") or s.get("title") or "Job"
            comp = j.get("company") or s.get("company") or "unavailable"
            hr_mail = j.get("hr_email") or "unavailable"
            apply_by = j.get("apply_by_date") or "unavailable"
            lines.append(f"- {title} @ {comp} | Apply by: {apply_by} | HR Email: {hr_mail} | {j.get('apply_url') or j.get('url')}")
        res = await send(
            f"Vritthi Job Digest ({len(jobs)} roles) — {today}",
            "\n".join(lines),
            to_email=dest,
            attachments=[{"filename": filename, "content": b64_xlsx, "content_type": XLSX_MIME}],
            idempotency_key=idempotency_key,
            client=client,
        )
        return {"delivery_mode": "email", **res}

    parsed = urlparse(dest)
    if parsed.scheme in ("http", "https") and parsed.hostname:
        allow_local = (
            not security.is_cloud_deployment()
            and os.environ.get("VRITTHI_ALLOW_LOCAL_WEBHOOKS", "").lower() == "true"
        )
        try:
            safe_dest = security.validate_outbound_url(
                dest,
                allow_private_loopback=allow_local,
                resolve_dns=(client is None),
            )
        except ValueError as exc:
            return {"sent": False, "delivery_mode": "webhook", "status": "blocked", "detail": str(exc)}

        payload = {
            "source": "vritthi",
            "version": "0.4.0",
            "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
            "job_count": len(jobs),
            "excel_filename": filename,
            "excel_mime": XLSX_MIME,
            "excel_base64": b64_xlsx,
            "jobs": [
                {
                    "id": j.get("id"),
                    "title": j.get("title") or (j.get("structured") or {}).get("title") or "unavailable",
                    "company": j.get("company") or (j.get("structured") or {}).get("company") or "unavailable",
                    "date_posted": j.get("date_posted") or "unavailable",
                    "apply_by_date": j.get("apply_by_date") or "unavailable",
                    "hr_contact_name": j.get("hr_contact_name") or "unavailable",
                    "hr_linkedin_url": j.get("hr_linkedin_url") or "unavailable",
                    "hr_email": j.get("hr_email") or "unavailable",
                    "hr_verification_status": j.get("hr_verification_status") or "NOT_AVAILABLE",
                    "apply_url": j.get("apply_url") or j.get("url"),
                    "full_text": j.get("full_text") or "",
                }
                for j in jobs
            ],
        }
        headers = {"Content-Type": "application/json", "User-Agent": "vritthi/0.4.0"}
        safe_idem = security.sanitize_header_value(idempotency_key, max_len=256)
        if safe_idem:
            headers["Idempotency-Key"] = safe_idem
        try:
            if client is not None:
                resp = await client.post(safe_dest, headers=headers, json=payload)
            else:
                async with httpx.AsyncClient(timeout=25.0, follow_redirects=False) as local_client:
                    resp = await local_client.post(safe_dest, headers=headers, json=payload)
            if 200 <= resp.status_code < 300:
                return {"sent": True, "delivery_mode": "webhook", "status": "sent", "http_status": resp.status_code}
            return {"sent": False, "delivery_mode": "webhook", "status": "failed", "detail": f"Webhook HTTP {resp.status_code}"}
        except Exception as exc:
            safe_err = security.redact_secrets(str(exc))
            logger.warning("Webhook delivery failed (%s): %s", type(exc).__name__, safe_err)
            return {"sent": False, "delivery_mode": "webhook", "status": "failed", "detail": safe_err}

    return {
        "sent": False,
        "delivery_mode": "invalid",
        "status": "invalid_destination",
        "detail": "Destination must be an email address or an http(s):// webhook link.",
    }
