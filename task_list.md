# Vritthi Implementation Plan (`task_list.md`)

**Starting Point:** `vritthi-package.zip` (v0.2) + `Vritthi_Platform_Specification.md` (v2.0)  
**Target Release:** v0.4.0 (Set-and-Forget Neo-Candy Edition: Startup Discovery + Excel HR/Deadline Reports + Email/Webhook Delivery + Docker/Fly.io Backend)  
**Last Updated:** 2026-12-14

---

## Step 0: Inspection, Verified Documentation & Deviations

### 1. Existing Repository & v0.2 Inspection Summary (`2026-12-13`)
- **Existing Repository (`c:\Users\punya\Desktop\vrithhi`):**
  - Currently contains an earlier standalone client-side MV3 extension (`extension/core/*`, `extension/ui/sidepanel.*`, `tests/*.test.js`, `docs/*`, `directives/*`, `execution/*`, `package.json`) built before `vritthi-package.zip` (v0.2) was provided.
  - No `.git` repository is initialized (`NO_GIT_REPO`).
  - Host tools verified: `Python 3.14.10`, `Node v26.12.1`, `Docker 29.10.1`, `Docker Compose v5.8.1` (note: Docker Desktop Linux daemon is currently stopped on this host).
  - Host Python has `cryptography`, `httpx`, `pydantic`, `uvicorn`, `pytest`, `jsonschema`, `lxml`; `fastapi`, `trafilatura`, and `extruct` are not yet installed globally on host Python (will be installed in a local `.venv` and inside the Docker image).
- **v0.2 Package (`vritthi-package.zip`) Gaps Identified:**
  1. **Security & Hardening:** No CORS allow-list, no rate limiting, non-timing-safe token comparison, no startup refusal or key-rotation script on `ENCRYPTION_KEY` mismatch, no secret-leak check in packaging, `host_permissions` in extension includes broad `https://*/*`.
  2. **Ledger & Budget Guard:** `usage` table lacks `prompt_tokens`, `completion_tokens`, and `usage_source` (`provider_reported` vs `estimated`); uses local DST-sensitive `time.localtime()` instead of UTC month boundaries; no tests for 80%/95% once-per-month deduplication, 100% HTTP `402` pre-call guard, or month rollover.
  3. **Extraction & Persistence:** `extract.py` discards extension plain `text` when `trafilatura.extract()` returns empty on `html`; skips LLM analysis if JSON-LD exists but `trafilatura` returns empty; no `captures` table storing the full original text and `model_input_limit` record.
  4. **Structured AI Output:** No JSON schema validation; no single retry + explicit flagging on invalid output.
  5. **Multi-Provider & Email:** Connection test uses `max_tokens=5` instead of a 1-token call; no Anthropic native adapter interface; `alerts.py` omits Resend's required `User-Agent` header for direct HTTP calls and `Idempotency-Key`.
  6. **Chrome Extension UI:** `#bar` progress fill does not change color at 80%/95% (only `.dot` does); extension sends HTML slice only without `document.body.innerText` plain-text fallback; missing visible non-listing state and clear network/auth/402/502 error handling; missing icons and permission justification in README.
  7. **Distribution & Testing:** `docker-compose.yml` lacks a `healthcheck`; missing `Makefile`/scripts, `INSTALL.md`, generated `docs/openapi.json`, reproducible release zip with `SHA256SUMS.txt`, and automated test suite + `TEST_REPORT.md`.

### 2. Verified Official Documentation (`2026-12-13`)

| Component | Verified Endpoint / API Contract | Verified Details | Date Checked |
|---|---|---|---|
| **OpenAI** | `POST https://api.openai.com/v1/chat/completions` | `Authorization: Bearer <key>`, OpenAI Chat Completions JSON schema (`response_format: {"type": "json_object"}`) | `2026-12-13` |
| **NVIDIA NIM (Hosted)** | `POST https://integrate.api.nvidia.com/v1/chat/completions` | OpenAI-compatible base `https://integrate.api.nvidia.com/v1`, `Authorization: Bearer <key>` | `2026-12-13` |
| **NVIDIA NIM (Self-Hosted)** | `POST http://<host>:8000/v1/chat/completions` | OpenAI-compatible base `http://localhost:8000/v1`, auth optional unless configured | `2026-12-13` |
| **Groq** | `POST https://api.groq.com/openai/v1/chat/completions` | OpenAI-compatible base `https://api.groq.com/openai/v1`, `Authorization: Bearer <key>` | `2026-12-13` |
| **OpenRouter** | `POST https://openrouter.ai/api/v1/chat/completions` | OpenAI-compatible base `https://openrouter.ai/api/v1`, `Authorization: Bearer <key>`, optional `HTTP-Referer` / `X-Title` | `2026-12-13` |
| **Ollama** | `POST http://localhost:11434/v1/chat/completions` (local) / `https://ollama.com/v1/chat/completions` (cloud) | OpenAI-compatible `/v1`; local ignores placeholder Bearer key, cloud requires `Authorization: Bearer <key>` | `2026-12-13` |
| **vLLM** | `POST http://localhost:8000/v1/chat/completions` | OpenAI-compatible `/v1`; Bearer key required only if launched with `--api-key` | `2026-12-13` |
| **Anthropic Native (Stretch)** | `POST https://api.anthropic.com/v1/messages` | Headers: `x-api-key: <key>`, `anthropic-version: 2023-06-01`, `content-type: application/json` | `2026-12-13` |
| **Resend Email API** | `POST https://api.resend.com/emails` | Headers: `Authorization: Bearer <key>`, `Content-Type: application/json`, **`User-Agent`** required on direct HTTP calls (prevents `403` code `1010`), optional `Idempotency-Key` (`<=256` chars); `200` returns `{"id": "..."}`; `429`/`5xx` retryable | `2026-12-13` |
| **extruct** | `extruct.extract(html, base_url=url, syntaxes=["json-ld"])` | Returns `{"json-ld": [...]}` list of parsed JSON-LD dictionaries; `base_url` resolves relative URLs | `2026-12-13` |
| **trafilatura** | `trafilatura.extract(html, url=url, include_comments=False, favor_recall=True)` | Returns extracted main content string or `None`; `favor_recall=True` prevents dropping sparse job content; `include_comments=False` omits comment blocks | `2026-12-13` |

