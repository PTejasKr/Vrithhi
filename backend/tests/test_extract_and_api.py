"""Phase 4 tests: Extraction fixtures (JSON-LD, article, empty, JS-rendered) & FastAPI routes (auth, 402, CORS)."""

import json
import os
import tempfile

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from app import extract, main, security, store

VALID_JOB_JSON = json.dumps({
    "title": "Junior Backend Developer",
    "company": "NorthStar Systems",
    "location": "Remote (India)",
    "remote": "yes",
    "employment_type": "Full-time",
    "experience_min_years": 0,
    "fresher_accepted": "yes",
    "required_skills": ["Python", "SQL"],
    "application_instructions": "Apply online",
    "summary": "Entry-level remote Python backend role open to freshers.",
})


def test_extract_fixture_jsonld_article_empty_and_js_rendered(monkeypatch):
    monkeypatch.setenv("MODEL_INPUT_CHAR_LIMIT", "12000")

    # 1. schema.org JobPosting JSON-LD fixture
    jsonld_html = """
    <html><head>
      <script type="application/ld+json">
      {
        "@context": "https://schema.org/",
        "@type": "JobPosting",
        "title": "Graduate Software Engineer",
        "hiringOrganization": {"@type": "Organization", "name": "Orbit Tech"},
        "employmentType": "FULL_TIME",
        "description": "<p>Freshers welcome! Python and SQL required.</p>"
      }
      </script>
    </head><body><main><p>Freshers welcome! Python and SQL required.</p></main></body></html>
    """
    res_ld = extract.extract(jsonld_html, None, "https://example.org/jobs/1")
    assert res_ld["method"] == "json-ld"
    assert res_ld["structured_postings"][0]["title"] == "Graduate Software Engineer"
    assert res_ld["structured_postings"][0]["company"] == "Orbit Tech"
    assert res_ld["hints"]["fresher_mentioned"] is True

    # 2. Standard article HTML fixture (trafilatura) with >12,000 chars preserves full original text
    long_body = ("Responsibilities: Build Python APIs and PostgreSQL queries. " * 400).strip()
    assert len(long_body) > 12000
    article_html = f"<html><body><article><h1>Backend Role</h1><p>{long_body}</p></article></body></html>"
    res_art = extract.extract(article_html, None, "https://example.org/jobs/2")
    assert res_art["method"] == "page-text"
    assert res_art["full_text_chars"] > 12000
    assert res_art["model_input_limit"] == 12000
    assert res_art["text_sent_to_model_chars"] == 12000
    assert len(res_art["page_text"]) == res_art["full_text_chars"]

    # 3. Empty HTML fixture
    res_empty = extract.extract("<html><body></body></html>", "", "https://example.org/empty")
    assert res_empty["method"] == "empty"
    assert res_empty["page_text"] == ""

    # 4. JS-rendered SPA DOM fallback (trafilatura strips empty script shell, rendered text preserved)
    js_shell_html = "<html><body><div id='root'></div><script>window.__APP__={};</script></body></html>"
    rendered_text = "Frontend Intern at PixelCraft\n0-1 years experience\nApply with GitHub portfolio."
    res_js = extract.extract(js_shell_html, rendered_text, "https://example.org/spa-job")
    assert res_js["method"] == "rendered-text"
    assert "Frontend Intern at PixelCraft" in res_js["page_text"]


@pytest.fixture
def api_client(monkeypatch):
    key = Fernet.generate_key().decode("utf-8")
    with tempfile.TemporaryDirectory() as tmp:
        monkeypatch.setenv("VRITTHI_DB", os.path.join(tmp, "api_test.db"))
        monkeypatch.setenv("ENCRYPTION_KEY", key)
        monkeypatch.setenv("VRITTHI_TOKEN", "test-access-token")
        monkeypatch.setenv("RATE_LIMIT_PER_MIN", "100")
        security.rate_limiter.reset()
        with TestClient(main.app) as client:
            yield client


def test_api_auth_setup_capture_usage_and_402_budget_stop(api_client, monkeypatch):
    # Health is public
    h = api_client.get("/v1/health")
    assert h.status_code == 200
    assert h.json()["ok"] is True

    # Auth required on protected routes
    assert api_client.get("/v1/usage").status_code == 401
    assert api_client.get("/v1/usage", headers={"X-Vritthi-Token": "wrong"}).status_code == 401

    headers = {"X-Vritthi-Token": "test-access-token"}

    # Setup endpoint encrypts key and never echoes api_key back
    setup_res = api_client.post(
        "/v1/setup",
        headers=headers,
        json={
            "base_url": "https://api.openai.com/v1",
            "chat_model": "gpt-4o-mini",
            "api_key": "sk-test-api-key-placeholder",
            "monthly_token_cap": 900,
        },
    )
    assert setup_res.status_code == 200
    assert "sk-test-api-key-placeholder" not in setup_res.text

    # Mock LLM HTTP calls in capture and test
    async def mock_complete(self, **kwargs):
        if kwargs["max_tokens"] == 1:
            return "OK", 5, 1, 6, "provider_reported"
        return VALID_JOB_JSON, 120, 80, 200, "provider_reported"

    monkeypatch.setattr(main.llm.OpenAICompatibleAdapter, "complete", mock_complete)

    test_res = api_client.post("/v1/setup/test", headers=headers)
    assert test_res.status_code == 200
    assert test_res.json()["reply"] == "OK"

    # Capture persists full text & returns usage
    cap_res = api_client.post(
        "/v1/capture",
        headers=headers,
        json={
            "url": "https://example.org/jobs/junior",
            "text": "Junior Backend Developer at NorthStar Systems. Freshers welcome. Remote.",
        },
    )
    assert cap_res.status_code == 200
    body = cap_res.json()
    assert body["is_listing"] is True
    assert body["structured"]["title"] == "Junior Backend Developer"
    assert body["usage"]["used"] == 206
    assert body["model_input_limit"] == 12000

    # Verify capture persisted in DB with full original text
    stored = api_client.get(f"/v1/captures/{body['capture_id']}", headers=headers)
    assert stored.status_code == 200
    assert "Junior Backend Developer at NorthStar Systems" in stored.json()["full_text"]

    # Exceeding monthly cap (used=206, cap=700, est_in + 600 > 700) returns HTTP 402 BEFORE calling LLM
    over_res = api_client.post(
        "/v1/capture",
        headers=headers,
        json={"url": "https://example.org/jobs/over", "text": "Another job description " * 50},
    )
    assert over_res.status_code == 402
    assert over_res.json()["error"] == "token_budget_exhausted"
    assert over_res.json()["usage"]["used"] == 206  # Zero overspent!


def test_cors_blocks_unlisted_web_origin_and_allows_chrome_extension(api_client):
    good = api_client.options(
        "/v1/usage",
        headers={
            "Origin": "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert good.headers.get("access-control-allow-origin") == "chrome-extension://abcdefghijklmnopabcdefghijklmnop"

    bad = api_client.options(
        "/v1/usage",
        headers={
            "Origin": "https://evil.example.com",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert "access-control-allow-origin" not in bad.headers
