import {
  DEFAULT_WEIGHTS,
  RESTRICTED_DOMAINS,
  UNAVAILABLE,
  VERIFICATION_STATUS,
  APPLICATION_STATUSES,
} from "./constants.js";

/**
 * Normalizes missing string fields to the canonical "unavailable" sentinel without truncation.
 * @param {unknown} value
 * @returns {string}
 */
export function valOrUnavailable(value) {
  if (value === null || value === undefined) return UNAVAILABLE;
  const str = String(value).trim();
  return str.length > 0 ? str : UNAVAILABLE;
}

/**
 * Generates a compact collision-resistant local identifier.
 * @param {string} prefix
 * @returns {string}
 */
export function makeId(prefix = "id") {
  const rand = Math.random().toString(36).slice(2, 8);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`;
}

/**
 * Builds canonical provenance metadata required on every extracted entity.
 */
export function makeProvenance({
  source_id = "user_capture_web",
  source_tier = "Tier 4",
  source_url = UNAVAILABLE,
  retrieved_at = new Date().toISOString(),
  extracted_at = new Date().toISOString(),
  extraction_method = "deterministic",
  model_id = null,
  prompt_version = null,
  confidence = 0.85,
} = {}) {
  return {
    source_id: valOrUnavailable(source_id),
    source_tier: valOrUnavailable(source_tier),
    source_url: valOrUnavailable(source_url),
    retrieved_at,
    extracted_at,
    extraction_method,
    model_id: model_id || null,
    prompt_version: prompt_version || null,
    confidence: typeof confidence === "number" ? Number(confidence.toFixed(2)) : 0.5,
  };
}

/**
 * Evaluates a URL against Vritthi's Section 6 Source Acquisition Policy.
 * @param {string} rawUrl
 * @returns {{ valid: boolean, url: string, hostname: string, restricted: boolean, reason: string }}
 */
export function validateUrlPolicy(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return {
        valid: false,
        url: rawUrl,
        hostname: "",
        restricted: false,
        reason: "Only http:// and https:// URLs are permitted.",
      };
    }
    const host = parsed.hostname.toLowerCase();
    const isRestricted = RESTRICTED_DOMAINS.some(
      (domain) => host === domain || host.endsWith(`.${domain}`) || host.includes(domain)
    );
    return {
      valid: true,
      url: parsed.toString(),
      hostname: host,
      restricted: isRestricted,
      reason: isRestricted
        ? `${host} is a Restricted platform under Section 6. Automated background fetching is blocked; use active-tab User Capture while viewing the page.`
        : "Permitted HTTP(S) URL",
    };
  } catch {
    return {
      valid: false,
      url: String(rawUrl || ""),
      hostname: "",
      restricted: false,
      reason: "Invalid URL format.",
    };
  }
}

/**
 * Validates that Appendix A weights cover all 7 required parameters and sum to 100.
 * @param {Record<string, number>} weights
 * @returns {{ valid: boolean, total: number, error: string | null }}
 */
export function validateWeights(weights) {
  const keys = Object.keys(DEFAULT_WEIGHTS);
  if (!weights || typeof weights !== "object") {
    return { valid: false, total: 0, error: "Weights object is required." };
  }
  let total = 0;
  for (const key of keys) {
    const val = Number(weights[key]);
    if (!Number.isFinite(val) || val < 0 || val > 100) {
      return { valid: false, total: 0, error: `Invalid weight for ${key}: must be 0–100.` };
    }
    total += val;
  }
  const rounded = Math.round(total * 100) / 100;
  if (Math.abs(rounded - 100) > 0.01) {
    return {
      valid: false,
      total: rounded,
      error: `Weights must sum to 100% (currently ${rounded}%).`,
    };
  }
  return { valid: true, total: rounded, error: null };
}

/**
 * Creates a canonical Job record adhering strictly to Section 10.
 */
export function createCanonicalJob(input = {}) {
  const now = new Date().toISOString();
  const id = input.id || makeId("job");
  const companyInput = input.company || {};
  const locationInput = input.location || {};
  const expInput = input.experience || {};
  const compInput = input.compensation || {};
  const appInput = input.application || {};

  return {
    id,
    external_id: input.external_id || null,
    fingerprint: valOrUnavailable(input.fingerprint),
    canonical_job_id: input.canonical_job_id || null,
    duplicate_sources: Array.isArray(input.duplicate_sources) ? input.duplicate_sources : [],
    title: valOrUnavailable(input.title),
    title_normalized: valOrUnavailable(input.title_normalized),
    company: {
      id: companyInput.id || makeId("comp"),
      name: valOrUnavailable(companyInput.name),
      industry: valOrUnavailable(companyInput.industry),
      department: valOrUnavailable(companyInput.department),
      website: valOrUnavailable(companyInput.website),
    },
    job_category: valOrUnavailable(input.job_category),
    employment_types: Array.isArray(input.employment_types) && input.employment_types.length
      ? input.employment_types
      : [UNAVAILABLE],
    seniority: valOrUnavailable(input.seniority),
    location: {
      country: valOrUnavailable(locationInput.country),
      city: valOrUnavailable(locationInput.city),
      remote_status: valOrUnavailable(locationInput.remote_status),
      eligible_countries: Array.isArray(locationInput.eligible_countries)
        ? locationInput.eligible_countries
        : [],
      timezone_requirements: valOrUnavailable(locationInput.timezone_requirements),
      relocation: valOrUnavailable(locationInput.relocation),
    },
    experience: {
      min_years: typeof expInput.min_years === "number" ? expInput.min_years : null,
      max_years: typeof expInput.max_years === "number" ? expInput.max_years : null,
      fresher_accepted: Boolean(expInput.fresher_accepted),
      internship: Boolean(expInput.internship),
      graduate: Boolean(expInput.graduate),
      experience_preferred: Boolean(expInput.experience_preferred),
      classification: Array.isArray(expInput.classification) ? expInput.classification : [],
    },
    compensation: {
      min: typeof compInput.min === "number" ? compInput.min : null,
      max: typeof compInput.max === "number" ? compInput.max : null,
      currency: valOrUnavailable(compInput.currency),
      period: valOrUnavailable(compInput.period),
      paid_status: valOrUnavailable(compInput.paid_status),
      benefits: Array.isArray(compInput.benefits) ? compInput.benefits : [],
    },
    application: {
      url: valOrUnavailable(appInput.url || input.source_url),
      deadline: valOrUnavailable(appInput.deadline),
      procedure: valOrUnavailable(appInput.procedure),
      recruiter_instructions: valOrUnavailable(appInput.recruiter_instructions),
      required_documents: Array.isArray(appInput.required_documents)
        ? appInput.required_documents
        : [],
      assessment_info: valOrUnavailable(appInput.assessment_info),
    },
    published_at: valOrUnavailable(input.published_at),
    discovered_at: input.discovered_at || now,
    last_seen_at: input.last_seen_at || now,
    expired_at: input.expired_at || null,
    status: input.status || "active",
    source_id: valOrUnavailable(input.source_id || input.provenance?.source_id),
    source_url: valOrUnavailable(input.source_url || input.provenance?.source_url),
    provenance: input.provenance || makeProvenance(),
  };
}

/**
 * Creates a JobDescription record. Preserves `original_text` verbatim without truncation.
 */
export function createJobDescription(input = {}) {
  const tech = input.technical_requirements || {};
  return {
    job_id: input.job_id,
    original_text: typeof input.original_text === "string" && input.original_text.length > 0
      ? input.original_text
      : UNAVAILABLE,
    deterministic_summary: valOrUnavailable(input.deterministic_summary),
    ai_summary: valOrUnavailable(input.ai_summary),
    ai_summary_model_id: input.ai_summary_model_id || null,
    responsibilities: Array.isArray(input.responsibilities) ? input.responsibilities : [],
    qualifications_required: Array.isArray(input.qualifications_required)
      ? input.qualifications_required
      : [],
    qualifications_preferred: Array.isArray(input.qualifications_preferred)
      ? input.qualifications_preferred
      : [],
    degree_requirements: valOrUnavailable(input.degree_requirements),
    graduation_year_requirements: valOrUnavailable(input.graduation_year_requirements),
    certifications: Array.isArray(input.certifications) ? input.certifications : [],
    portfolio_requirements: valOrUnavailable(input.portfolio_requirements),
    technical_requirements: {
      languages: Array.isArray(tech.languages) ? tech.languages : [],
      frameworks: Array.isArray(tech.frameworks) ? tech.frameworks : [],
      libraries: Array.isArray(tech.libraries) ? tech.libraries : [],
      cloud: Array.isArray(tech.cloud) ? tech.cloud : [],
      databases: Array.isArray(tech.databases) ? tech.databases : [],
      tools: Array.isArray(tech.tools) ? tech.tools : [],
      soft_skills: Array.isArray(tech.soft_skills) ? tech.soft_skills : [],
    },
  };
}

/**
 * Creates a ContactRecord while enforcing Section 8 FR-6 verification rules.
 * Never marks VERIFIED merely from syntax or domain match.
 */
export function createContactRecord(input = {}) {
  const hasPublicEmail = Boolean(
    input.public_email && input.public_email !== UNAVAILABLE && input.public_email.includes("@")
  );
  let status = input.verification_status || VERIFICATION_STATUS.NOT_AVAILABLE;
  if (!Object.values(VERIFICATION_STATUS).includes(status)) {
    status = VERIFICATION_STATUS.UNVERIFIED;
  }
  if (status === VERIFICATION_STATUS.VERIFIED && !input.verification_basis) {
    // Refuse ungrounded VERIFIED claim per FR-6 & Acceptance Criterion 10
    status = hasPublicEmail ? VERIFICATION_STATUS.UNVERIFIED : VERIFICATION_STATUS.NOT_AVAILABLE;
  }
  if (!hasPublicEmail && !input.recruitment_email && !input.profile_url && status === VERIFICATION_STATUS.VERIFIED) {
    status = VERIFICATION_STATUS.NOT_AVAILABLE;
  }

  return {
    id: input.id || makeId("cnt"),
    full_name: valOrUnavailable(input.full_name),
    designation: valOrUnavailable(input.designation),
    role_priority_rank: typeof input.role_priority_rank === "number" ? input.role_priority_rank : 99,
    is_leadership: Boolean(input.is_leadership),
    company_name: valOrUnavailable(input.company_name),
    profile_url: valOrUnavailable(input.profile_url),
    official_contact_page: valOrUnavailable(input.official_contact_page),
    public_email: valOrUnavailable(input.public_email),
    recruitment_email: valOrUnavailable(input.recruitment_email),
    source_url: valOrUnavailable(input.source_url),
    discovered_at: input.discovered_at || new Date().toISOString(),
    verification_status: status,
    verification_basis: valOrUnavailable(input.verification_basis),
    confidence: typeof input.confidence === "number" ? Number(input.confidence.toFixed(2)) : 0.5,
    provenance: input.provenance || makeProvenance({ source_url: input.source_url }),
  };
}

export function createSocialOpportunity(input = {}) {
  const now = new Date().toISOString();
  return {
    id: input.id || makeId("soc"),
    platform: valOrUnavailable(input.platform),
    account_handle: valOrUnavailable(input.account_handle),
    display_name: valOrUnavailable(input.display_name),
    company: valOrUnavailable(input.company),
    post_url: valOrUnavailable(input.post_url),
    caption: typeof input.caption === "string" && input.caption.length > 0 ? input.caption : UNAVAILABLE,
    extracted_role: valOrUnavailable(input.extracted_role),
    contact_info: valOrUnavailable(input.contact_info),
    published_at: valOrUnavailable(input.published_at),
    captured_at: input.captured_at || now,
    verification_status: input.verification_status || VERIFICATION_STATUS.UNVERIFIED,
    linked_job_id: input.linked_job_id || null,
    provenance: input.provenance || makeProvenance({
      source_id: "user_capture_social",
      source_tier: "Tier 4",
      source_url: input.post_url,
      extraction_method: "user_capture",
    }),
  };
}

export function createJobApplication(input = {}) {
  const now = new Date().toISOString();
  const status = APPLICATION_STATUSES.includes(input.status) ? input.status : "Draft";
  return {
    id: input.id || makeId("app"),
    job_id: input.job_id || null,
    company: valOrUnavailable(input.company),
    position: valOrUnavailable(input.position),
    application_url: valOrUnavailable(input.application_url),
    application_date: input.application_date || now.slice(0, 10),
    status,
    recruiter_reference: valOrUnavailable(input.recruiter_reference),
    follow_up_date: valOrUnavailable(input.follow_up_date),
    interview_date: valOrUnavailable(input.interview_date),
    notes: typeof input.notes === "string" ? input.notes : "",
    events: Array.isArray(input.events)
      ? input.events
      : [{ timestamp: now, status, note: "Application record created" }],
    created_at: input.created_at || now,
    updated_at: now,
  };
}

export function createDefaultPreferences() {
  return {
    candidateName: "",
    candidateEmail: "",
    degree: "",
    graduationYear: "",
    experienceYears: 0,
    skills: ["JavaScript", "Python", "SQL", "Git"],
    preferredLocations: ["Remote", "India"],
    remotePreference: "remote_or_hybrid",
    timezone: "UTC+05:30",
    minAlertScore: 70,
    maxListingsPerDigest: 20,
    includeContactsInDigest: true,
    includeSocialInDigest: true,
    weights: { ...DEFAULT_WEIGHTS },
    connectors: {
      remotive: { enabled: false, query: "software", syncIntervalMinutes: 120 },
      himalayas: { enabled: false, query: "", syncIntervalMinutes: 120 },
      greenhouse: { enabled: false, boardTokens: [], syncIntervalMinutes: 120 },
      lever: { enabled: false, clientSlugs: [], syncIntervalMinutes: 120 },
      ashby: { enabled: false, boardNames: [], syncIntervalMinutes: 120 },
    },
    aiConfig: {
      mode: "NOT_CONFIGURED", // "NOT_CONFIGURED" | "NVIDIA_NIM_CLOUD" | "NVIDIA_NIM_LOCAL" | "OPENAI_COMPATIBLE"
      endpointUrl: "",
      modelId: "",
      apiKey: "",
      dailyTokenBudget: 25000,
      temperature: 0.1,
      maxTokens: 1200,
    },
  };
}
