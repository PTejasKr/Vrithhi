# Vritthi Test Report (`TEST_REPORT.md`)

**Version:** 0.4.0  
**Date:** 2026-12-14  
**Environment:** Windows 11, Python 3.12.10 (`.venv`), Node.js v26.12.1, Fly.io CLI v0.4.87

---

## 1. Automated Mocked & Unit Tests (Passed)

### 1.1 Backend Suite (`pytest backend/tests -v`) — 31/31 Passed

| Test File | Test Name | Mode | Status |
|---|---|---|---|
| `backend/tests/test_discovery_excel_delivery.py` | `test_extract_hr_and_dates_extracts_public_details_and_never_fabricates` | Unit | **PASSED** |
| `backend/tests/test_discovery_excel_delivery.py` | `test_excel_report_contains_required_columns_hyperlinks_and_overflow_archive` | Unit (`openpyxl`) | **PASSED** |
| `backend/tests/test_discovery_excel_delivery.py` | `test_smart_delivery_auto_detects_email_vs_webhook` | Mocked HTTP (`MockTransport`) | **PASSED** |
| `backend/tests/test_discovery_excel_delivery.py` | `test_open_source_public_workers_arbeitnow_jobicy_and_hn_jobs` | Mocked HTTP (`MockTransport`) | **PASSED** |
| `backend/tests/test_discovery_excel_delivery.py` | `test_capture_works_deterministically_without_llm_key` | FastAPI `TestClient` (Zero-Key + URL Dedup) | **PASSED** |
| `backend/tests/test_discovery_excel_delivery.py` | `test_discover_run_caps_ai_enrichment_batch_without_dropping_jobs` | FastAPI `TestClient` + Mocked Connectors/LLM | **PASSED** |
| `backend/tests/test_discovery_excel_delivery.py` | `test_discover_run_deduplicates_and_generates_excel_and_delivers` | FastAPI `TestClient` + Mocked Connectors | **PASSED** |
| `backend/tests/test_discovery_excel_delivery.py` | `test_classify_role_category_covers_core_disciplines` | Unit | **PASSED** |
| `backend/tests/test_discovery_excel_delivery.py` | `test_recent_captures_24h_filter_and_api_endpoint` | SQLite + FastAPI `TestClient` | **PASSED** |
| `backend/tests/test_security_and_store.py` | `test_encrypted_api_key_round_trip_never_stores_plaintext` | Unit / SQLite | **PASSED** |
| `backend/tests/test_security_and_store.py` | `test_startup_refuses_on_encryption_key_mismatch_and_rotation_preserves_data` | Unit / SQLite | **PASSED** |
| `backend/tests/test_security_and_store.py` | `test_secret_redaction_and_rate_limiter` | Unit | **PASSED** |
| `backend/tests/test_security_and_store.py` | `test_access_token_verification` | Unit | **PASSED** |
| `backend/tests/test_security_and_store.py` | `test_secret_scanner_detects_leaked_keys_and_env_in_zip` | Unit / Zip Scan | **PASSED** |
| `backend/tests/test_security_and_store.py` | `test_ssrf_url_validation_and_placeholder_token_rejection` | Unit (SSRF / Auth) | **PASSED** |
| `backend/tests/test_security_and_store.py` | `test_excel_formula_injection_and_connector_slug_sanitization` | Unit (`openpyxl` / Connectors) | **PASSED** |
| `backend/tests/test_security_and_store.py` | `test_rate_limit_applies_before_auth_failure_and_sets_security_headers` | FastAPI `TestClient` | **PASSED** |
| `backend/tests/test_security_and_store.py` | `test_save_provider_preserves_existing_key_on_blank_update_and_validates_destination` | Unit / SQLite / FastAPI `TestClient` | **PASSED** |
| `backend/tests/test_ledger_and_alerts.py` | `test_ledger_records_prompt_completion_total_and_month_rollover` | Unit / SQLite | **PASSED** |
| `backend/tests/test_ledger_and_alerts.py` | `test_budget_guard_refuses_before_overspend_at_100_percent` | Unit / SQLite | **PASSED** |
| `backend/tests/test_ledger_and_alerts.py` | `test_threshold_alerts_fire_once_per_month_and_resend_headers` | Mocked Resend HTTP (`MockTransport`) | **PASSED** |
| `backend/tests/test_ledger_and_alerts.py` | `test_alert_failure_or_unconfigured_never_breaks_requests` | Mocked Resend HTTP (`500` + unconfigured) | **PASSED** |
| `backend/tests/test_llm_and_schema.py` | `test_setup_test_uses_one_token_and_records_usage` | Mocked Provider (`MockTransport`) | **PASSED** |
| `backend/tests/test_llm_and_schema.py` | `test_provider_retries_with_backoff_on_429_and_500` (429 & 500) | Mocked Provider (`MockTransport`) | **PASSED (2 cases)** |
| `backend/tests/test_llm_and_schema.py` | `test_provider_falls_back_when_json_mode_returns_400` | Mocked Provider (`MockTransport`) | **PASSED** |
| `backend/tests/test_llm_and_schema.py` | `test_invalid_json_retries_once_then_flags_and_never_accepts_bad_schema` | Mocked Provider (`MockTransport`) | **PASSED** |
| `backend/tests/test_llm_and_schema.py` | `test_anthropic_native_adapter_stretch_goal` | Mocked Anthropic HTTP (`MockTransport`) | **PASSED** |
| `backend/tests/test_extract_and_api.py` | `test_extract_fixture_jsonld_article_empty_and_js_rendered` | Fixture HTML (`extruct` + `trafilatura`) | **PASSED** |
| `backend/tests/test_extract_and_api.py` | `test_api_auth_setup_capture_usage_and_402_budget_stop` | FastAPI `TestClient` + Mocked Adapter | **PASSED** |
| `backend/tests/test_extract_and_api.py` | `test_cors_blocks_unlisted_web_origin_and_allows_chrome_extension` | FastAPI `TestClient` | **PASSED** |

