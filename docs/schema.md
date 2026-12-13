# Vritthi Canonical Data Schema (`docs/schema.md`)

All entities stored in `chrome.storage.local` follow strict schema rules:
1. **No silent blanks or guessing:** Missing fields are explicitly stored as `"unavailable"` (string fields) or `null` (numeric/nullable relational references).
2. **No truncation:** `JobDescription.original_text` preserves the complete captured text verbatim.
3. **Provenance everywhere:** Every record stores `source_id`, `source_url`, `retrieved_at`, `extracted_at`, `extraction_method` (`"deterministic" | "llm" | "user_capture" | "manual"`), and `model_id` / `prompt_version` when LLM enrichment is applied.

---

## 1. Profile Partitioning

Every user profile (`UserProfile`) owns isolated storage keys:
- `vritthi_profiles`: Global registry `{ activeProfileId, profiles: [{ id, name, rolePersona, createdAt }] }`
- `vritthi_data_<profileId>`: Isolated tenant bundle containing:
  - `preferences`: Candidate profile (`name`, `email`, `degree`, `graduationYear`, `experienceYears`, `skills[]`, `preferredLocations[]`, `remotePreference`, `timezone`, `weights`, `aiConfig`, `notificationPrefs`)
  - `jobs`: Map of `jobId -> Job`
  - `descriptions`: Map of `jobId -> JobDescription`
  - `classifications`: Map of `jobId -> JobClassification`
  - `scores`: Map of `jobId -> JobMatchScores`
  - `contacts`: Map of `contactId -> ContactRecord`
  - `jobRecruiterLinks`: Array of `{ jobId, contactId, relationship }`
  - `socialOpportunities`: Map of `socialId -> SocialOpportunity`
  - `savedJobs`: Map of `jobId -> { jobId, savedAt, note }`
  - `applications`: Map of `applicationId -> JobApplication`
  - `outreachDrafts`: Map of `draftId -> OutreachDraft`
  - `sourceHealth`: Map of `sourceId -> SourceHealthRecord`
  - `sourceRuns`: Bounded recent history of discovery runs
  - `notificationLogs`: Digest/reminder log entries with idempotency keys
  - `auditLogs`: Authentication/profile, capture, verification, export, and approval events
  - `aiUsageRecords`: `{ date, tokensPrompt, tokensCompletion, calls, cachedHits, modelId }`

---

## 2. Core Entity Contracts

### 2.1 `Job`
```json
{
  "id": "job_...",
  "fingerprint": "sha256_or_normalized_composite",
  "canonical_job_id": null,
  "duplicate_sources": [],
  "title": "Software Engineer Intern",
  "title_normalized": "software engineer intern",
  "company": {
    "id": "comp_...",
    "name": "Acme Labs",
    "industry": "unavailable",
    "department": "Engineering",
    "website": "unavailable"
  },
  "job_category": "Software Engineering",
  "employment_types": ["Internship"],
  "seniority": "Entry-level",
  "location": {
    "country": "India",
    "city": "Bengaluru",
    "remote_status": "hybrid",
    "eligible_countries": ["India"],
    "timezone_requirements": "unavailable",
    "relocation": "unavailable"
  },
  "experience": {
    "min_years": 0,
    "max_years": 1,
    "fresher_accepted": true,
    "internship": true,
    "graduate": true,
    "experience_preferred": false,
    "classification": ["Internship", "Explicitly accepts freshers"]
  },
  "compensation": {
    "min": null,
    "max": null,
    "currency": "unavailable",
    "period": "unavailable",
    "paid_status": "unavailable",
    "benefits": []
  },
  "application": {
    "url": "https://...",
    "deadline": "unavailable",
    "procedure": "unavailable",
    "recruiter_instructions": "unavailable",
    "required_documents": [],
    "assessment_info": "unavailable"
  },
  "published_at": "unavailable",
  "discovered_at": "2026-12-13T14:00:00.000Z",
  "last_seen_at": "2026-12-13T14:00:00.000Z",
  "expired_at": null,
  "status": "active",
  "provenance": {
    "source_id": "user_capture_web",
    "source_tier": "Tier 4",
    "source_url": "https://...",
    "retrieved_at": "2026-12-13T14:00:00.000Z",
    "extracted_at": "2026-12-13T14:00:00.000Z",
    "extraction_method": "user_capture",
    "model_id": null,
    "prompt_version": null,
    "confidence": 0.9
  }
}
```

### 2.2 `JobDescription`
```json
{
  "job_id": "job_...",
  "original_text": "<verbatim complete description text>",
  "deterministic_summary": "...",
  "ai_summary": "unavailable",
  "ai_summary_model_id": null,
  "responsibilities": [],
  "qualifications_required": [],
  "qualifications_preferred": [],
  "degree_requirements": "unavailable",
  "graduation_year_requirements": "unavailable",
  "certifications": [],
  "portfolio_requirements": "unavailable",
  "technical_requirements": {
    "languages": ["Python", "JavaScript"],
    "frameworks": ["FastAPI", "React"],
    "libraries": [],
    "cloud": [],
    "databases": ["PostgreSQL"],
    "tools": ["Git"],
    "soft_skills": []
  }
}
```

### 2.3 `JobClassification` (9 Classes)
Allowed primary/secondary classifications:
1. `Explicitly accepts freshers`
2. `0–1 years experience`
3. `0–2 years experience`
4. `Entry-level`
5. `Internship`
6. `Graduate trainee`
7. `Apprenticeship`
8. `Experience preferred, not mandatory`
9. `Experienced candidates only`

Stored with `{ primary, secondary[], evidence: [{ label, snippet, rule_id, method, confidence }], confidence }`.

### 2.4 `JobMatchScores` & Appendix A Weights
Five separate scores (0–100), each with plain-language `explanations`:
- `overall_relevance`
- `fresher_compatibility`
- `technical_skills_match`
- `remote_compatibility`
- `experience_compatibility`

Default weights (must sum to `100`):
- `technical_skills`: `25`
- `fresher_compatibility`: `20`
- `remote_eligibility`: `15`
- `experience_compatibility`: `10`
- `company_credibility`: `10`
- `job_recency`: `10`
- `contact_availability`: `10`

### 2.5 `ContactRecord` & Verification States
- Priority roles: `founder`, `co-founder`, `CEO`, `CTO`, `head of engineering`, `engineering manager`, `head of talent acquisition`, `technical recruiter`, `HR manager`, `recruitment team`.
- `verification_status`: `"VERIFIED"` | `"UNVERIFIED"` | `"NOT_AVAILABLE"`
- Rule: Valid email syntax or matching company domain NEVER upgrades a contact to `VERIFIED` alone; `VERIFIED` requires explicit public publication on an official company/canonical job source or explicit confirmed verification record with source URL & basis.

### 2.6 `JobApplication` & `OutreachDraft`
- Application statuses: `Draft`, `Applied`, `Assessment`, `Interview`, `Offer`, `Rejected`, `Withdrawn`, `No Response`.
- Outreach draft types: `founder_outreach`, `ceo_introduction`, `cto_technical_introduction`, `hr_internship_application`, `technical_recruiter_introduction`, `job_application_email`, `linkedin_outreach`, `follow_up`.
- Approval gate: `approved: boolean`, `approved_at: string | null`, `sent_via: string | null`, `sent_at: string | null`.
