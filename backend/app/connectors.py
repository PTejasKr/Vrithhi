"""Permitted Tier 1 and Tier 2 public job board connectors (no restricted scraping)."""

from __future__ import annotations

import datetime as dt
import logging
import re
from typing import Any
from urllib.parse import quote, urlencode, urlparse

import httpx

from . import security

logger = logging.getLogger("vritthi.connectors")

_BOARD_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")


def _safe_board_slug(raw: str) -> str:
    clean = str(raw or "").strip()
    if not _BOARD_SLUG_RE.match(clean):
        raise ValueError("Invalid board identifier format.")
    return quote(clean, safe="")


def _safe_http_url(raw_url: Any, fallback: str) -> str:
    candidate = str(raw_url or "").strip()
    if candidate:
        parsed = urlparse(candidate)
        if parsed.scheme in ("http", "https") and parsed.hostname and not any(c in candidate for c in ("\r", "\n", "\x00")):
            return candidate
    return fallback


async def _get_json(url: str, client: httpx.AsyncClient) -> Any:
    resp = await client.get(url, headers={"Accept": "application/json", "User-Agent": "vritthi/0.4.0"})
    resp.raise_for_status()
    return resp.json()


async def fetch_remotive(query: str = "", limit: int = 15, client: httpx.AsyncClient | None = None) -> list[dict[str, Any]]:
    q_params: dict[str, Any] = {"limit": limit}
    if query:
        q_params["search"] = query
    url = f"https://remotive.com/api/remote-jobs?{urlencode(q_params)}"
    if client is not None:
        data = await _get_json(url, client)
    else:
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as local:
            data = await _get_json(url, local)
    jobs = (data.get("jobs") or [])[:limit]
    return [
        {
            "source_id": "remotive",
            "external_id": str(j.get("id", "")),
            "url": _safe_http_url(j.get("url"), "https://remotive.com"),
            "apply_url": _safe_http_url(j.get("url"), "https://remotive.com"),
            "title": j.get("title") or "Untitled Role",
            "company": j.get("company_name") or "unavailable",
            "location": j.get("candidate_required_location") or "Remote",
            "employment_type": str(j.get("job_type") or "unavailable").replace("_", "-"),
            "date_posted": str(j.get("publication_date") or "")[:10] or None,
            "apply_by_date": None,
            "html": j.get("description") or "",
            "is_official_company_source": False,
        }
        for j in jobs
    ]


async def fetch_himalayas(query: str = "", limit: int = 15, client: httpx.AsyncClient | None = None) -> list[dict[str, Any]]:
    if query:
        url = f"https://himalayas.app/jobs/api/search?{urlencode({'q': query, 'limit': limit})}"
    else:
        url = f"https://himalayas.app/jobs/api?{urlencode({'limit': limit})}"
    if client is not None:
        data = await _get_json(url, client)
    else:
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as local:
            data = await _get_json(url, local)
    jobs = (data.get("jobs") or [])[:limit]
    out: list[dict[str, Any]] = []
    for j in jobs:
        canonical = _safe_http_url(
            j.get("guid") or j.get("himalayasUrl") or j.get("applicationLink"),
            "https://himalayas.app",
        )
        locs = j.get("locationRestrictions") or []
        out.append(
            {
                "source_id": "himalayas",
                "external_id": str(j.get("guid") or j.get("id") or canonical),
                "url": canonical,
                "apply_url": _safe_http_url(j.get("applicationLink"), canonical),
                "title": j.get("title") or "Untitled Role",
                "company": j.get("companyName") or "unavailable",
                "location": ", ".join(locs) if locs else "Worldwide Remote",
                "employment_type": j.get("employmentType") or "unavailable",
                "date_posted": str(j.get("pubDate") or "")[:10] or None,
                "apply_by_date": str(j.get("expiryDate") or "")[:10] or None,
                "html": j.get("description") or j.get("excerpt") or "",
                "is_official_company_source": False,
            }
        )
    return out


async def fetch_greenhouse(board_token: str, limit: int = 20, client: httpx.AsyncClient | None = None) -> list[dict[str, Any]]:
    safe_token = _safe_board_slug(board_token)
    url = f"https://boards-api.greenhouse.io/v1/boards/{safe_token}/jobs?content=true"
    if client is not None:
        data = await _get_json(url, client)
    else:
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as local:
            data = await _get_json(url, local)
    jobs = (data.get("jobs") or [])[:limit]
    return [
        {
            "source_id": "greenhouse",
            "external_id": str(j.get("id", "")),
            "url": _safe_http_url(j.get("absolute_url"), url),
            "apply_url": _safe_http_url(j.get("absolute_url"), url),
            "title": j.get("title") or "Untitled Role",
            "company": board_token,
            "location": (j.get("location") or {}).get("name") or "unavailable",
            "employment_type": "unavailable",
            "date_posted": str(j.get("updated_at") or "")[:10] or None,
            "apply_by_date": None,
            "html": j.get("content") or "",
            "is_official_company_source": True,
        }
        for j in jobs
    ]


