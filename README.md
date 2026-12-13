# Vritthi

AI-assisted job listing capture and shared token-budget guard, built with a Dockerized FastAPI backend and a minimal Manifest V3 Chrome extension using **your own API key** from any OpenAI-compatible provider (plus an Anthropic native adapter).

---

## Quick Start (Under 5 Commands)

```bash
cp .env.example .env
# Edit .env: set VRITTHI_TOKEN and ENCRYPTION_KEY (commands are inside .env.example)
docker compose up -d --build
# Open Chrome -> chrome://extensions -> Developer mode -> Load unpacked -> select ./extension
```

Or generate keys and start on Linux/macOS/Windows PowerShell:

```powershell
Copy-Item .env.example .env
python -c "import secrets; from cryptography.fernet import Fernet; print('VRITTHI_TOKEN=' + secrets.token_urlsafe(32)); print('ENCRYPTION_KEY=' + Fernet.generate_key().decode())"
# Paste those two values into .env, then:
docker compose up -d --build
```

Verify the server is healthy: `curl http://localhost:8000/v1/health` -> `{"ok": true, ...}`.

---

## Connecting a Provider (Optional — Deterministic Mode Works Out of the Box)

Vritthi works immediately **with zero AI keys**: page captures (`/v1/capture`) and all 5 open job-board workers (**Remotive**, **Himalayas**, **Arbeitnow**, **Jobicy**, **Hacker News YC Jobs**) extract job titles, skills, posting dates, deadlines, HR contacts, and `.xlsx` reports deterministically.

To enable optional AI enrichment, open the Vritthi popup -> **Settings**, choose a free/open-source or hosted preset (or any OpenAI-compatible URL), paste the exact model ID and key (optional for local Ollama/Pollinations), and click **Save & test**:

| Provider | Base URL | Notes |
|---|---|---|
| **GitHub Models (free w/ PAT)** | `https://models.github.ai/inference` | Free with GitHub Personal Access Token |
| **Hugging Face Inference** | `https://router.huggingface.co/v1` | Open-weight models (`Llama`, `DeepSeek`, `Qwen`, `Mistral`) |
| **OpenRouter** | `https://openrouter.ai/api/v1` | Supports `:free` open-weight models and multi-provider routing |
| **Groq** | `https://api.groq.com/openai/v1` | Free-tier fast open-weight inference |
| **Pollinations AI** | `https://gen.pollinations.ai/v1` | Open OpenAI-compatible endpoint |
| **Ollama (local / cloud)** | `http://localhost:11434/v1` or `https://ollama.com/v1` | Zero-key local open-source runner |
| **vLLM / Local NIM** | `http://localhost:8000/v1` | Self-hosted open-source worker |
| **NVIDIA NIM (hosted)** | `https://integrate.api.nvidia.com/v1` | Requires NVIDIA API key (`build.nvidia.com`) |
| **OpenAI** | `https://api.openai.com/v1` | Standard OpenAI Chat Completions |
| **Anthropic (stretch adapter)** | `https://api.anthropic.com/v1` | Uses native `POST /v1/messages` (`x-api-key` + `anthropic-version`) |

---

## Loading the Chrome Extension & Permission Justification

1. Open `chrome://extensions` in Google Chrome.
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select the `extension/` folder.
4. Click the **Vritthi** icon -> **Settings**, enter your **Server URL** (e.g. `http://localhost:8000` or your deployed HTTPS URL) and `VRITTHI_TOKEN`, then configure your AI provider.

### Minimal MV3 Permissions Justification

| Manifest Field | Scope | Why It Is Needed |
|---|---|---|
| `activeTab` | Temporary, user-click only | Grants read access solely to the active tab when you explicitly click **Capture this page**. |
| `scripting` | On-demand injection only | Reads rendered DOM (`outerHTML` and `innerText`) on capture without running background content scripts on websites. |
| `storage` | Local extension preferences | Stores Server URL, Access Token, Provider Base URL, Model ID, Cap, Email/Webhook & consent flags. **Your LLM API key is sent once and never stored in Chrome.** |
| `alarms` | Periodic background sync | Runs scheduled Tier 1/2 job discovery alongside `chrome.runtime.onStartup` when the browser opens. |
| `downloads` | Local `.xlsx` export | Saves the generated Excel job workbook directly to Downloads when you click **Excel (.xlsx)**. |
| `identity`, `identity.email` (`optional_permissions`) | User-triggered email fill | Requested only if you click **Sign in with Chrome Email** to pre-fill your signed-in Chrome email for `.xlsx` delivery. |
| `host_permissions` | `http://localhost/*`, `http://127.0.0.1/*` | Allows immediate communication with a local Docker Compose backend. |
| `optional_host_permissions` | `https://*/*` | Never requested globally; Chrome prompts for ONLY the specific HTTPS origin you enter as your Server URL (e.g., `https://vritthi-ptk.fly.dev`). |

---

## Token Budget & Ledger Behavior

