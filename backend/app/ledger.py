"""Shared UTC token ledger, fallback estimator, budget guard, and 80%/95% alerts."""

from __future__ import annotations

import datetime as dt
import time
from typing import Any

import httpx

from . import alerts, store

WARN_LEVELS: tuple[float, ...] = (0.80, 0.95)
CHARS_PER_TOKEN_ESTIMATE = 4


class BudgetExceeded(Exception):
    """Raised before making a model call when monthly cap would be exceeded."""


def utc_month_key(ts: float | None = None) -> str:
    moment = dt.datetime.fromtimestamp(ts if ts is not None else time.time(), tz=dt.timezone.utc)
    return moment.strftime("%Y-%m")


def estimate_text_tokens(text: str) -> int:
    """Documented conservative estimate: ~4 chars per token (minimum 1 when non-empty)."""
    if not text:
        return 0
    return max(1, (len(text) + CHARS_PER_TOKEN_ESTIMATE - 1) // CHARS_PER_TOKEN_ESTIMATE)


def estimate_messages_tokens(messages: list[dict[str, Any]]) -> int:
    return sum(estimate_text_tokens(str(m.get("content", ""))) + 4 for m in messages)


def record_usage(
    *,
    op: str,
    model: str,
    prompt_tokens: int,
    completion_tokens: int,
    total_tokens: int | None = None,
    usage_source: str = "provider_reported",
    ts: float | None = None,
) -> dict[str, Any]:
    now_ts = ts if ts is not None else time.time()
    month = utc_month_key(now_ts)
    p_tok = max(0, int(prompt_tokens))
    c_tok = max(0, int(completion_tokens))
    tot = max(0, int(total_tokens if total_tokens is not None else p_tok + c_tok))
    with store.conn() as c:
        c.execute(
            """
            INSERT INTO usage (ts, month, op, model, prompt_tokens, completion_tokens, total_tokens, usage_source)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (now_ts, month, op, model, p_tok, c_tok, tot, usage_source),
        )
    return {
        "ts": now_ts,
        "month": month,
        "op": op,
        "model": model,
        "prompt_tokens": p_tok,
        "completion_tokens": c_tok,
        "total_tokens": tot,
        "usage_source": usage_source,
    }


def used_for_month(month: str | None = None) -> dict[str, int]:
    target = month or utc_month_key()
    with store.conn() as c:
        row = c.execute(
            """
            SELECT
                COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
                COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
                COALESCE(SUM(total_tokens), 0) AS total_tokens
            FROM usage
            WHERE month = ?
            """,
            (target,),
        ).fetchone()
    return {
        "prompt_tokens": int(row["prompt_tokens"]),
        "completion_tokens": int(row["completion_tokens"]),
        "total_tokens": int(row["total_tokens"]),
    }


def usage_summary(month: str | None = None) -> dict[str, Any]:
    target = month or utc_month_key()
    provider = store.get_provider()
    cap = int(provider["monthly_token_cap"]) if provider else 0
    totals = used_for_month(target)
    used = totals["total_tokens"]

    with store.conn() as c:
        recent = [
            dict(r)
            for r in c.execute(
                "SELECT ts, threshold, month, message, email_sent, email_status FROM alerts WHERE month = ? ORDER BY ts DESC LIMIT 5",
                (target,),
            ).fetchall()
        ]

    percent = round((used / cap) * 100.0, 1) if cap > 0 else None
    remaining = max(0, cap - used) if cap > 0 else None
    warning_level = "ok"
    if cap > 0 and percent is not None:
        if percent >= 100.0:
            warning_level = "exhausted"
        elif percent >= 95.0:
            warning_level = "critical"
        elif percent >= 80.0:
            warning_level = "warn"

    return {
        "month": target,
        "used": used,
        "prompt_tokens": totals["prompt_tokens"],
        "completion_tokens": totals["completion_tokens"],
        "cap": cap,
        "remaining": remaining,
        "percent": percent,
        "warning_level": warning_level,
        "recent_alerts": recent,
    }


def check_budget(estimated_total_tokens: int, cap: int, month: str | None = None) -> None:
    """Refuses any call that would cross or exceed the monthly cap before tokens are spent."""
    if not cap or cap <= 0:
        return
    used = used_for_month(month)["total_tokens"]
    if used >= cap or used + max(0, estimated_total_tokens) > cap:
        remaining = max(0, cap - used)
        raise BudgetExceeded(
            f"Monthly token cap of {cap:,} reached or exceeded by estimated request "
            f"({used:,} used, {remaining:,} remaining, {estimated_total_tokens:,} estimated). "
            "Raise your cap in Settings or wait for the next UTC month."
        )


async def check_and_dispatch_alerts(
    cap: int,
    *,
    month: str | None = None,
    ts: float | None = None,
    email_client: httpx.AsyncClient | None = None,
) -> list[dict[str, Any]]:
    """Records and sends once-per-month alerts when usage crosses 80% and 95%."""
    if not cap or cap <= 0:
        return []
    now_ts = ts if ts is not None else time.time()
    target = month or utc_month_key(now_ts)
    used = used_for_month(target)["total_tokens"]
    dispatched: list[dict[str, Any]] = []

    for level in WARN_LEVELS:
        if used < level * cap:
            continue
        pct_label = int(round(level * 100))
        msg = f"Vritthi has used {used:,} of {cap:,} tokens in {target} ({used / cap:.0%}; {pct_label}% threshold)."

        inserted = False
        with store.conn() as c:
            cur = c.execute(
                """
                INSERT OR IGNORE INTO alerts (ts, threshold, month, message, email_sent, email_status)
                VALUES (?, ?, ?, ?, 0, 'pending')
                """,
                (now_ts, level, target, msg),
            )
            inserted = cur.rowcount == 1

        if not inserted:
            continue

        email_res = await alerts.send(
            f"Vritthi token usage alert ({pct_label}%)",
            msg,
            idempotency_key=f"vritthi-{target}-{pct_label}",
            client=email_client,
        )
        with store.conn() as c:
            c.execute(
                "UPDATE alerts SET email_sent = ?, email_status = ? WHERE month = ? AND threshold = ?",
                (1 if email_res.get("sent") else 0, str(email_res.get("status", "unknown")), target, level),
            )
        dispatched.append({"threshold": level, "month": target, "message": msg, "email": email_res})

    return dispatched
