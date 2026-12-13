import { UNAVAILABLE } from "./constants.js";
import { extractJobIntelligence } from "./extractor.js";
import { classifyJob } from "./classifier.js";

/**
 * Implements Section 6.2 Connector Contract:
 * - fetch_listings(params)
 * - parse(rawListing, context)
 * - extract_description(rawListing)
 * - paginate(params)
 * - health_check(healthMap)
 * Includes polite rate limiting, exponential backoff, and failure isolation.
 */

async function fetchJsonWithRetry(url, { fetchImpl = fetch, headers = {}, retries = 2, baseDelayMs = 400 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(url, {
        headers: { Accept: "application/json", ...headers },
      });
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`HTTP ${res.status} from ${url}`);
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      return await res.json();
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, attempt)));
      }
    }
  }
  throw lastError;
}

function finalizeParsedRecord(extracted, extra = {}) {
  if (extra.published_at) extracted.job.published_at = extra.published_at;
  if (extra.application_url) extracted.job.application.url = extra.application_url;
  const classification = classifyJob({
    title: extracted.job.title,
    originalText: extracted.description.original_text,
    experience: extracted.job.experience,
    employmentTypes: extracted.job.employment_types,
  });
  extracted.job.experience.classification = classification.all;
  return { ...extracted, classification };
}

export const RemotiveConnector = {
  id: "remotive",
  name: "Remotive Public API",
  tier: "Tier 2",
  requiredOrigins: ["https://remotive.com/*"],
  attributionPolicy: "Mandatory attribution: link back to original Remotive URL and name Remotive as source; no re-syndication.",

  async fetch_listings({ query = "", limit = 25, fetchImpl = fetch } = {}) {
    const params = new URLSearchParams();
    if (query) params.set("search", query);
    if (limit) params.set("limit", String(limit));
    const url = `https://remotive.com/api/remote-jobs${params.toString() ? `?${params.toString()}` : ""}`;
    const payload = await fetchJsonWithRetry(url, { fetchImpl });
    return {
      items: Array.isArray(payload.jobs) ? payload.jobs.slice(0, limit) : [],
      nextCursor: null,
    };
  },

  extract_description(raw) {
    return raw.description || "";
  },

  parse(raw, { retrievedAt = new Date().toISOString() } = {}) {
    const extracted = extractJobIntelligence({
      url: raw.url || "https://remotive.com",
      title: raw.title,
      html: this.extract_description(raw),
      companyName: raw.company_name,
      rawLocation: raw.candidate_required_location || "Remote",
      sourceId: this.id,
      sourceTier: this.tier,
      extractionMethod: "deterministic",
      retrievedAt,
      publishedAt: raw.publication_date || UNAVAILABLE,
      externalId: String(raw.id || ""),
      applicationUrl: raw.url,
    });
    if (raw.salary) {
      extracted.job.compensation.paid_status = "paid";
    }
    if (raw.job_type) {
      extracted.job.employment_types = [raw.job_type.replace(/_/g, "-")];
    }
    return finalizeParsedRecord(extracted, { published_at: raw.publication_date });
  },

  async paginate(opts) {
    return this.fetch_listings(opts);
  },

  health_check(healthMap = {}) {
    return healthMap[this.id] || { source_id: this.id, status: "NOT_RUN", lastRunAt: null, lastSuccessAt: null, lastError: null };
  },
};

