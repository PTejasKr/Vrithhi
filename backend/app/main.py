"""FastAPI application entrypoint for Vritthi."""

from __future__ import annotations

import datetime as dt
import hashlib
import logging
import os
from contextlib import asynccontextmanager
from typing import Any, Literal
from urllib.parse import urlparse, urlsplit, urlunsplit

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

from . import alerts, connectors, excel_report, extract, ledger, llm, security, store

logger = logging.getLogger("vritthi.api")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    store.init_db()
    tok = os.environ.get("VRITTHI_TOKEN", "").strip()
    if not tok or tok in security.PLACEHOLDER_TOKENS:
        logger.warning("VRITTHI_TOKEN is missing or set to placeholder; protected API endpoints will return 401.")
    yield


app = FastAPI(
    title="Vritthi",
    version="0.4.0",
    description="Set-and-forget job discovery, capture, multi-provider AI structuring, Excel reporting, and budget guard.",
    lifespan=lifespan,
)

app.add_middleware(CORSMiddleware, **security.get_cors_config())


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Cache-Control", "no-store")
    return response


def get_max_capture_bytes() -> int:
    try:
        return max(100_000, int(os.environ.get("MAX_CAPTURE_BYTES", "3000000")))
    except ValueError:
        return 3_000_000


class SetupRequest(BaseModel):
    base_url: str = Field(..., min_length=8, max_length=500)
    chat_model: str = Field(..., min_length=1, max_length=200)
    api_key: str = Field(default="", max_length=500)
    monthly_token_cap: int = Field(default=0, ge=0, le=1_000_000_000)
    alert_email: str | None = Field(default=None, max_length=254)
    adapter_type: Literal["openai_compatible", "anthropic"] = "openai_compatible"
    report_destination: str | None = Field(default=None, max_length=500)
    discovery_config: dict[str, Any] | None = None

    @field_validator("base_url")
    @classmethod
    def validate_http_url(cls, v: str) -> str:
        return security.validate_outbound_url(
            v,
            allow_private_loopback=not security.is_cloud_deployment(),
            resolve_dns=False,
        )

    @field_validator("alert_email")
    @classmethod
    def validate_alert_email(cls, v: str | None) -> str | None:
        if v is None or not v.strip():
            return None
        if not security.is_valid_email(v):
            raise ValueError("alert_email must be a valid email address")
        return v.strip()

    @field_validator("report_destination")
    @classmethod
    def validate_setup_dest(cls, v: str | None) -> str | None:
        return security.validate_report_destination(v)


class DeliverySettingsRequest(BaseModel):
    report_destination: str | None = Field(default=None, max_length=500)
    discovery_config: dict[str, Any] = Field(default_factory=dict)

    @field_validator("report_destination")
    @classmethod
    def validate_delivery_dest(cls, v: str | None) -> str | None:
        return security.validate_report_destination(v)


class CaptureRequest(BaseModel):
    url: str = Field(..., min_length=4, max_length=2048)
    html: str | None = None
    text: str | None = None

    @field_validator("url")
    @classmethod
    def validate_capture_url(cls, v: str) -> str:
        clean = v.strip()
        if any(ch in clean for ch in ("\r", "\n", "\x00")):
            raise ValueError("url contains invalid control characters")
        parsed = urlparse(clean)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            raise ValueError("url must begin with http:// or https://")
        return clean


class DiscoverRunRequest(BaseModel):
    query: str = Field(default="", max_length=120)
    remotive: bool | None = None
    himalayas: bool | None = None
    arbeitnow: bool | None = None
    jobicy: bool | None = None
    hackernews: bool | None = None
    greenhouse_tokens: list[str] = Field(default_factory=list, max_length=15)
    lever_slugs: list[str] = Field(default_factory=list, max_length=15)
    ashby_boards: list[str] = Field(default_factory=list, max_length=15)
    limit_per_source: int = Field(default=8, ge=1, le=25)
    enrich_with_ai: bool = True
    auto_deliver: bool = True
    idempotency_key: str | None = Field(default=None, max_length=200)


class DeliverReportRequest(BaseModel):
    destination: str | None = Field(default=None, max_length=500)
    unsent_only: bool = False

    @field_validator("destination")
    @classmethod
    def validate_deliver_dest(cls, v: str | None) -> str | None:
        return security.validate_report_destination(v)


