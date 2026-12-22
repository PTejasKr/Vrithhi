"""SQLite persistence and Fernet credential encryption for Vritthi."""

from __future__ import annotations

import json
import os
import sqlite3
import time
from contextlib import contextmanager
from typing import Any, Iterator

from cryptography.fernet import Fernet, InvalidToken

DEFAULT_DB_PATH = "/data/vritthi.db"
_INITIALIZED_DB_PATHS: set[str] = set()

SCHEMA_SQL = """
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS provider (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    base_url TEXT NOT NULL,
    chat_model TEXT NOT NULL,
    adapter_type TEXT NOT NULL DEFAULT 'openai_compatible',
    api_key_enc BLOB NOT NULL,
    monthly_token_cap INTEGER NOT NULL DEFAULT 0,
    alert_email TEXT,
    report_destination TEXT,
    discovery_config_json TEXT,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    month TEXT NOT NULL,
    op TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL,
    usage_source TEXT NOT NULL DEFAULT 'provider_reported'
);

CREATE INDEX IF NOT EXISTS idx_usage_month_ts ON usage (month, ts);

CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    threshold REAL NOT NULL,
    month TEXT NOT NULL,
    message TEXT NOT NULL,
    email_sent INTEGER NOT NULL DEFAULT 0,
    email_status TEXT NOT NULL DEFAULT 'not_configured',
    UNIQUE(month, threshold)
);

CREATE TABLE IF NOT EXISTS captures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL,
    method TEXT NOT NULL,
    full_text TEXT NOT NULL,
    full_text_chars INTEGER NOT NULL,
    model_input_limit INTEGER NOT NULL,
    text_sent_to_model_chars INTEGER NOT NULL,
    structured_postings_json TEXT NOT NULL,
    hints_json TEXT NOT NULL,
    structured_json TEXT,
    structured_status TEXT NOT NULL,
    structured_error TEXT,
    raw_model_output TEXT,
    title TEXT,
    company TEXT,
    date_posted TEXT,
    apply_by_date TEXT,
    apply_url TEXT,
    hr_contact_name TEXT,
    hr_email TEXT,
    hr_linkedin_url TEXT,
    hr_verification_status TEXT DEFAULT 'NOT_AVAILABLE',
    source_id TEXT DEFAULT 'user_capture',
    external_id TEXT,
    role_category TEXT DEFAULT 'Other',
    sent_in_digest INTEGER DEFAULT 0,
    created_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS digest_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    destination TEXT NOT NULL,
    delivery_mode TEXT NOT NULL,
    job_count INTEGER NOT NULL,
    status TEXT NOT NULL,
    detail TEXT,
    idempotency_key TEXT
);
"""


class EncryptionKeyMismatchError(RuntimeError):
    """Raised when stored encrypted data cannot be decrypted by the configured ENCRYPTION_KEY."""


def get_db_path() -> str:
    return os.environ.get("VRITTHI_DB", DEFAULT_DB_PATH)


def get_fernet(key_override: str | None = None) -> Fernet:
    key = (key_override if key_override is not None else os.environ.get("ENCRYPTION_KEY", "")).strip()
    if not key:
        raise RuntimeError("ENCRYPTION_KEY is not set. Generate one using cryptography.fernet.Fernet.generate_key().")
    try:
        return Fernet(key.encode("utf-8"))
    except Exception as exc:
        raise RuntimeError("ENCRYPTION_KEY is not a valid Fernet key.") from exc