export const HimalayasConnector = {
  id: "himalayas",
  name: "Himalayas Remote Jobs API",
  tier: "Tier 2",
  requiredOrigins: ["https://himalayas.app/*"],
  attributionPolicy: "Mandatory attribution: visible link to himalayas.app listing and preserve applicationLink unchanged.",

  async fetch_listings({ query = "", cursor = 0, limit = 20, fetchImpl = fetch } = {}) {
    const endpoint = query
      ? `https://himalayas.app/jobs/api/search?q=${encodeURIComponent(query)}&limit=${limit}`
      : `https://himalayas.app/jobs/api?limit=${limit}&offset=${cursor}`;
    const payload = await fetchJsonWithRetry(endpoint, { fetchImpl });
    const items = Array.isArray(payload.jobs) ? payload.jobs : [];
    return {
      items: items.slice(0, limit),
      nextCursor: payload.nextCursor ?? null,
    };
  },

  extract_description(raw) {
    return raw.description || raw.excerpt || "";
  },

  parse(raw, { retrievedAt = new Date().toISOString() } = {}) {
    const canonicalUrl = raw.guid || raw.himalayasUrl || raw.applicationLink || "https://himalayas.app";
    const locParts = Array.isArray(raw.locationRestrictions) && raw.locationRestrictions.length
      ? raw.locationRestrictions.join(", ")
      : "Worldwide Remote";
    const extracted = extractJobIntelligence({
      url: canonicalUrl,
      title: raw.title,
      html: this.extract_description(raw),
      companyName: raw.companyName,
      rawLocation: locParts,
      sourceId: this.id,
      sourceTier: this.tier,
      extractionMethod: "deterministic",
      retrievedAt,
      publishedAt: raw.pubDate || UNAVAILABLE,
      externalId: String(raw.guid || raw.id || raw.title),
      applicationUrl: raw.applicationLink || canonicalUrl,
    });
    if (typeof raw.minSalary === "number") extracted.job.compensation.min = raw.minSalary;
    if (typeof raw.maxSalary === "number") extracted.job.compensation.max = raw.maxSalary;
    if (raw.currency) extracted.job.compensation.currency = raw.currency;
    if (raw.salaryPeriod) extracted.job.compensation.period = raw.salaryPeriod;
    if (Array.isArray(raw.locationRestrictions)) {
      extracted.job.location.eligible_countries = raw.locationRestrictions;
    }
    if (Array.isArray(raw.timezoneRestrictions) && raw.timezoneRestrictions.length) {
      extracted.job.location.timezone_requirements = raw.timezoneRestrictions.join(", ");
    }
    return finalizeParsedRecord(extracted, {
      published_at: raw.pubDate,
      application_url: raw.applicationLink || canonicalUrl,
    });
  },

  async paginate(opts) {
    return this.fetch_listings(opts);
  },

  health_check(healthMap = {}) {
    return healthMap[this.id] || { source_id: this.id, status: "NOT_RUN", lastRunAt: null, lastSuccessAt: null, lastError: null };
  },
};

export const GreenhouseConnector = {
  id: "greenhouse",
  name: "Greenhouse Job Board API",
  tier: "Tier 1",
  requiredOrigins: ["https://boards-api.greenhouse.io/*"],
  attributionPolicy: "Official public Greenhouse Job Board API for user-configured company board tokens.",

  async fetch_listings({ targetId, limit = 50, fetchImpl = fetch } = {}) {
    if (!targetId) return { items: [], nextCursor: null };
    const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(targetId)}/jobs?content=true`;
    const payload = await fetchJsonWithRetry(url, { fetchImpl });
    const items = Array.isArray(payload.jobs) ? payload.jobs.slice(0, limit) : [];
    return { items: items.map((j) => ({ ...j, _boardToken: targetId })), nextCursor: null };
  },

  extract_description(raw) {
    return raw.content || "";
  },

  parse(raw, { retrievedAt = new Date().toISOString() } = {}) {
    const companyName = raw._boardToken || UNAVAILABLE;
    const extracted = extractJobIntelligence({
      url: raw.absolute_url || UNAVAILABLE,
      title: raw.title,
      html: this.extract_description(raw),
      companyName,
      rawLocation: raw.location?.name || "",
      sourceId: this.id,
      sourceTier: this.tier,
      extractionMethod: "deterministic",
      retrievedAt,
      publishedAt: raw.updated_at || UNAVAILABLE,
      externalId: String(raw.id || ""),
      applicationUrl: raw.absolute_url,
    });
    if (Array.isArray(raw.departments) && raw.departments[0]?.name) {
      extracted.job.company.department = raw.departments[0].name;
    }
    return finalizeParsedRecord(extracted);
  },

  async paginate(opts) {
    return this.fetch_listings(opts);
  },

  health_check(healthMap = {}) {
    return healthMap[this.id] || { source_id: this.id, status: "NOT_RUN", lastRunAt: null, lastSuccessAt: null, lastError: null };
  },
};

export const LeverConnector = {
  id: "lever",
  name: "Lever Postings API",
  tier: "Tier 1",
  requiredOrigins: ["https://api.lever.co/*"],
  attributionPolicy: "Official public Lever Postings API for published openings.",

  async fetch_listings({ targetId, limit = 50, fetchImpl = fetch } = {}) {
    if (!targetId) return { items: [], nextCursor: null };
    const url = `https://api.lever.co/v0/postings/${encodeURIComponent(targetId)}?mode=json`;
    const payload = await fetchJsonWithRetry(url, { fetchImpl });
    const items = Array.isArray(payload) ? payload.slice(0, limit) : [];
    return { items: items.map((j) => ({ ...j, _clientSlug: targetId })), nextCursor: null };
  },

  extract_description(raw) {
    const lists = Array.isArray(raw.lists)
      ? raw.lists.map((l) => `${l.text}\n${l.content || ""}`).join("\n\n")
      : "";
    return `${raw.descriptionPlain || raw.description || ""}\n\n${lists}\n\n${raw.additionalPlain || raw.additional || ""}`.trim();
  },

  parse(raw, { retrievedAt = new Date().toISOString() } = {}) {
    const extracted = extractJobIntelligence({
      url: raw.hostedUrl || UNAVAILABLE,
      title: raw.text,
      html: this.extract_description(raw),
      companyName: raw._clientSlug || UNAVAILABLE,
      rawLocation: raw.categories?.location || "",
      sourceId: this.id,
      sourceTier: this.tier,
      extractionMethod: "deterministic",
      retrievedAt,
      publishedAt: raw.createdAt ? new Date(raw.createdAt).toISOString() : UNAVAILABLE,
      externalId: String(raw.id || ""),
      applicationUrl: raw.applyUrl || raw.hostedUrl,
    });
    if (raw.categories?.team || raw.categories?.department) {
      extracted.job.company.department = raw.categories.team || raw.categories.department;
    }
    if (raw.workplaceType) {
      extracted.job.location.remote_status = raw.workplaceType.toLowerCase();
    }
    return finalizeParsedRecord(extracted);
  },

  async paginate(opts) {
    return this.fetch_listings(opts);
  },

  health_check(healthMap = {}) {
    return healthMap[this.id] || { source_id: this.id, status: "NOT_RUN", lastRunAt: null, lastSuccessAt: null, lastError: null };
  },
};