### 1.2 MV3 Extension & Cloudflare Worker Suites (`node --test tests/extension_popup.test.mjs tests/cloudflare_worker.test.mjs`) — 11/11 Passed

- `usage bar displays normal, 80% warn, 95% critical, and 100% exhausted states` — **PASSED** (harness)
- `saveSettingsAndTest respects emailConsent, saves delivery settings, and NEVER stores API key locally` — **PASSED** (mocked `fetch` + memory `storage`)
- `formatCaptureConfirmation hides job card details in popup and routes them to Excel email` — **PASSED** (unit)
- `buildDiscoverPayload splits comma-separated board tokens cleanly` — **PASSED** (unit)
- `apiRequest maps offline, 401, 402, and 502 into clear user messages` — **PASSED** (mocked `fetch`)
- `popup HTML removes Vritthi naming text and puts book-with-gear capsule at bottom end` — **PASSED** (HTML markup audit)
- `Recents 24h helpers validate role categories, relative age, and category API query` — **PASSED** (unit + mocked `fetch`)
- `extension manifest respects MV3 minimal permissions and optional identity.email` — **PASSED** (manifest audit)
- `normalizeBackendBase allows HTTPS and localhost, rejects remote HTTP` (`tests/cloudflare_worker.test.mjs`) — **PASSED** (unit)
- `triggerBackendDiscovery sends open-source worker flags and X-Vritthi-Token` (`tests/cloudflare_worker.test.mjs`) — **PASSED** (mocked `fetch`)
- `worker fetch enforces auth on POST /trigger` (`tests/cloudflare_worker.test.mjs`) — **PASSED** (auth/headers)

### 1.3 Preserved Standalone v1 Suite (`standalone/` `npm test`) — 14/14 Passed

- All 14 deterministic/fixture tests in `standalone/tests/*.test.js` pass without regression.

### 1.4 Security & Build Packaging Checks — Passed

- `scripts/check_secrets.py --all` passed (`0` leaks found across backend, extension, standalone, workers, tests, docs, scripts, and both generated zips).
- `scripts/build_release.py` generated `docs/openapi.json`, `.tmp/vritthi-extension-v0.4.0.zip`, `.tmp/vritthi-release-v0.4.0.zip`, and `.tmp/SHA256SUMS.txt`.

---

## 2. Live Deployment & Live External Provider Tests

| Check | Status | Notes / Reason |
|---|---|---|
| **Fly.io Live Container Deployment (`vritthi-ptk`)** | **PASSED (LIVE)** | Built via `fly deploy --remote-only --ha=false --yes`, volume `vritthi_data` (1 GB, `sin`) attached; `GET https://vritthi-ptk.fly.dev/v1/health` returned `200 OK` (`{"ok":true,"version":"0.4.0","configured":false}`); unauthenticated `GET /v1/captures/recent?hours=24` returned `401` (`invalid access token`). |
| **Virtual Browser E2E (`scripts/verify_virtual_browser.py`)** | **PASSED (VIRTUAL CHROMIUM)** | Loaded unpacked MV3 `extension/` into Playwright Chrome for Testing 160 (`channel="chromium"`, `headless=True`) against a live local `uvicorn` FastAPI server + local test pages + mocked OpenAI/webhook HTTP server. Verified ultra-minimal Neo-Candy popup (no `"Vritthi"` text, Book+Gear capsule at bottom end), Screen Access & Email Consent controls, 1-token test, zero local API key storage, 80% amber & 95% red bars, HTTP 402 budget stop, **Recents 24h tab + Backend/Frontend/Marketing/Sales category filters**, mailed `.xlsx` containing Posting Date, Apply Date, HR Email, HR LinkedIn & Full Description, background discovery check, `.xlsx` download, and Dark Mode Neo-Candy layout. |
| **Live LLM Provider Test (`NVIDIA NIM / OpenAI / Groq / OpenRouter / Anthropic`)** | **NOT RUN** | No user-supplied live provider API key was provided in this session (per Requirement I, live provider tests run only when the user supplies a key). |
| **Live Resend Email Delivery** | **NOT RUN** | No `RESEND_API_KEY` was supplied; Resend header/error handling verified via mocked `httpx.MockTransport`. |
| **Local `docker compose up` Smoke Test** | **PASSED (LOCAL DOCKER)** | Built `vrithhi-api` from `backend/Dockerfile` via `docker compose up -d --build` (`scripts/vritthi.py start`); container `vrithhi-api-1` reported `healthy` on `0.0.0.0:8000->8000/tcp`. Verified unauthenticated `GET /v1/health` (`200`), unauthenticated `GET /v1/usage` (`401`), and authenticated `GET /v1/usage` (`200`), `GET /v1/captures/recent?hours=24` (`200`), and `GET /v1/report/xlsx` (`200`, valid `PK` `.xlsx` binary). |
