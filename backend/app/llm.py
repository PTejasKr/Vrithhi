"""Provider-agnostic LLM chat client with OpenAI-compatible + Anthropic native adapters."""

from __future__ import annotations

import asyncio
import os
from typing import Any, Awaitable, Callable

import httpx

from . import ledger, store
from .ledger import BudgetExceeded
from .schema import InvalidStructuredOutput, parse_and_validate_job_json

EXTRACTION_SYSTEM_PROMPT = (
    "Extract one job opportunity from the text. Return ONLY a JSON object with keys: "
    'title, company, location, remote ("yes"|"no"|"hybrid"|"unknown"), employment_type, '
    'experience_min_years (number or null), fresher_accepted ("yes"|"no"|"unknown"), '
    "required_skills (list of strings), application_instructions (string or null), "
    'summary (at most 3 sentences). Use null or "unknown" when the text does not say. Never guess. '
    'If the page is not a job listing, set title, company, location, employment_type, remote, '
    'and fresher_accepted to "unknown", required_skills to [], experience_min_years to null, '
    'application_instructions to null, and explain briefly in summary.'
)

RETRYABLE_STATUS_CODES = {429, 500, 502, 503, 504}


class ProviderNotConfiguredError(RuntimeError):
    """Raised when LLM provider configuration is missing."""


