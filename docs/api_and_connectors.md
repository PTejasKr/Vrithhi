# Vritthi Connectors, Source Policy & AI Adapter Specification (`docs/api_and_connectors.md`)

## 1. Verified Source Acquisition Tiers (Section 6 & 19.3)

All integrated public endpoints were checked against current official public API conventions before implementation:

| Source ID | Tier | Endpoint | Auth | Documented Terms & Compliance Notes |
|---|---|---|---|---|
| `remotive` | **Tier 2** | `GET https://remotive.com/api/remote-jobs` | None (Public JSON) | **Mandatory Attribution:** Must link back to original Remotive URL and name Remotive as source. No downstream re-syndication to external job boards. Poll responsibly (cache/rate-limit). |
| `himalayas` | **Tier 2** | `GET https://himalayas.app/jobs/api` & `/jobs/api/search` | None (Optional Bearer token) | **Mandatory Attribution:** Visible link back to `himalayas.app` canonical listing (`guid`/`himalayasUrl`). Preserve `applicationLink` unchanged. Update expired listings promptly (`expiryDate`). No re-aggregation. |
| `greenhouse` | **Tier 1/2** | `GET https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs?content=true` | None (Public board read) | Official public Greenhouse Job Board API for reading published listings of user-specified company board tokens. Rate-limit requests politely. |
| `lever` | **Tier 1/2** | `GET https://api.lever.co/v0/postings/{clientname}?mode=json` | None (Public postings read) | Official Lever Postings API for published company roles. Requires user-granted extension host permission (`https://api.lever.co/*`). |
| `ashby` | **Tier 1/2** | `GET https://api.ashbyhq.com/posting-api/job-board/{clientname}?includeCompensation=true` | None (Public posting API) | Official Ashby public job board endpoint returning structured job metadata and optional compensation tiers (`includeCompensation=true`). |
| `user_capture` | **Tier 4** | Active browser tab via user click (`activeTab`) | User-initiated only | Captures only visible content on the currently open tab. Zero background crawling. Allowed on Restricted domains **only** when actively viewed and clicked by the user. |
| `manual_url` | **Tier 1–3** | User-submitted URL | Explicit user action | Validates URL against Restricted domain blocklist (`linkedin.com`, `indeed.com`, `glassdoor.*`, `naukri.com`, `foundit.*`, `internshala.com`, `instagram.com`). Restricted URLs are rejected for background fetch and directed to Tier 4 active-tab capture. |

---

## 2. Connector Contract (Section 6.2)

Every connector registers in `ConnectorRegistry` and implements:
- `id`, `name`, `tier`, `attributionPolicy`, `requiredOrigins`
- `fetch_listings({ since, cursor, query, targetId, fetchImpl })`
- `parse(rawListing, context)` -> normalized canonical `Job` + `JobDescription` + provenance
- `extract_description(rawListing)` -> verbatim text + plain text conversion
- `paginate(params)` -> bounded pagination respecting rate limits
- `health_check(storageState)` -> `{ status, lastRunAt, lastSuccessAt, lastError }`

---

## 3. Extension Internal Message Bus Contract

Messages exchanged between Popup / Side Panel / Service Worker via `chrome.runtime.sendMessage`:

| Message Type | Payload | Response `{ ok, data, error }` |
|---|---|---|
| `VRITTHI_GET_STATE` | `{ profileId? }` | Full isolated workspace snapshot for active profile |
| `VRITTHI_CAPTURE_ACTIVE_TAB` | `{ mode: 'job' \| 'social' \| 'contacts', tabId? }` | Extracted + classified + scored canonical record + duplicate status |
| `VRITTHI_SUBMIT_URL` | `{ url }` | Policy check result; fetches and processes if permitted Tier 1–3 |
| `VRITTHI_RUN_CONNECTORS` | `{ sourceIds?: string[] }` | Per-source sync counts, errors, and updated health records |
| `VRITTHI_RECALCULATE_SCORES` | `{ weights? }` | Recalculates all 5 scores across stored jobs without re-fetching |
| `VRITTHI_SAVE_JOB` / `VRITTHI_UNSAVE_JOB` | `{ jobId, note? }` | Updates saved list |
| `VRITTHI_UPSERT_APPLICATION` | `{ application }` | Creates/updates tracked application |
| `VRITTHI_UPDATE_CONTACT_VERIFICATION` | `{ contactId, verification_status, basis }` | Enforces verification state rules & writes audit log |
| `VRITTHI_GENERATE_OUTREACH` | `{ jobId, templateType, contactId? }` | Creates unapproved draft grounded in job + profile |
| `VRITTHI_APPROVE_OUTREACH` | `{ draftId, editedSubject, editedBody, action }` | Marks explicitly approved + logs dispatch intent (`mailto:` / `copy`) |
| `VRITTHI_EXPORT_REPORT` | `{ format: 'xlsx' \| 'csv', sheetKey? }` | Generates workbook or CSV payload + archive companion if `>32,767` chars |
| `VRITTHI_MANAGE_PROFILE` | `{ action, profile? }` | Create/switch/export/delete isolated user profiles |

---

## 4. AI Inference Adapter Specification (Section 11)

- **Default State:** `NOT_CONFIGURED` (deterministic pipeline only; zero silent network or paid API usage).
- **Verified OpenAI-Compatible / NVIDIA NIM Interface:**
  - Cloud NIM Endpoint: `https://integrate.api.nvidia.com/v1/chat/completions`
  - Self-Hosted NIM Endpoint: `http://localhost:8000/v1/chat/completions`
  - Authentication: `Authorization: Bearer <API_KEY>` (stored only in user's local Chrome profile settings; never logged or sent to third parties).
  - Payload Controls: Strict JSON schema response prompt + deterministic validation + single retry on malformed JSON + SHA-256 input-hash cache + daily token budget cap + strict exclusion of credentials/cookies/personal secrets.