@app.exception_handler(ledger.BudgetExceeded)
async def budget_handler(_request: Request, exc: ledger.BudgetExceeded) -> JSONResponse:
    return JSONResponse(
        status_code=402,
        content={
            "error": "token_budget_exhausted",
            "detail": str(exc),
            "usage": ledger.usage_summary(),
        },
    )


@app.exception_handler(llm.ProviderAdapterError)
async def provider_handler(_request: Request, exc: llm.ProviderAdapterError) -> JSONResponse:
    return JSONResponse(
        status_code=502,
        content={
            "error": "provider_error",
            "detail": security.redact_secrets(str(exc)),
        },
    )


@app.exception_handler(store.EncryptionKeyMismatchError)
async def key_mismatch_handler(_request: Request, exc: store.EncryptionKeyMismatchError) -> JSONResponse:
    return JSONResponse(
        status_code=500,
        content={"error": "encryption_key_mismatch", "detail": str(exc)},
    )


@app.exception_handler(llm.ProviderNotConfiguredError)
async def config_handler(_request: Request, exc: llm.ProviderNotConfiguredError) -> JSONResponse:
    return JSONResponse(
        status_code=409,
        content={"error": "not_configured", "detail": security.redact_secrets(str(exc))},
    )


_AUTH_DEPS = [Depends(security.enforce_rate_limit), Depends(security.verify_access_token)]


@app.get("/v1/health")
def health() -> dict[str, object]:
    configured = False
    try:
        configured = store.has_configured_llm(store.get_provider())
    except Exception:
        configured = False
    return {
        "ok": True,
        "version": "0.4.0",
        "configured": configured,
        "mode": "ai" if configured else "deterministic",
        "sources_ready": ["remotive", "himalayas", "arbeitnow", "jobicy", "hackernews"],
    }


@app.post("/v1/setup", dependencies=_AUTH_DEPS)
def setup(payload: SetupRequest) -> dict[str, object]:
    store.save_provider(
        base_url=payload.base_url,
        chat_model=payload.chat_model,
        api_key=payload.api_key,
        monthly_token_cap=payload.monthly_token_cap,
        alert_email=payload.alert_email,
        adapter_type=payload.adapter_type,
        report_destination=payload.report_destination,
        discovery_config=payload.discovery_config,
    )
    normalized = store.normalize_base_url(payload.base_url)
    return {
        "saved": True,
        "chat_model": payload.chat_model.strip(),
        "base_url": normalized,
        "adapter_type": payload.adapter_type,
        "monthly_token_cap": payload.monthly_token_cap,
        "report_destination": payload.report_destination,
    }


@app.post("/v1/settings/delivery", dependencies=_AUTH_DEPS)
def save_delivery(payload: DeliverySettingsRequest) -> dict[str, object]:
    store.save_delivery_settings(payload.report_destination, payload.discovery_config)
    return {
        "saved": True,
        "report_destination": payload.report_destination,
        "discovery_config": payload.discovery_config,
    }


@app.post("/v1/setup/test", dependencies=_AUTH_DEPS)
async def setup_test() -> dict[str, object]:
    reply = await llm.test_connection()
    return {"ok": True, "reply": reply.strip()[:40], "usage": ledger.usage_summary()}


@app.get("/v1/usage", dependencies=_AUTH_DEPS)
def usage() -> dict[str, object]:
    summary = ledger.usage_summary()
    provider = store.get_provider() or {}
    summary["llm_configured"] = store.has_configured_llm(provider)
    summary["has_api_key"] = store.has_saved_api_key(provider)
    summary["report_destination"] = provider.get("report_destination")
    summary["discovery_config"] = provider.get("discovery_config") or {}
    summary["last_digest"] = store.get_last_digest_log()
    return summary


@app.post("/v1/alerts/test", dependencies=_AUTH_DEPS)
async def alert_test() -> dict[str, object]:
    return await alerts.send("Vritthi test alert", "Email alerts are configured and reachable.")


