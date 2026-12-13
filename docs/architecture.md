# Vritthi Architecture Specification (Standalone Chrome Extension)

## 1. Architectural Overview

Vritthi is structured as a lightweight, zero-bundler **Manifest V3 Chrome Extension** (`extension/`) using pure ES Modules, HTML, and CSS, paired with deterministic development verification tools (`tests/`, `directives/`, `execution/`).

### 1.1 Component Separation (Modularity Principle 4.6 & 19.8)

| Layer | Directory / Files | Responsibility |
|---|---|---|
| **Core Intelligence Engine** | `extension/core/*.js` | Pure, stateless ES modules (no DOM or Chrome API hard-coupling) for schema validation, provenance, deterministic extraction, 9-class fresher classification, normalization/deduplication, 5-score matching, contact verification rules, outreach grounding, and OOXML `.xlsx`/CSV export. Runs identically in Chrome Service Worker, Side Panel, and Node.js test runner. |
| **Connectors & AI Adapters** | `extension/core/connectors.js`, `extension/core/ai_adapter.js` | Registry-backed Tier 1/2 connectors implementing `fetch_listings`, `parse`, `extract_description`, `paginate`, and `health_check`, plus a provider-independent Inference Adapter (`NOT_CONFIGURED` by default, optional OpenAI-compatible / NVIDIA NIM). |
| **Persistence & Isolation** | `extension/core/storage.js` | Versioned multi-profile storage manager backed by `chrome.storage.local` (with an in-memory adapter for unit tests), guaranteeing strict key isolation per user profile, settings, audit logs, and AI usage tracking. |
| **MV3 Runtime & Capture** | `extension/background/service_worker.js`, `extension/content/capture.js` | Handles `chrome.alarms` background sync (when Chrome is open and host permissions granted), daily expiry sweeps, follow-up reminder notifications, and on-demand script injection via `activeTab` + `scripting`. |
| **Presentation (Editorial Light UI)** | `extension/ui/popup.*`, `extension/ui/sidepanel.*` | Compact Action Popup for 1-click active-tab capture & live scoring; Side Panel workspace for full job intelligence, 4-listing comparison, contacts, social discovery, tracker, approval-gated outreach, reports, and settings. |

---

## 2. Logical Flow

```
Active Tab (User Click) ──► Popup / Side Panel
                                │
                                ▼ (activeTab / granted origin)
                        content/capture.js (DOM / JSON-LD / Visible Text)
                                │
Tier 1/2 Feeds (Alarms) ────────┼──► background/service_worker.js
Manual URL (Policy Check) ──────┘           │
                                            ▼
    ┌───────────────────────────────────────────────────────────────────┐
    │  DISCOVER -> EXTRACT (Deterministic / Optional LLM) -> NORMALIZE  │
    │  -> DEDUPLICATE -> CLASSIFY (9 classes) -> VERIFY CONTACTS        │
    │  -> SCORE (5 metrics) -> STORE (Profile-Isolated)                 │
    └───────────────────────────────────────────────────────────────────┘
                                            │
                        ┌───────────────────┴───────────────────┐
                        ▼                                       ▼
               Side Panel Views                        Exporter (.xlsx / .csv)
        (Jobs, Compare, Contacts, Tracker,            (10-Sheet OOXML Workbook
             Approval-Gated Outreach)                  + >32,767 char companion)
```

---

## 3. Permissions & Security Model (FR-9 & Section 13)

- **`permissions`:**
  - `activeTab`: Temporary access to the currently active tab *only* upon explicit user gesture (toolbar icon click).
  - `scripting`: Injects `content/capture.js` on demand instead of running persistent `<all_urls>` content scripts.
  - `sidePanel`: Hosts the full Vritthi editorial workspace alongside the user's browsing session.
  - `storage`, `unlimitedStorage`: Persists full verbatim job descriptions, contacts, audit logs, and multi-profile workspaces locally without silent truncation.
  - `alarms`, `notifications`: Runs scheduled Tier 1/2 feed syncs (if enabled), daily expiration checks, and application follow-up reminders.
- **`optional_host_permissions`:** `https://*/*`, `http://localhost/*` — never requested upfront. Specific origins are requested *only* when the user explicitly:
  1. Enables a Tier 1/2 connector (e.g., `https://remotive.com/*`, `https://himalayas.app/*`, `https://boards-api.greenhouse.io/*`, `https://api.lever.co/*`, `https://api.ashbyhq.com/*`),
  2. Submits a manual non-restricted URL for server-like fetch, or
  3. Configures an external AI inference endpoint (e.g., `https://integrate.api.nvidia.com/*`) or captures from inside the Side Panel without first clicking the toolbar popup.
- **Prohibited Actions Enforced in Code:**
  - Never calls `chrome.cookies`, never reads passwords or third-party session tokens.
  - Never injects scripts into `chrome://`, `chrome-extension://`, or Web Store URLs.
  - Never executes background crawling against Restricted domains (`linkedin.com`, `indeed.com`, `glassdoor.*`, `naukri.com`, `foundit.*`, `internshala.com`, `instagram.com`).
  - Never auto-sends outreach emails or messages.
