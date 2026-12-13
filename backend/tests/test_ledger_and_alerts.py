"""Phase 2 tests: UTC token ledger, budget guard (402), 80%/95% alerts, month rollover, and Resend client."""

import datetime as dt
import os
import tempfile

import httpx
import pytest
from cryptography.fernet import Fernet

from app import alerts, ledger, store


@pytest.fixture
def db_with_provider(monkeypatch):
    key = Fernet.generate_key().decode("utf-8")
    with tempfile.TemporaryDirectory() as tmp:
        db_path = os.path.join(tmp, "ledger_test.db")
        monkeypatch.setenv("VRITTHI_DB", db_path)
        monkeypatch.setenv("ENCRYPTION_KEY", key)
        store.init_db()
        store.save_provider(
            base_url="https://api.openai.com/v1",
            chat_model="gpt-4o-mini",
            api_key="sk-test-placeholder-000000",
            monthly_token_cap=1000,
            alert_email="user@example.com",
        )
        yield db_path


def test_ledger_records_prompt_completion_total_and_month_rollover(db_with_provider):
    nov_ts = dt.datetime(2026, 11, 28, 12, 0, tzinfo=dt.timezone.utc).timestamp()
    dec_ts = dt.datetime(2026, 12, 2, 12, 0, tzinfo=dt.timezone.utc).timestamp()

    ledger.record_usage(
        op="capture",
        model="gpt-4o-mini",
        prompt_tokens=600,
        completion_tokens=300,
        total_tokens=900,
        usage_source="provider_reported",
        ts=nov_ts,
    )
    ledger.record_usage(
        op="ping",
        model="gpt-4o-mini",
        prompt_tokens=10,
        completion_tokens=5,
        total_tokens=15,
        usage_source="estimated",
        ts=dec_ts,
    )

    nov_summary = ledger.usage_summary("2026-11")
    dec_summary = ledger.usage_summary("2026-12")
    assert nov_summary["used"] == 900
    assert nov_summary["prompt_tokens"] == 600
    assert nov_summary["completion_tokens"] == 300
    assert dec_summary["used"] == 15
    assert dec_summary["remaining"] == 985


def test_budget_guard_refuses_before_overspend_at_100_percent(db_with_provider):
    dec_ts = dt.datetime(2026, 12, 5, 10, 0, tzinfo=dt.timezone.utc).timestamp()
    ledger.record_usage(
        op="capture", model="m", prompt_tokens=700, completion_tokens=200, total_tokens=900, ts=dec_ts
    )

    # 900 + 150 > 1000 cap -> refuses BEFORE spending tokens
    with pytest.raises(ledger.BudgetExceeded):
        ledger.check_budget(150, 1000, month="2026-12")

    # 900 + 100 == 1000 -> permitted
    ledger.check_budget(100, 1000, month="2026-12")

    # Once at 1000, even 0/1 estimate is refused
    ledger.record_usage(
        op="capture", model="m", prompt_tokens=50, completion_tokens=50, total_tokens=100, ts=dec_ts
    )
    with pytest.raises(ledger.BudgetExceeded):
        ledger.check_budget(1, 1000, month="2026-12")


@pytest.mark.anyio
async def test_threshold_alerts_fire_once_per_month_and_resend_headers(db_with_provider, monkeypatch):
    monkeypatch.setenv("RESEND_API_KEY", "re_test_key_placeholder")
    sent_requests = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent_requests.append(request)
        return httpx.Response(200, json={"id": f"email_{len(sent_requests)}"})

    dec_ts = dt.datetime(2026, 12, 5, 10, 0, tzinfo=dt.timezone.utc).timestamp()
    jan_ts = dt.datetime(2027, 1, 2, 10, 0, tzinfo=dt.timezone.utc).timestamp()

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        # Cross 80% (820/1000)
        ledger.record_usage(op="capture", model="m", prompt_tokens=620, completion_tokens=200, total_tokens=820, ts=dec_ts)
        first = await ledger.check_and_dispatch_alerts(1000, month="2026-12", ts=dec_ts, email_client=client)
        assert len(first) == 1
        assert first[0]["threshold"] == 0.80
        assert len(sent_requests) == 1
        assert sent_requests[0].headers["user-agent"].startswith("vritthi/")
        assert sent_requests[0].headers["idempotency-key"] == "vritthi-2026-12-80"

        # Repeated call in same month at 850 must NOT re-send 80% alert
        ledger.record_usage(op="capture", model="m", prompt_tokens=20, completion_tokens=10, total_tokens=30, ts=dec_ts)
        second = await ledger.check_and_dispatch_alerts(1000, month="2026-12", ts=dec_ts, email_client=client)
        assert second == []
        assert len(sent_requests) == 1

        # Cross 95% (960/1000) -> sends 95% alert once
        ledger.record_usage(op="capture", model="m", prompt_tokens=80, completion_tokens=30, total_tokens=110, ts=dec_ts)
        third = await ledger.check_and_dispatch_alerts(1000, month="2026-12", ts=dec_ts, email_client=client)
        assert len(third) == 1
        assert third[0]["threshold"] == 0.95
        assert len(sent_requests) == 2

        # Next month rollover (2027-01): 810/1000 sends 80% alert fresh for new month
        ledger.record_usage(op="capture", model="m", prompt_tokens=700, completion_tokens=110, total_tokens=810, ts=jan_ts)
        fourth = await ledger.check_and_dispatch_alerts(1000, month="2027-01", ts=jan_ts, email_client=client)
        assert len(fourth) == 1
        assert fourth[0]["month"] == "2027-01"
        assert len(sent_requests) == 3


@pytest.mark.anyio
async def test_alert_failure_or_unconfigured_never_breaks_requests(db_with_provider, monkeypatch):
    # 1. Unconfigured RESEND_API_KEY
    monkeypatch.delenv("RESEND_API_KEY", raising=False)
    res_unconf = await alerts.send("Test", "Hello")
    assert res_unconf["sent"] is False
    assert res_unconf["status"] == "not_configured"

    # 2. Resend HTTP 500 or network error must not raise
    monkeypatch.setenv("RESEND_API_KEY", "re_test_key_placeholder")

    def failing_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"error": "upstream down"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(failing_handler)) as client:
        res_fail = await alerts.send("Test", "Hello", client=client)
        assert res_fail["sent"] is False
        assert res_fail["status"] == "failed"