@app.post("/v1/capture", dependencies=_AUTH_DEPS)
async def capture(body: CaptureRequest) -> dict[str, object]:
    max_bytes = get_max_capture_bytes()
    html_len = len((body.html or "").encode("utf-8"))
    text_len = len((body.text or "").encode("utf-8"))
    if html_len == 0 and text_len == 0:
        raise HTTPException(status_code=400, detail="send html or text")
    if html_len + text_len > max_bytes:
        raise HTTPException(status_code=413, detail=f"page too large ({max_bytes:,} bytes max)")

    extracted = extract.extract(body.html, body.text, body.url)
    model_slice = extracted.pop("model_input_slice")

    structured = None
    structured_status = "not_applicable"
    structured_error = None
    raw_model_output = None

    if model_slice.strip():
        provider = store.get_provider()
        if store.has_configured_llm(provider):
            llm_res = await llm.extract_structured_with_retry(model_slice)
            structured = llm_res["structured"]
            structured_status = llm_res["structured_status"]
            structured_error = llm_res["structured_error"]
            raw_model_output = llm_res["raw_model_output"]
        else:
            structured = extract.extract_structured_deterministic(
                extracted["page_text"],
                extracted["structured_postings"],
                body.url,
                extracted["hints"],
            )
            structured_status = "deterministic_only"

    resolved_title = (structured or {}).get("title") or (
        extracted["structured_postings"][0].get("title") if extracted["structured_postings"] else None
    )
    role_category = extract.classify_role_category(resolved_title, extracted["page_text"])

    parts = urlsplit(body.url)
    norm_url = urlunsplit((parts.scheme.lower(), parts.netloc.lower(), parts.path, parts.query, ""))
    ext_id = hashlib.sha256(norm_url.encode("utf-8")).hexdigest()[:32]
    deduplicated = store.capture_exists("user_capture", ext_id)

    capture_id = store.save_capture(
        url=body.url,
        method=extracted["method"],
        full_text=extracted["page_text"],
        model_input_limit=extracted["model_input_limit"],
        text_sent_to_model_chars=extracted["text_sent_to_model_chars"],
        structured_postings=extracted["structured_postings"],
        hints=extracted["hints"],
        structured=structured,
        structured_status=structured_status,
        structured_error=structured_error,
        raw_model_output=raw_model_output,
        date_posted=extracted["date_posted"],
        apply_by_date=extracted["apply_by_date"],
        apply_url=body.url,
        hr_contact_name=extracted["hr_contact_name"],
        hr_email=extracted["hr_email"],
        hr_linkedin_url=extracted["hr_linkedin_url"],
        hr_verification_status=extracted["hr_verification_status"],
        role_category=role_category,
        source_id="user_capture",
        external_id=ext_id,
    )

    is_listing = bool(extracted["structured_postings"]) or (
        isinstance(structured, dict) and structured.get("title", "unknown").lower() != "unknown"
    )

    return {
        "capture_id": capture_id,
        "deduplicated": deduplicated,
        "is_listing": is_listing,
        "role_category": role_category,
        **extracted,
        "structured": structured,
        "structured_status": structured_status,
        "structured_error": structured_error,
        "usage": ledger.usage_summary(),
    }