def _ensure_column_migrations(connection: sqlite3.Connection) -> None:
    provider_cols = {r["name"] for r in connection.execute("PRAGMA table_info(provider)").fetchall()}
    if "report_destination" not in provider_cols:
        connection.execute("ALTER TABLE provider ADD COLUMN report_destination TEXT")
    if "discovery_config_json" not in provider_cols:
        connection.execute("ALTER TABLE provider ADD COLUMN discovery_config_json TEXT")

    capture_cols = {r["name"] for r in connection.execute("PRAGMA table_info(captures)").fetchall()}
    extra_capture_cols = [
        ("title", "TEXT"),
        ("company", "TEXT"),
        ("date_posted", "TEXT"),
        ("apply_by_date", "TEXT"),
        ("apply_url", "TEXT"),
        ("hr_contact_name", "TEXT"),
        ("hr_email", "TEXT"),
        ("hr_linkedin_url", "TEXT"),
        ("hr_verification_status", "TEXT DEFAULT 'NOT_AVAILABLE'"),
        ("source_id", "TEXT DEFAULT 'user_capture'"),
        ("external_id", "TEXT"),
        ("role_category", "TEXT DEFAULT 'Other'"),
        ("sent_in_digest", "INTEGER DEFAULT 0"),
    ]
    for col_name, col_type in extra_capture_cols:
        if col_name not in capture_cols:
            connection.execute(f"ALTER TABLE captures ADD COLUMN {col_name} {col_type}")

    connection.execute(
        "CREATE INDEX IF NOT EXISTS idx_captures_recent ON captures(created_at DESC, role_category)"
    )

    connection.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_captures_source_ext "
        "ON captures (source_id, external_id) WHERE external_id IS NOT NULL"
    )