- Every AI call (`/v1/setup/test`, `/v1/capture`, schema repair retry) writes `prompt_tokens`, `completion_tokens`, `total_tokens`, `op`, `model`, `usage_source` (`provider_reported` or documented `~4 chars/token` `estimated`), and UTC timestamp to a shared SQLite `usage` ledger.
- **Pre-call budget guard:** Before sending any request to a model, Vritthi estimates prompt + `max_tokens` against your remaining UTC monthly cap (`0` = unlimited). If the call would exceed the cap—or if 100% is already reached—Vritthi refuses the call immediately with **HTTP 402** and returns the current usage summary without spending tokens.
- **Threshold warnings:** Crossing **80%** (amber bar) and **95%** (red bar) records a warning once per UTC month in-app (`GET /v1/usage`) and sends a Resend email if `RESEND_API_KEY` and `alert_email` are configured. Alert failures never fail capture requests.

---

## Hosting (Docker Compose & Fly.io)

Docker Compose (local) and Fly.io (cloud) share the same `backend/Dockerfile`:

- **Local Docker Compose:** `docker compose up -d --build` (includes `/v1/health` check and persistent `vritthi-data:/data` volume).
- **Fly.io (`fly.toml`):**
  ```bash
  fly launch --no-deploy --copy-config
  fly volumes create vritthi_data --region sin --size 1
  fly secrets set VRITTHI_TOKEN="<random-token>" ENCRYPTION_KEY="<fernet-key>"
  fly deploy --remote-only --ha=false
  # If your Fly CLI reports an IPv6 auto-allocation error on first deploy:
  fly ips allocate-v4 --shared --yes
  fly ips allocate-v6
  ```
  - Active deployment verified for this workspace: `https://vritthi-ptk.fly.dev` (`/v1/health` passing). Set your own access token with `fly secrets set VRITTHI_TOKEN="<your-token>" -a vritthi-ptk`.
- **Cloudflare Workers Free-Tier Cron & Relay (`workers/cloudflare/`):** Optional zero-cost edge cron worker (`0 */6 * * *`) that triggers `/v1/discover/run` even when Chrome is closed (`cd workers/cloudflare && npx wrangler login && npx wrangler secret put VRITTHI_TOKEN && npx wrangler deploy`).
- **Free Instance Alternative (`render.yaml`):** Included for Render Blueprint deployment (note Render's free web plan uses ephemeral disk unless a paid disk is attached).

---

## Security & Key Rotation

- **Encrypted API key at rest:** Your LLM API key is encrypted with `Fernet` (`ENCRYPTION_KEY`) before hitting SQLite and is never returned in API responses or logs.
- **Startup mismatch protection:** If encrypted credentials exist in SQLite and `ENCRYPTION_KEY` fails to decrypt them, the API refuses to start rather than silently losing data.
- **Rotating `ENCRYPTION_KEY`:**
  ```bash
  python backend/scripts/rotate_key.py --db /data/vritthi.db --old-key "<old>" --new-key "<new>"
  # Then update ENCRYPTION_KEY in .env (or fly secrets set) and restart the container.
  ```
- **Rotating `VRITTHI_TOKEN`:** Update `VRITTHI_TOKEN` in `.env` (or `fly secrets set`), restart the backend, and update **Access token** in the extension Settings.
- **Build-time secret gate:** `python scripts/check_secrets.py` fails the build if `.env`, `.db`, or real API key patterns appear anywhere in source or release archives.

---

## Management Commands

Use `make <target>` or `python scripts/vritthi.py <command>`:

| Command | Action |
|---|---|
| `start` | Build and start Docker Compose (`up -d --build`) |
| `stop` | Stop Docker Compose |
| `test` | Run backend `pytest` suite, MV3 extension JS tests, and secret scan |
| `package` | Export OpenAPI (`docs/openapi.json`), run secret scan, and build release zips + `SHA256SUMS.txt` |
| `openapi` | Regenerate `docs/openapi.json` from FastAPI |
| `reset` | Remove local SQLite data and Docker volume |

---

## Troubleshooting & Known Limits

- **Extension says "Cannot reach Vritthi server":** Confirm `docker compose ps` shows `(healthy)` on port `8000` (or verify your Fly.io URL and Chrome origin permission).
- **401 Invalid access token:** Ensure `Access token` in popup Settings matches `VRITTHI_TOKEN` in `.env` / Fly secrets.
- **402 Monthly token cap reached:** Increase `Monthly token cap` in Settings (or set `0` for unlimited) or wait for the UTC month rollover.
- **502 Provider error:** Check Base URL, exact Model ID from your provider, and API key.
- **Known scope limits (v0.3.0):** Single-user per deployment with SQLite storage; `/v1/roadmap` marks Dashboard, Excel workbook reporting, Recruiter discovery, Mailbox integration, and Multi-user accounts as unimplemented future phases. Earlier standalone client-side extension work is preserved separately under `standalone/`.