@app.post("/v1/discover/run", dependencies=_AUTH_DEPS)
async def discover_run(body: DiscoverRunRequest) -> dict[str, object]:
    provider = store.get_provider() or {}
    saved_cfg = provider.get("discovery_config") or {}
    effective_cfg = {
        "query": body.query or saved_cfg.get("query", ""),
        "remotive": body.remotive if body.remotive is not None else saved_cfg.get("remotive", True),
        "himalayas": body.himalayas if body.himalayas is not None else saved_cfg.get("himalayas", True),
        "arbeitnow": body.arbeitnow if body.arbeitnow is not None else saved_cfg.get("arbeitnow", True),
        "jobicy": body.jobicy if body.jobicy is not None else saved_cfg.get("jobicy", True),
        "hackernews": body.hackernews if body.hackernews is not None else saved_cfg.get("hackernews", True),
        "greenhouse_tokens": body.greenhouse_tokens or saved_cfg.get("greenhouse_tokens", []),
        "lever_slugs": body.lever_slugs or saved_cfg.get("lever_slugs", []),
        "ashby_boards": body.ashby_boards or saved_cfg.get("ashby_boards", []),
        "limit_per_source": body.limit_per_source,
    }

    raw_items, source_statuses = await connectors.discover_from_config(effective_cfg)
    llm_ready = store.has_configured_llm(provider) and body.enrich_with_ai
    try:
        max_ai_enrich = max(1, int(os.environ.get("MAX_AI_ENRICH_PER_DISCOVER", "10")))
    except ValueError:
        max_ai_enrich = 10
    ai_enriched_count = 0

    new_ids: list[int] = []
    duplicate_count = 0

    for item in raw_items:
        src_id = item["source_id"]
        ext_id = item.get("external_id")
        if ext_id and store.capture_exists(src_id, ext_id):
            duplicate_count += 1
            continue

        extracted = extract.extract(
            item.get("html"),
            None,
            item["url"],
            published_at=item.get("date_posted"),
            apply_by=item.get("apply_by_date"),
            is_official_company_source=bool(item.get("is_official_company_source")),
        )
        model_slice = extracted.pop("model_input_slice")

        structured = None
        structured_status = "deterministic_only"
        structured_error = None
        raw_model_output = None

        if llm_ready and ai_enriched_count < max_ai_enrich and model_slice.strip():
            ai_enriched_count += 1
            try:
                llm_res = await llm.extract_structured_with_retry(model_slice)
                structured = llm_res["structured"]
                structured_status = llm_res["structured_status"]
                structured_error = llm_res["structured_error"]
                raw_model_output = llm_res["raw_model_output"]
            except ledger.BudgetExceeded:
                structured_status = "budget_exhausted_skipped"
                llm_ready = False
            except (llm.ProviderAdapterError, RuntimeError) as exc:
                structured_status = "provider_skipped"
                structured_error = security.redact_secrets(str(exc))

        if structured is None:
            det = extract.extract_structured_deterministic(
                extracted["page_text"],
                extracted["structured_postings"],
                item["url"],
                extracted["hints"],
                assume_job_listing=True,
            )
            structured = {
                **det,
                "title": item.get("title") or det["title"],
                "company": (
                    item.get("company")
                    if item.get("company") and item.get("company") != "unavailable"
                    else det["company"]
                ),
                "location": (
                    item.get("location")
                    if item.get("location") and item.get("location") != "unavailable"
                    else det["location"]
                ),
                "remote": "yes" if "remote" in str(item.get("location", "")).lower() else det["remote"],
                "employment_type": (
                    item.get("employment_type")
                    if item.get("employment_type") and item.get("employment_type") != "unavailable"
                    else det["employment_type"]
                ),
                "summary": det["summary"] or extracted["page_text"][:260] or "See full description in Excel archive.",
            }

        role_category = extract.classify_role_category(
            (structured or {}).get("title") or item["title"],
            extracted["page_text"],
        )

        cap_id = store.save_capture(
            url=item["url"],
            method=extracted["method"],
            full_text=extracted["page_text"],
            model_input_limit=extracted["model_input_limit"],
            text_sent_to_model_chars=extracted["text_sent_to_model_chars"],
            structured_postings=extracted["structured_postings"],
            hints=extracted["hints"],
            structured=structured,
            structured_status=structured_status,
            structured_error=structured_error,
            raw_model_output=raw_model_output,
            title=item["title"],
            company=item["company"],
            date_posted=extracted["date_posted"],
            apply_by_date=extracted["apply_by_date"],
            apply_url=item.get("apply_url") or item["url"],
            hr_contact_name=extracted["hr_contact_name"],
            hr_email=extracted["hr_email"],
            hr_linkedin_url=extracted["hr_linkedin_url"],
            hr_verification_status=extracted["hr_verification_status"],
            role_category=role_category,
            source_id=src_id,
            external_id=ext_id,
        )
        new_ids.append(cap_id)

    delivery = {"sent": False, "status": "skipped", "detail": "No new listings or auto_deliver disabled."}
    dest = (provider.get("report_destination") or provider.get("alert_email") or "").strip()
    if body.auto_deliver and new_ids and dest:
        unsent_rows = store.list_captures(limit=200, unsent_only=True, include_full_text=True)
        if unsent_rows:
            xlsx_bytes = excel_report.build_excel_workbook(unsent_rows)
            delivery = await alerts.deliver_report_to_destination(
                destination=dest,
                workbook_bytes=xlsx_bytes,
                jobs=unsent_rows,
                idempotency_key=body.idempotency_key,
            )
            if delivery.get("sent"):
                store.mark_captures_sent([r["id"] for r in unsent_rows])
            store.record_digest_log(
                destination=dest,
                delivery_mode=str(delivery.get("delivery_mode", "unknown")),
                job_count=len(unsent_rows),
                status=str(delivery.get("status", "unknown")),
                detail=delivery.get("detail"),
                idempotency_key=body.idempotency_key,
            )

    new_jobs = [store.get_capture(cid) for cid in new_ids[:10]]
    return {
        "fetched_count": len(raw_items),
        "new_count": len(new_ids),
        "duplicate_count": duplicate_count,
        "sources": source_statuses,
        "new_jobs": [j for j in new_jobs if j],
        "delivery": delivery,
        "last_digest": store.get_last_digest_log(),
        "usage": ledger.usage_summary(),
    }