@contextmanager
def conn() -> Iterator[sqlite3.Connection]:
    db_path = get_db_path()
    abs_path = os.path.abspath(db_path)
    parent = os.path.dirname(abs_path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    needs_init = abs_path not in _INITIALIZED_DB_PATHS or not os.path.exists(abs_path)
    connection = sqlite3.connect(db_path, timeout=10.0)
    connection.row_factory = sqlite3.Row
    try:
        connection.execute("PRAGMA busy_timeout = 10000")
        connection.execute("PRAGMA foreign_keys = ON")
        if needs_init:
            connection.executescript(SCHEMA_SQL)
            _ensure_column_migrations(connection)
            _INITIALIZED_DB_PATHS.add(abs_path)
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def init_db() -> None:
    """Initializes SQLite tables, applies safe column migrations, and validates ENCRYPTION_KEY."""
    abs_path = os.path.abspath(get_db_path())
    _INITIALIZED_DB_PATHS.discard(abs_path)
    with conn() as c:
        row = c.execute("SELECT api_key_enc FROM provider WHERE id = 1").fetchone()
    fernet = get_fernet()
    if row is not None and row["api_key_enc"]:
        try:
            fernet.decrypt(row["api_key_enc"])
        except InvalidToken as exc:
            raise EncryptionKeyMismatchError(
                "ENCRYPTION_KEY does not match stored encrypted credentials. "
                "Refusing to start to avoid silent data loss. Run backend/scripts/rotate_key.py."
            ) from exc


def normalize_base_url(raw_url: str) -> str:
    clean = raw_url.strip().rstrip("/")
    for suffix in ("/chat/completions", "/messages"):
        if clean.endswith(suffix):
            clean = clean[: -len(suffix)].rstrip("/")
    return clean


def save_provider(
    base_url: str,
    chat_model: str,
    api_key: str,
    monthly_token_cap: int = 0,
    alert_email: str | None = None,
    adapter_type: str = "openai_compatible",
    report_destination: str | None = None,
    discovery_config: dict[str, Any] | None = None,
) -> None:
    fernet = get_fernet()
    clean_url = normalize_base_url(base_url)
    clean_email = alert_email.strip() if alert_email and alert_email.strip() else None
    clean_dest = report_destination.strip() if report_destination and report_destination.strip() else None
    disc_json = json.dumps(discovery_config) if discovery_config is not None else None
    now = time.time()
    with conn() as c:
        existing = c.execute(
            "SELECT base_url, api_key_enc, report_destination, discovery_config_json FROM provider WHERE id = 1"
        ).fetchone()
        if clean_dest is None and existing:
            clean_dest = existing["report_destination"]
        if disc_json is None and existing:
            disc_json = existing["discovery_config_json"]

        # Preserve previously saved encrypted API key if user left api_key blank on the same provider URL
        if not api_key and existing and existing["base_url"] == clean_url and existing["api_key_enc"]:
            try:
                if fernet.decrypt(existing["api_key_enc"]):
                    encrypted = existing["api_key_enc"]
                else:
                    encrypted = fernet.encrypt(b"")
            except InvalidToken:
                encrypted = fernet.encrypt(b"")
        else:
            encrypted = fernet.encrypt(api_key.encode("utf-8"))

        c.execute(
            """
            INSERT INTO provider (
                id, base_url, chat_model, adapter_type, api_key_enc,
                monthly_token_cap, alert_email, report_destination, discovery_config_json, updated_at
            )
            VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                base_url = excluded.base_url,
                chat_model = excluded.chat_model,
                adapter_type = excluded.adapter_type,
                api_key_enc = excluded.api_key_enc,
                monthly_token_cap = excluded.monthly_token_cap,
                alert_email = excluded.alert_email,
                report_destination = excluded.report_destination,
                discovery_config_json = excluded.discovery_config_json,
                updated_at = excluded.updated_at
            """,
            (
                clean_url,
                chat_model.strip(),
                adapter_type.strip(),
                encrypted,
                int(monthly_token_cap),
                clean_email,
                clean_dest,
                disc_json,
                now,
            ),
        )


def save_delivery_settings(report_destination: str | None, discovery_config: dict[str, Any]) -> None:
    """Saves automation/delivery settings even if LLM provider is not yet configured."""
    clean_dest = report_destination.strip() if report_destination and report_destination.strip() else None
    disc_json = json.dumps(discovery_config)
    now = time.time()
    with conn() as c:
        existing = c.execute("SELECT id FROM provider WHERE id = 1").fetchone()
        if existing:
            c.execute(
                "UPDATE provider SET report_destination = ?, discovery_config_json = ?, updated_at = ? WHERE id = 1",
                (clean_dest, disc_json, now),
            )
        else:
            empty_enc = get_fernet().encrypt(b"")
            c.execute(
                """
                INSERT INTO provider (
                    id, base_url, chat_model, adapter_type, api_key_enc,
                    monthly_token_cap, alert_email, report_destination, discovery_config_json, updated_at
                )
                VALUES (1, '', '', 'openai_compatible', ?, 0, NULL, ?, ?, ?)
                """,
                (empty_enc, clean_dest, disc_json, now),
            )


def get_provider() -> dict[str, Any] | None:
    with conn() as c:
        row = c.execute("SELECT * FROM provider WHERE id = 1").fetchone()
    if not row:
        return None
    d = dict(row)
    raw_disc = d.get("discovery_config_json")
    d["discovery_config"] = json.loads(raw_disc) if raw_disc else {}
    return d


def has_configured_llm(provider_row: dict[str, Any] | None) -> bool:
    return bool(provider_row and provider_row.get("base_url") and provider_row.get("chat_model"))


def has_saved_api_key(provider_row: dict[str, Any] | None) -> bool:
    if not provider_row or not provider_row.get("api_key_enc"):
        return False
    try:
        return bool(get_fernet().decrypt(provider_row["api_key_enc"]))
    except Exception:
        return False


def get_api_key(provider_row: dict[str, Any]) -> str:
    try:
        return get_fernet().decrypt(provider_row["api_key_enc"]).decode("utf-8")
    except InvalidToken as exc:
        raise EncryptionKeyMismatchError(
            "Stored API key cannot be decrypted with current ENCRYPTION_KEY."
        ) from exc


def capture_exists(source_id: str, external_id: str | None) -> bool:
    if not external_id:
        return False
    with conn() as c:
        row = c.execute(
            "SELECT 1 FROM captures WHERE source_id = ? AND external_id = ?",
            (source_id, external_id),
        ).fetchone()
    return row is not None


def save_capture(
    *,
    url: str,
    method: str,
    full_text: str,
    model_input_limit: int,
    text_sent_to_model_chars: int,
    structured_postings: list[dict[str, Any]],
    hints: dict[str, Any],
    structured: dict[str, Any] | None,
    structured_status: str,
    structured_error: str | None,
    raw_model_output: str | None = None,
    title: str | None = None,
    company: str | None = None,
    date_posted: str | None = None,
    apply_by_date: str | None = None,
    apply_url: str | None = None,
    hr_contact_name: str | None = None,
    hr_email: str | None = None,
    hr_linkedin_url: str | None = None,
    hr_verification_status: str = "NOT_AVAILABLE",
    source_id: str = "user_capture",
    external_id: str | None = None,
    role_category: str = "Other",
) -> int:
    now = time.time()
    resolved_title = title or (structured or {}).get("title") or (
        structured_postings[0].get("title") if structured_postings else None
    )
    resolved_company = company or (structured or {}).get("company") or (
        structured_postings[0].get("company") if structured_postings else None
    )
    with conn() as c:
        if external_id:
            existing = c.execute(
                "SELECT id FROM captures WHERE source_id = ? AND external_id = ?",
                (source_id, external_id),
            ).fetchone()
            if existing:
                c.execute(
                    """
                    UPDATE captures SET
                        url = ?, method = ?, full_text = ?, full_text_chars = ?,
                        model_input_limit = ?, text_sent_to_model_chars = ?,
                        structured_postings_json = ?, hints_json = ?,
                        structured_json = ?, structured_status = ?, structured_error = ?,
                        raw_model_output = ?, title = ?, company = ?,
                        date_posted = ?, apply_by_date = ?, apply_url = ?,
                        hr_contact_name = ?, hr_email = ?, hr_linkedin_url = ?,
                        hr_verification_status = ?, role_category = ?, created_at = ?
                    WHERE id = ?
                    """,
                    (
                        url,
                        method,
                        full_text,
                        len(full_text),
                        model_input_limit,
                        text_sent_to_model_chars,
                        json.dumps(structured_postings),
                        json.dumps(hints),
                        json.dumps(structured) if structured is not None else None,
                        structured_status,
                        structured_error,
                        raw_model_output,
                        resolved_title,
                        resolved_company,
                        date_posted,
                        apply_by_date,
                        apply_url or url,
                        hr_contact_name,
                        hr_email,
                        hr_linkedin_url,
                        hr_verification_status,
                        role_category or "Other",
                        now,
                        int(existing["id"]),
                    ),
                )
                return int(existing["id"])

        cur = c.execute(
            """
            INSERT INTO captures (
                url, method, full_text, full_text_chars, model_input_limit,
                text_sent_to_model_chars, structured_postings_json, hints_json,
                structured_json, structured_status, structured_error, raw_model_output,
                title, company, date_posted, apply_by_date, apply_url,
                hr_contact_name, hr_email, hr_linkedin_url, hr_verification_status,
                source_id, external_id, role_category, sent_in_digest, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
            """,
            (
                url,
                method,
                full_text,
                len(full_text),
                model_input_limit,
                text_sent_to_model_chars,
                json.dumps(structured_postings),
                json.dumps(hints),
                json.dumps(structured) if structured is not None else None,
                structured_status,
                structured_error,
                raw_model_output,
                resolved_title,
                resolved_company,
                date_posted,
                apply_by_date,
                apply_url or url,
                hr_contact_name,
                hr_email,
                hr_linkedin_url,
                hr_verification_status,
                source_id,
                external_id,
                role_category or "Other",
                now,
            ),
        )
        return int(cur.lastrowid)


_CAPTURE_SUMMARY_COLS = (
    "id, url, method, full_text_chars, model_input_limit, text_sent_to_model_chars, "
    "structured_json, structured_status, structured_error, title, company, date_posted, "
    "apply_by_date, apply_url, hr_contact_name, hr_email, hr_linkedin_url, "
    "hr_verification_status, source_id, external_id, COALESCE(role_category, 'Other') AS role_category, "
    "sent_in_digest, created_at"
)


def _decode_capture_row(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    raw_s = d.pop("structured_json", None)
    d["structured"] = json.loads(raw_s) if raw_s else None
    if "structured_postings_json" in d:
        d["structured_postings"] = json.loads(d.pop("structured_postings_json"))
    if "hints_json" in d:
        d["hints"] = json.loads(d.pop("hints_json"))
    if not d.get("role_category"):
        d["role_category"] = "Other"
    return d


def get_capture(capture_id: int) -> dict[str, Any] | None:
    with conn() as c:
        row = c.execute("SELECT * FROM captures WHERE id = ?", (capture_id,)).fetchone()
    return _decode_capture_row(row) if row else None


def list_captures(limit: int = 100, *, unsent_only: bool = False, include_full_text: bool = False) -> list[dict[str, Any]]:
    cols = "*" if include_full_text else _CAPTURE_SUMMARY_COLS
    where_clause = "WHERE sent_in_digest = 0" if unsent_only else ""
    with conn() as c:
        rows = c.execute(
            f"SELECT {cols} FROM captures {where_clause} ORDER BY id DESC LIMIT ?",
            (max(1, min(limit, 500)),),
        ).fetchall()
    return [_decode_capture_row(row) for row in rows]


def list_recent_captures(
    *,
    hours: int = 24,
    category: str | None = None,
    limit: int = 100,
    now_ts: float | None = None,
) -> list[dict[str, Any]]:
    """Returns job postings captured/discovered within the last `hours` hours, optionally filtered by role category."""
    safe_hours = max(1, min(int(hours), 168))
    safe_limit = max(1, min(int(limit), 500))
    cutoff = (now_ts if now_ts is not None else time.time()) - safe_hours * 3600.0
    clauses = ["created_at >= ?"]
    params: list[Any] = [cutoff]
    clean_cat = (category or "").strip()
    if clean_cat and clean_cat.lower() != "all":
        clauses.append("LOWER(COALESCE(role_category, 'Other')) = LOWER(?)")
        params.append(clean_cat)
    where_sql = " AND ".join(clauses)
    params.append(safe_limit)
    with conn() as c:
        rows = c.execute(
            f"SELECT {_CAPTURE_SUMMARY_COLS} FROM captures WHERE {where_sql} ORDER BY created_at DESC, id DESC LIMIT ?",
            tuple(params),
        ).fetchall()
    items = []
    for row in rows:
        item = _decode_capture_row(row)
        structured = item.get("structured")
        if isinstance(structured, dict) and structured.get("is_job_listing") is False:
            continue
        items.append(item)
    return items


def mark_captures_sent(capture_ids: list[int]) -> None:
    if not capture_ids:
        return
    placeholders = ",".join("?" for _ in capture_ids)
    with conn() as c:
        c.execute(f"UPDATE captures SET sent_in_digest = 1 WHERE id IN ({placeholders})", capture_ids)


def record_digest_log(
    *,
    destination: str,
    delivery_mode: str,
    job_count: int,
    status: str,
    detail: str | None = None,
    idempotency_key: str | None = None,
) -> None:
    with conn() as c:
        c.execute(
            """
            INSERT INTO digest_logs (ts, destination, delivery_mode, job_count, status, detail, idempotency_key)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (time.time(), destination, delivery_mode, job_count, status, detail, idempotency_key),
        )


def get_last_digest_log() -> dict[str, Any] | None:
    with conn() as c:
        row = c.execute("SELECT * FROM digest_logs ORDER BY id DESC LIMIT 1").fetchone()
    return dict(row) if row else None
