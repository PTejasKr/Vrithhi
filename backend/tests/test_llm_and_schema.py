"""Phase 3 tests: Multi-provider LLM adapter, retries, JSON-mode fallback, schema validation & flagging."""

import json
import os
import tempfile

import httpx
import pytest
from cryptography.fernet import Fernet

from app import ledger, llm, store

VALID_JOB_JSON = json.dumps({
    "title": "Software Engineer Intern",
    "company": "Acme Labs",
    "location": "Bengaluru, India",
    "remote": "hybrid",
    "employment_type": "Internship",
    "experience_min_years": 0,
    "fresher_accepted": "yes",
    "required_skills": ["Python", "FastAPI"],
    "application_instructions": "Apply via careers link.",
    "summary": "Entry-level internship for students working on Python APIs.",
})


async def _instant_sleep(_seconds: float) -> None:
    return None


@pytest.fixture
def provider_env(monkeypatch):
    key = Fernet.generate_key().decode("utf-8")
    with tempfile.TemporaryDirectory() as tmp:
        monkeypatch.setenv("VRITTHI_DB", os.path.join(tmp, "llm_test.db"))
        monkeypatch.setenv("ENCRYPTION_KEY", key)
        store.init_db()
        store.save_provider(
            base_url="https://api.groq.com/openai/v1",
            chat_model="example-chat-model",
            api_key="gsk_test_placeholder_0000",
            monthly_token_cap=50000,
        )
        yield


@pytest.mark.anyio
async def test_setup_test_uses_one_token_and_records_usage(provider_env):
    captured_payloads = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_payloads.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "OK"}}],
                "usage": {"prompt_tokens": 5, "completion_tokens": 1, "total_tokens": 6},
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        reply = await llm.test_connection(client=client, sleep_fn=_instant_sleep)

    assert reply == "OK"
    assert captured_payloads[0]["max_tokens"] == 1
    assert ledger.usage_summary()["used"] == 6


@pytest.mark.anyio
@pytest.mark.parametrize("retry_status", [429, 500])
async def test_provider_retries_with_backoff_on_429_and_500(provider_env, retry_status):
    attempts = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(retry_status, json={"error": "transient"})
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": VALID_JOB_JSON}}],
                "usage": {"prompt_tokens": 100, "completion_tokens": 50, "total_tokens": 150},
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        res = await llm.extract_structured_with_retry("Sample listing text", client=client, sleep_fn=_instant_sleep)

    assert attempts == 2
    assert res["structured_status"] == "ok"
    assert res["structured"]["title"] == "Software Engineer Intern"


@pytest.mark.anyio
async def test_provider_falls_back_when_json_mode_returns_400(provider_env):
    bodies = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        bodies.append(body)
        if "response_format" in body:
            return httpx.Response(400, json={"error": "response_format unsupported"})
        return httpx.Response(200, json={"choices": [{"message": {"content": VALID_JOB_JSON}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        res = await llm.extract_structured_with_retry("Sample listing", client=client, sleep_fn=_instant_sleep)

    assert "response_format" in bodies[0]
    assert "response_format" not in bodies[1]
    assert res["structured_status"] == "ok"
    # Missing provider usage falls back to documented estimate
    summary = ledger.usage_summary()
    assert summary["used"] > 0


@pytest.mark.anyio
async def test_invalid_json_retries_once_then_flags_and_never_accepts_bad_schema(provider_env):
    calls = 0

    def handler_bad_then_good(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            return httpx.Response(200, json={"choices": [{"message": {"content": "Not JSON at all"}}]})
        return httpx.Response(200, json={"choices": [{"message": {"content": VALID_JOB_JSON}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler_bad_then_good)) as client:
        ok_after = await llm.extract_structured_with_retry("Sample", client=client, sleep_fn=_instant_sleep)
    assert calls == 2
    assert ok_after["structured_status"] == "ok_after_retry"

    # Always invalid schema (missing required keys) -> flagged after 1 retry
    calls_flag = 0

    def handler_always_invalid(_request: httpx.Request) -> httpx.Response:
        nonlocal calls_flag
        calls_flag += 1
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"title": "Only title"}'}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler_always_invalid)) as client:
        flagged = await llm.extract_structured_with_retry("Sample", client=client, sleep_fn=_instant_sleep)

    assert calls_flag == 2
    assert flagged["structured"] is None
    assert flagged["structured_status"] == "flagged"
    assert "flagged" in flagged["structured_error"].lower()


@pytest.mark.anyio
async def test_anthropic_native_adapter_stretch_goal(provider_env):
    store.save_provider(
        base_url="https://api.anthropic.com/v1",
        chat_model="claude-example-model",
        api_key="sk-ant-placeholder-0000",
        monthly_token_cap=50000,
        adapter_type="anthropic",
    )
    seen_headers = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen_headers.update(dict(request.headers))
        return httpx.Response(
            200,
            json={
                "content": [{"type": "text", "text": VALID_JOB_JSON}],
                "usage": {"input_tokens": 90, "output_tokens": 40},
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        res = await llm.extract_structured_with_retry("Sample", client=client, sleep_fn=_instant_sleep)

    assert seen_headers.get("x-api-key") == "sk-ant-placeholder-0000"
    assert seen_headers.get("anthropic-version") == "2023-06-01"
    assert res["structured_status"] == "ok"
    assert ledger.usage_summary()["used"] == 130