### 3. Deviations & Repository Notes (Step 0.4)
- **Prior Turn 1 Files in Workspace:** This repository currently holds an earlier standalone-only extension (`extension/core/*`, `sidepanel.*`, `tests/*.test.js`). Per the v0.2 brief and Working Rules (*"Keep scope to what is described here. Dashboard, Excel reporting, recruiter discovery, mailbox integration, and multi-user accounts are future phases"*), continuing from `vritthi-package.zip` (v0.2) requires replacing the oversized standalone `extension/` with the v0.2 minimal MV3 popup extension (eliminating unused `sidePanel`/`alarms`/`notifications`/`unlimitedStorage` permissions) and adding the `backend/` FastAPI service. Before deleting or archiving Turn 1 files, this deviation is flagged in Open Questions below.
- **Docker Daemon Offline:** `docker info` reports the Docker Desktop daemon is currently stopped on the host machine; live `docker compose up` smoke testing cannot run until Docker Desktop is started, though `Dockerfile`, `docker-compose.yml`, and local Python tests can be built and verified.
- **Anthropic `anthropic-version` Note:** Official Anthropic documentation references `2023-06-01` as the long-standing core Messages API version alongside newer dated versions; adapter should expose `ANTHROPIC_VERSION` defaulting to `2023-06-01` (configurable via env/adapter).
- **Live Provider Testing:** No live provider or Resend API keys are present; live tests will only run if supplied by the user, and mocked vs live results will be reported separately in `TEST_REPORT.md`.

---

## Implementation Phases

| Phase | Scope | Status | Exit Criteria |
|---|---|---|---|
| **Phase 0** | Inspect repo, v0.2 code, verify official docs, write `task_list.md` | `COMPLETED` | Plan and verified docs documented; open questions surfaced before coding |
| **Phase 1** | Repo alignment, SQLite store, Fernet encryption, startup key-check & key rotation script, CORS/auth/rate-limit | `COMPLETED` | 4/4 tests in `backend/tests/test_security_and_store.py` passed; 14/14 preserved standalone tests passed |
| **Phase 2** | Shared UTC token ledger, pre-call budget guard (HTTP `402`), 80%/95% alerts, Resend client | `COMPLETED` | 4/4 tests in `backend/tests/test_ledger_and_alerts.py` passed (math, 80%/95% 1x/month, 100% 402 guard, rollover, Resend headers & failure safety) |
| **Phase 3** | Multi-provider LLM adapter (OpenAI-compatible + Anthropic stretch) & JSON schema validation + retry/flagging | `COMPLETED` | 6/6 tests in `backend/tests/test_llm_and_schema.py` passed (1-token ping, 429/500 backoff, 400 JSON fallback, retry/flagging, Anthropic stretch) |
| **Phase 4** | Extraction pipeline (`extruct` -> `trafilatura` -> extension `text`), HR/date/category classification, full-text storage & model-limit tracking | `COMPLETED` | 24/24 backend pytest tests pass across store, ledger, LLM, extraction, Excel generation, Recents 24h filtering, auth, CORS, rate-limit, and HTTP 402 |
| **Phase 5** | Soft Rounded Neo-Candy MV3 Chrome extension (`Main` ultra-minimal permissions + `Recents 24h` tab with category filter + Book/Gear capsule + `background.js`) + JS tests | `COMPLETED` | 8/8 MV3 extension tests pass (`tests/extension_popup.test.mjs`) + virtual browser Chromium E2E checks pass |
| **Phase 6** | Docker Compose + healthcheck, `.env.example`, Makefile/scripts, secret-scan check, reproducible release zip + checksums | `COMPLETED` | `docker-compose.yml`, `backend/Dockerfile`, `fly.toml` (`https://vritthi-ptk.fly.dev` live & healthy on v0.4.0), `render.yaml`, `scripts/check_secrets.py`, reproducible release zip + `SHA256SUMS.txt` |
| **Phase 7** | `README.md`, `INSTALL.md`, generated `docs/openapi.json`, `TEST_REPORT.md`, final verification | `COMPLETED` | `README.md`, `INSTALL.md`, `docs/openapi.json`, `TEST_REPORT.md` generated; all automated mocked/unit/API/extension/virtual-browser suites and secret scan pass |

---

## Open Questions (Step 0)
1. **Prior Turn 1 standalone files in this workspace (`extension/core/*`, `sidepanel.*`, `tests/*.test.js`):** Should I remove/replace them cleanly with the v0.2 `backend/` + minimal MV3 `extension/` structure (or move the Turn 1 files into an `archive/standalone-v1/` folder so nothing is lost while keeping the release zip strictly scoped to v0.2)?
2. **Docker Desktop & Live Testing:** Do you want to start Docker Desktop for a live `docker compose up` check during Phase 6, and will you supply a test API key (or keep all verification mocked/fixture-based per Requirement I)?
3. **Host Python Dependencies:** Should I create an isolated Python `.venv` inside the repo (excluded from git and release zip) to install `fastapi`, `trafilatura`, `extruct`, `httpx`, `cryptography`, and `pytest` for running the automated backend test suite locally?