@app.get("/v1/report/xlsx", dependencies=_AUTH_DEPS)
def download_excel_report(limit: int = 200) -> Response:
    rows = store.list_captures(limit=limit, include_full_text=True)
    xlsx_bytes = excel_report.build_excel_workbook(rows)
    today = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d")
    return Response(
        content=xlsx_bytes,
        media_type=alerts.XLSX_MIME,
        headers={"Content-Disposition": f'attachment; filename="vritthi_jobs_{today}.xlsx"'},
    )


@app.post("/v1/report/deliver", dependencies=_AUTH_DEPS)
async def deliver_excel_report(body: DeliverReportRequest) -> dict[str, object]:
    provider = store.get_provider() or {}
    dest = (body.destination or provider.get("report_destination") or provider.get("alert_email") or "").strip()
    if not dest:
        raise HTTPException(status_code=400, detail="Set a destination email or webhook URL in Settings first.")
    rows = store.list_captures(limit=200, unsent_only=body.unsent_only, include_full_text=True)
    xlsx_bytes = excel_report.build_excel_workbook(rows)
    res = await alerts.deliver_report_to_destination(destination=dest, workbook_bytes=xlsx_bytes, jobs=rows)
    if res.get("sent"):
        store.mark_captures_sent([r["id"] for r in rows])
    store.record_digest_log(
        destination=dest,
        delivery_mode=str(res.get("delivery_mode", "unknown")),
        job_count=len(rows),
        status=str(res.get("status", "unknown")),
        detail=res.get("detail"),
    )
    return {"job_count": len(rows), "delivery": res, "last_digest": store.get_last_digest_log()}


@app.get("/v1/captures", dependencies=_AUTH_DEPS)
def get_captures(limit: int = 25) -> dict[str, object]:
    return {"items": store.list_captures(limit=limit)}


@app.get("/v1/captures/recent", dependencies=_AUTH_DEPS)
def get_recent_captures(hours: int = 24, category: str = "All", limit: int = 100) -> dict[str, object]:
    safe_hours = max(1, min(hours, 168))
    items = store.list_recent_captures(hours=safe_hours, category=category, limit=limit)
    return {
        "hours": safe_hours,
        "category": category,
        "available_categories": ["All", *extract.ROLE_CATEGORIES],
        "count": len(items),
        "items": items,
    }


@app.get("/v1/captures/{capture_id}", dependencies=_AUTH_DEPS)
def get_capture_by_id(capture_id: int) -> dict[str, object]:
    item = store.get_capture(capture_id)
    if not item:
        raise HTTPException(status_code=404, detail="capture not found")
    return item


@app.get("/v1/roadmap", dependencies=_AUTH_DEPS)
def future_phase_stubs() -> dict[str, object]:
    return {
        "dashboard": {"status": "not_implemented", "phase": "future"},
        "recruiter_discovery_automation": {"status": "not_implemented", "phase": "future"},
        "mailbox_integration": {"status": "not_implemented", "phase": "future"},
        "multi_user_accounts": {"status": "not_implemented", "phase": "future"},
    }