class ProviderAdapterError(Exception):
    """Raised when an upstream LLM provider returns a non-retryable or exhausted HTTP/network error."""

    def __init__(self, message: str, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


def _extract_usage_counts(
    raw_usage: dict[str, Any] | None,
    messages: list[dict[str, Any]],
    reply_text: str,
    *,
    anthropic: bool = False,
) -> tuple[int, int, int, str]:
    if isinstance(raw_usage, dict):
        if anthropic and ("input_tokens" in raw_usage or "output_tokens" in raw_usage):
            p = int(raw_usage.get("input_tokens") or 0)
            c = int(raw_usage.get("output_tokens") or 0)
            return p, c, p + c, "provider_reported"
        if not anthropic and (
            "total_tokens" in raw_usage or "prompt_tokens" in raw_usage or "completion_tokens" in raw_usage
        ):
            p = int(raw_usage.get("prompt_tokens") or 0)
            c = int(raw_usage.get("completion_tokens") or 0)
            tot = int(raw_usage.get("total_tokens") or (p + c))
            return p, c, tot, "provider_reported"

    est_p = ledger.estimate_messages_tokens(messages)
    est_c = ledger.estimate_text_tokens(reply_text)
    return est_p, est_c, est_p + est_c, "estimated"


class OpenAICompatibleAdapter:
    """Adapter for NVIDIA NIM (hosted/local), OpenAI, Groq, OpenRouter, Ollama, and vLLM."""

    async def complete(
        self,
        *,
        base_url: str,
        model: str,
        api_key: str,
        messages: list[dict[str, str]],
        json_mode: bool,
        max_tokens: int,
        client: httpx.AsyncClient,
        sleep_fn: Callable[[float], Awaitable[None]],
    ) -> tuple[str, int, int, int, str]:
        body: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": 0,
            "max_tokens": max_tokens,
        }
        if json_mode:
            body["response_format"] = {"type": "json_object"}

        headers: dict[str, str] = {"Content-Type": "application/json"}
        if api_key.strip():
            headers["Authorization"] = f"Bearer {api_key.strip()}"

        endpoint = f"{base_url.rstrip('/')}/chat/completions"
        response: httpx.Response | None = None
        last_exc: Exception | None = None

        for attempt in range(3):
            try:
                response = await client.post(endpoint, headers=headers, json=body)
            except (httpx.TimeoutException, httpx.ConnectError) as exc:
                last_exc = exc
                if attempt < 2:
                    await sleep_fn(0.5 * (2**attempt))
                    continue
                raise ProviderAdapterError(
                    f"Provider connection failed or timed out ({type(exc).__name__})."
                ) from exc

            if response.status_code in (400, 422) and "response_format" in body:
                body.pop("response_format")
                continue

            if response.status_code in RETRYABLE_STATUS_CODES and attempt < 2:
                await sleep_fn(0.5 * (2**attempt))
                continue

            break

        assert response is not None
        if response.status_code >= 400:
            raise ProviderAdapterError(
                f"Provider returned HTTP {response.status_code}. Check base URL, model ID and API key.",
                status_code=response.status_code,
            )

        data = response.json()
        text = ((data.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        p_tok, c_tok, tot, src = _extract_usage_counts(data.get("usage"), messages, text, anthropic=False)
        return text, p_tok, c_tok, tot, src


class AnthropicAdapter:
    """Stretch-goal native adapter for Anthropic Messages API (`POST /v1/messages`)."""

    async def complete(
        self,
        *,
        base_url: str,
        model: str,
        api_key: str,
        messages: list[dict[str, str]],
        json_mode: bool,  # Anthropic uses system/prompt guidance rather than response_format
        max_tokens: int,
        client: httpx.AsyncClient,
        sleep_fn: Callable[[float], Awaitable[None]],
    ) -> tuple[str, int, int, int, str]:
        del json_mode
        system_parts = [m["content"] for m in messages if m.get("role") == "system"]
        user_messages = [m for m in messages if m.get("role") != "system"]

        body: dict[str, Any] = {
            "model": model,
            "max_tokens": max_tokens,
            "messages": user_messages,
        }
        if system_parts:
            body["system"] = "\n\n".join(system_parts)

        headers = {
            "x-api-key": api_key.strip(),
            "anthropic-version": os.environ.get("ANTHROPIC_VERSION", "2023-06-01"),
            "content-type": "application/json",
        }
        endpoint = f"{base_url.rstrip('/')}/messages"
        response: httpx.Response | None = None

        for attempt in range(3):
            try:
                response = await client.post(endpoint, headers=headers, json=body)
            except (httpx.TimeoutException, httpx.ConnectError) as exc:
                if attempt < 2:
                    await sleep_fn(0.5 * (2**attempt))
                    continue
                raise ProviderAdapterError(
                    f"Anthropic connection failed or timed out ({type(exc).__name__})."
                ) from exc

            if response.status_code in RETRYABLE_STATUS_CODES and attempt < 2:
                await sleep_fn(0.5 * (2**attempt))
                continue
            break

        assert response is not None
        if response.status_code >= 400:
            raise ProviderAdapterError(
                f"Provider returned HTTP {response.status_code}. Check base URL, model ID and API key.",
                status_code=response.status_code,
            )

        data = response.json()
        blocks = data.get("content") or []
        text = "".join(b.get("text", "") for b in blocks if isinstance(b, dict) and b.get("type") == "text")
        p_tok, c_tok, tot, src = _extract_usage_counts(data.get("usage"), messages, text, anthropic=True)
        return text, p_tok, c_tok, tot, src


def resolve_adapter(provider: dict[str, Any]) -> OpenAICompatibleAdapter | AnthropicAdapter:
    adapter_type = (provider.get("adapter_type") or "").lower()
    base_url = (provider.get("base_url") or "").lower()
    if adapter_type == "anthropic" or "api.anthropic.com" in base_url:
        return AnthropicAdapter()
    return OpenAICompatibleAdapter()


async def chat(
    messages: list[dict[str, str]],
    *,
    op: str,
    json_mode: bool = False,
    max_tokens: int = 700,
    client: httpx.AsyncClient | None = None,
    sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> str:
    provider = store.get_provider()
    if not provider or not store.has_configured_llm(provider):
        raise ProviderNotConfiguredError("Provider not configured. Run Setup first.")

    if client is None:
        try:
            from . import security

            security.validate_outbound_url(
                provider["base_url"],
                allow_private_loopback=not security.is_cloud_deployment(),
                resolve_dns=True,
            )
        except ValueError as exc:
            raise ProviderAdapterError(f"Blocked provider base_url: {exc}") from exc

    est_in = ledger.estimate_messages_tokens(messages)
    cap = int(provider["monthly_token_cap"])
    ledger.check_budget(est_in + max_tokens, cap)

    api_key = store.get_api_key(provider)
    adapter = resolve_adapter(provider)
    timeout_s = float(os.environ.get("LLM_TIMEOUT_SECONDS", "90"))

    if client is not None:
        text, p_tok, c_tok, tot, src = await adapter.complete(
            base_url=provider["base_url"],
            model=provider["chat_model"],
            api_key=api_key,
            messages=messages,
            json_mode=json_mode,
            max_tokens=max_tokens,
            client=client,
            sleep_fn=sleep_fn,
        )
    else:
        async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=False) as owned_client:
            text, p_tok, c_tok, tot, src = await adapter.complete(
                base_url=provider["base_url"],
                model=provider["chat_model"],
                api_key=api_key,
                messages=messages,
                json_mode=json_mode,
                max_tokens=max_tokens,
                client=owned_client,
                sleep_fn=sleep_fn,
            )

    ledger.record_usage(
        op=op,
        model=provider["chat_model"],
        prompt_tokens=p_tok,
        completion_tokens=c_tok,
        total_tokens=tot,
        usage_source=src,
    )
    await ledger.check_and_dispatch_alerts(cap)
    return text


async def test_connection(
    *,
    client: httpx.AsyncClient | None = None,
    sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> str:
    """Executes a minimal one-token call against the configured provider."""
    return await chat(
        [{"role": "user", "content": "OK"}],
        op="ping",
        json_mode=False,
        max_tokens=1,
        client=client,
        sleep_fn=sleep_fn,
    )


async def extract_structured_with_retry(
    page_text_slice: str,
    *,
    client: httpx.AsyncClient | None = None,
    sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> dict[str, Any]:
    """
    Extracts structured job JSON, validates against JOB_EXTRACTION_SCHEMA, retries once
    on invalid JSON/schema failure, and flags explicitly if the retry also fails.
    """
    base_messages = [
        {"role": "system", "content": EXTRACTION_SYSTEM_PROMPT},
        {"role": "user", "content": page_text_slice},
    ]

    raw_first = await chat(
        base_messages,
        op="capture",
        json_mode=True,
        max_tokens=600,
        client=client,
        sleep_fn=sleep_fn,
    )
    try:
        parsed = parse_and_validate_job_json(raw_first)
        return {
            "structured": parsed,
            "structured_status": "ok",
            "structured_error": None,
            "raw_model_output": None,
        }
    except InvalidStructuredOutput as first_err:
        retry_messages = [
            *base_messages,
            {"role": "assistant", "content": raw_first[:2000]},
            {
                "role": "user",
                "content": (
                    f"Your previous output failed JSON schema validation ({first_err}). "
                    "Return ONLY a single valid JSON object matching every required key and type."
                ),
            },
        ]
        raw_second = await chat(
            retry_messages,
            op="capture_retry",
            json_mode=True,
            max_tokens=600,
            client=client,
            sleep_fn=sleep_fn,
        )
        try:
            parsed_retry = parse_and_validate_job_json(raw_second)
            return {
                "structured": parsed_retry,
                "structured_status": "ok_after_retry",
                "structured_error": None,
                "raw_model_output": None,
            }
        except InvalidStructuredOutput as second_err:
            return {
                "structured": None,
                "structured_status": "flagged",
                "structured_error": f"Model output flagged after retry: {second_err}",
                "raw_model_output": raw_second[:4000],
            }