export const AshbyConnector = {
  id: "ashby",
  name: "Ashby Job Board API",
  tier: "Tier 1",
  requiredOrigins: ["https://api.ashbyhq.com/*"],
  attributionPolicy: "Official public Ashby Job Board API with optional compensation tiers.",

  async fetch_listings({ targetId, limit = 50, fetchImpl = fetch } = {}) {
    if (!targetId) return { items: [], nextCursor: null };
    const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(targetId)}?includeCompensation=true`;
    const payload = await fetchJsonWithRetry(url, { fetchImpl });
    const items = Array.isArray(payload.jobs) ? payload.jobs.slice(0, limit) : [];
    return { items: items.map((j) => ({ ...j, _boardName: targetId })), nextCursor: null };
  },

  extract_description(raw) {
    return raw.descriptionHtml || raw.descriptionPlain || "";
  },

  parse(raw, { retrievedAt = new Date().toISOString() } = {}) {
    const extracted = extractJobIntelligence({
      url: raw.jobUrl || raw.applyUrl || UNAVAILABLE,
      title: raw.title,
      html: this.extract_description(raw),
      companyName: raw._boardName || UNAVAILABLE,
      rawLocation: raw.location || (raw.isRemote ? "Remote" : ""),
      sourceId: this.id,
      sourceTier: this.tier,
      extractionMethod: "deterministic",
      retrievedAt,
      publishedAt: raw.publishedAt || UNAVAILABLE,
      externalId: String(raw.id || raw.jobUrl || ""),
      applicationUrl: raw.applyUrl || raw.jobUrl,
    });
    if (raw.department) extracted.job.company.department = raw.department;
    if (raw.isRemote === true) extracted.job.location.remote_status = "remote";
    const tierComp = raw.compensation?.compensationTierSummary;
    if (tierComp && extracted.job.compensation.paid_status === UNAVAILABLE) {
      extracted.job.compensation.paid_status = "paid";
    }
    return finalizeParsedRecord(extracted);
  },

  async paginate(opts) {
    return this.fetch_listings(opts);
  },

  health_check(healthMap = {}) {
    return healthMap[this.id] || { source_id: this.id, status: "NOT_RUN", lastRunAt: null, lastSuccessAt: null, lastError: null };
  },
};

export const ConnectorRegistry = new Map([
  [RemotiveConnector.id, RemotiveConnector],
  [HimalayasConnector.id, HimalayasConnector],
  [GreenhouseConnector.id, GreenhouseConnector],
  [LeverConnector.id, LeverConnector],
  [AshbyConnector.id, AshbyConnector],
]);

/**
 * Marks listings from a synced source as expired when absent from a full feed re-crawl (FR-1.3).
 */
export function markExpiredFromFeed(existingJobsMap, sourceId, activeExternalIds, nowIso = new Date().toISOString()) {
  if (!activeExternalIds || activeExternalIds.size === 0) return 0;
  let expiredCount = 0;
  for (const job of Object.values(existingJobsMap)) {
    if (job.source_id === sourceId && job.status === "active" && job.external_id) {
      if (!activeExternalIds.has(job.external_id)) {
        job.status = "expired";
        job.expired_at = nowIso;
        expiredCount += 1;
      } else {
        job.last_seen_at = nowIso;
      }
    }
  }
  return expiredCount;
}