async def fetch_lever(client_slug: str, limit: int = 20, client: httpx.AsyncClient | None = None) -> list[dict[str, Any]]:
    safe_slug = _safe_board_slug(client_slug)
    url = f"https://api.lever.co/v0/postings/{safe_slug}?mode=json"
    if client is not None:
        data = await _get_json(url, client)
    else:
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as local:
            data = await _get_json(url, local)
    jobs = (data if isinstance(data, list) else [])[:limit]
    out: list[dict[str, Any]] = []
    for j in jobs:
        created_ms = j.get("createdAt")
        posted = (
            dt.datetime.fromtimestamp(created_ms / 1000, tz=dt.timezone.utc).strftime("%Y-%m-%d")
            if isinstance(created_ms, (int, float))
            else None
        )
        lists = "\n".join(f"{l.get('text', '')}\n{l.get('content', '')}" for l in (j.get("lists") or []))
        desc = "\n\n".join(p for p in (j.get("descriptionPlain") or j.get("description") or "", lists, j.get("additionalPlain") or "") if p)
        hosted_url = _safe_http_url(j.get("hostedUrl"), url)
        out.append(
            {
                "source_id": "lever",
                "external_id": str(j.get("id", "")),
                "url": hosted_url,
                "apply_url": _safe_http_url(j.get("applyUrl"), hosted_url),
                "title": j.get("text") or "Untitled Role",
                "company": client_slug,
                "location": (j.get("categories") or {}).get("location") or "unavailable",
                "employment_type": (j.get("categories") or {}).get("commitment") or "unavailable",
                "date_posted": posted,
                "apply_by_date": None,
                "html": desc,
                "is_official_company_source": True,
            }
        )
    return out


async def fetch_ashby(board_name: str, limit: int = 20, client: httpx.AsyncClient | None = None) -> list[dict[str, Any]]:
    safe_board = _safe_board_slug(board_name)
    url = f"https://api.ashbyhq.com/posting-api/job-board/{safe_board}?includeCompensation=true"
    if client is not None:
        data = await _get_json(url, client)
    else:
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as local:
            data = await _get_json(url, local)
    jobs = (data.get("jobs") or [])[:limit]
    return [
        {
            "source_id": "ashby",
            "external_id": str(j.get("id") or j.get("jobUrl") or ""),
            "url": _safe_http_url(j.get("jobUrl") or j.get("applyUrl"), url),
            "apply_url": _safe_http_url(j.get("applyUrl") or j.get("jobUrl"), url),
            "title": j.get("title") or "Untitled Role",
            "company": board_name,
            "location": j.get("location") or ("Remote" if j.get("isRemote") else "unavailable"),
            "employment_type": j.get("employmentType") or "unavailable",
            "date_posted": str(j.get("publishedAt") or "")[:10] or None,
            "apply_by_date": None,
            "html": j.get("descriptionHtml") or j.get("descriptionPlain") or "",
            "is_official_company_source": True,
        }
        for j in jobs
    ]


async def discover_from_config(
    config: dict[str, Any],
    *,
    client: httpx.AsyncClient | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """
    Runs all enabled permitted Tier 1/2 connectors with strict failure isolation.
    Returns (discovered_items, source_statuses).
    """
    query = str(config.get("query") or "").strip()
    limit = max(1, min(int(config.get("limit_per_source") or 10), 25))
    items: list[dict[str, Any]] = []
    statuses: list[dict[str, Any]] = []

    async def _run_source(name: str, coro) -> None:
        try:
            res = await coro
            items.extend(res)
            statuses.append({"source": name, "ok": True, "count": len(res), "error": None})
        except Exception as exc:
            safe_err = security.redact_secrets(str(exc))
            logger.warning("Connector %s failed: %s", name, safe_err)
            statuses.append({"source": name, "ok": False, "count": 0, "error": safe_err})

    if config.get("remotive", True):
        await _run_source("remotive", fetch_remotive(query=query, limit=limit, client=client))
    if config.get("himalayas", True):
        await _run_source("himalayas", fetch_himalayas(query=query, limit=limit, client=client))

    for token in (config.get("greenhouse_tokens") or []):
        clean = str(token).strip()
        if clean:
            await _run_source(f"greenhouse:{clean}", fetch_greenhouse(clean, limit=limit, client=client))
    for slug in (config.get("lever_slugs") or []):
        clean = str(slug).strip()
        if clean:
            await _run_source(f"lever:{clean}", fetch_lever(clean, limit=limit, client=client))
    for board in (config.get("ashby_boards") or []):
        clean = str(board).strip()
        if clean:
            await _run_source(f"ashby:{clean}", fetch_ashby(clean, limit=limit, client=client))

    return items, statuses
