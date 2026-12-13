import { classifyJob } from "./classifier.js";
import { ConnectorRegistry, markExpiredFromFeed } from "./connectors.js";
import { UNAVAILABLE } from "./constants.js";
import { extractJobIntelligence } from "./extractor.js";
import { computeJobFingerprint, findDuplicateCanonical } from "./normalizer.js";
import { makeId, validateUrlPolicy } from "./schema.js";
import { scoreJob } from "./scorer.js";
import { runStructuredLlmExtraction } from "./ai_adapter.js";

/**
 * Ingests a parsed job package into profile data with deduplication, optional AI enrichment,
 * classification, scoring, and contact linking.
 */
export async function ingestJobPackage({ data, extracted, fetchImpl = fetch }) {
  const { job, description, contacts } = extracted;
  job.fingerprint = computeJobFingerprint(job);

  // Optional BYO AI enrichment (skips immediately if NOT_CONFIGURED)
  const aiResult = await runStructuredLlmExtraction({
    job,
    description,
    aiConfig: data.preferences?.aiConfig,
    usageState: data.aiUsageRecords,
    cacheState: data.aiResponseCache,
    fetchImpl,
  });

  if (aiResult.enriched) {
    description.ai_summary = aiResult.enriched.summary;
    description.ai_summary_model_id = aiResult.enriched.model_id;
  }

  const classification = extracted.classification || classifyJob({
    title: job.title,
    originalText: description.original_text,
    experience: job.experience,
    employmentTypes: job.employment_types,
  });
  job.experience.classification = classification.all;

  // Deduplication check (links duplicates without deleting)
  const dup = findDuplicateCanonical(job, description, data.jobs, data.descriptions);
  if (dup.isDuplicate && dup.canonicalJobId) {
    job.canonical_job_id = dup.canonicalJobId;
    const canonical = data.jobs[dup.canonicalJobId];
    if (canonical) {
      canonical.last_seen_at = new Date().toISOString();
      if (!Array.isArray(canonical.duplicate_sources)) canonical.duplicate_sources = [];
      const alreadyTracked = canonical.duplicate_sources.some(
        (ds) => ds.source_url === job.source_url && ds.source_id === job.source_id
      );
      if (!alreadyTracked) {
        canonical.duplicate_sources.push({
          duplicate_job_id: job.id,
          source_id: job.source_id,
          source_url: job.source_url,
          reason: dup.reason,
          linked_at: new Date().toISOString(),
        });
      }
    }
  }

  // Persist job, description, classification, contacts
  data.jobs[job.id] = job;
  data.descriptions[job.id] = description;
  data.classifications[job.id] = classification;

  const linkedContacts = [];
  for (const contact of contacts || []) {
    const existing = Object.values(data.contacts).find(
      (c) =>
        (c.public_email !== UNAVAILABLE && c.public_email === contact.public_email) ||
        (c.recruitment_email !== UNAVAILABLE && c.recruitment_email === contact.recruitment_email) ||
        (c.full_name !== UNAVAILABLE && c.full_name === contact.full_name && c.company_name === contact.company_name)
    );
    const savedContact = existing || contact;
    if (!existing) data.contacts[savedContact.id] = savedContact;

    const alreadyLinked = data.jobRecruiterLinks.some(
      (l) => l.jobId === job.id && l.contactId === savedContact.id
    );
    if (!alreadyLinked) {
      data.jobRecruiterLinks.push({ jobId: job.id, contactId: savedContact.id, relationship: savedContact.designation });
    }
    linkedContacts.push(savedContact);
  }

  const score = scoreJob({
    job,
    description,
    classification,
    contactsForJob: linkedContacts,
    preferences: data.preferences,
  });
  data.scores[job.id] = score;

  return { job, description, classification, score, duplicate: dup, contacts: linkedContacts, aiStatus: aiResult.status };
}

/**
 * Validates and processes a manually submitted URL under the Section 6 Source Acquisition Policy.
 */
export async function submitManualUrl({ data, rawUrl, fetchImpl = fetch }) {
  const policy = validateUrlPolicy(rawUrl);
  if (!policy.valid || policy.restricted) {
    return { ok: false, error: policy.reason, policy };
  }

  const res = await fetchImpl(policy.url);
  if (!res.ok) {
    return { ok: false, error: `Failed to fetch URL (HTTP ${res.status})` };
  }
  const html = await res.text();
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : "Captured Web Role";

  const extracted = extractJobIntelligence({
    url: policy.url,
    title: pageTitle,
    html,
    sourceId: "manual_url_submit",
    sourceTier: "Tier 3",
    extractionMethod: "manual",
  });

  const result = await ingestJobPackage({ data, extracted, fetchImpl });
  return { ok: true, result };
}

/**
 * Executes enabled Tier 1/2 connectors with failure isolation and updates source health/runs.
 */
export async function runEnabledConnectors({ data, sourceIds = null, fetchImpl = fetch }) {
  const configs = data.preferences?.connectors || {};
  const runResults = [];
  const nowIso = new Date().toISOString();

  for (const [id, connector] of ConnectorRegistry.entries()) {
    if (sourceIds && !sourceIds.includes(id)) continue;
    const cfg = configs[id];
    if (!cfg || !cfg.enabled) continue;

    const startedAt = new Date().toISOString();
    let fetchedCount = 0;
    let addedCount = 0;
    let duplicateCount = 0;
    let expiredCount = 0;
    let errorMsg = null;

    try {
      const targets =
        id === "greenhouse" ? (cfg.boardTokens || []) :
        id === "lever" ? (cfg.clientSlugs || []) :
        id === "ashby" ? (cfg.boardNames || []) :
        [null];

      const activeExternalIds = new Set();

      for (const targetId of targets) {
        const { items } = await connector.fetch_listings({
          query: cfg.query || "",
          targetId,
          limit: 25,
          fetchImpl,
        });
        fetchedCount += items.length;
        for (const raw of items) {
          const extracted = connector.parse(raw, { retrievedAt: startedAt });
          if (extracted.job.external_id) activeExternalIds.add(extracted.job.external_id);
          const ingested = await ingestJobPackage({ data, extracted, fetchImpl });
          if (ingested.duplicate.isDuplicate) duplicateCount += 1;
          else addedCount += 1;
        }
      }

      if (id === "remotive" || id === "himalayas") {
        expiredCount = markExpiredFromFeed(data.jobs, id, activeExternalIds, nowIso);
      }

      data.sourceHealth[id] = {
        source_id: id,
        status: "HEALTHY",
        lastRunAt: startedAt,
        lastSuccessAt: new Date().toISOString(),
        lastError: null,
      };
    } catch (err) {
      errorMsg = err.message || "Connector fetch error";
      data.sourceHealth[id] = {
        source_id: id,
        status: "DEGRADED",
        lastRunAt: startedAt,
        lastSuccessAt: data.sourceHealth[id]?.lastSuccessAt || null,
        lastError: errorMsg,
      };
    }

    const summary = {
      id: makeId("run"),
      source_id: id,
      timestamp: startedAt,
      endedAt: new Date().toISOString(),
      fetchedCount,
      addedCount,
      duplicateCount,
      expiredCount,
      status: errorMsg ? "FAILED" : "SUCCEEDED",
      error: errorMsg,
    };
    data.sourceRuns.unshift(summary);
    runResults.push(summary);
  }

  if (data.sourceRuns.length > 100) data.sourceRuns = data.sourceRuns.slice(0, 100);
  return runResults;
}

/**
 * Generates an in-extension daily digest summary with follow-up reminders and high-scoring jobs (FR-12).
 */
export function buildDailyDigest(data) {
  const prefs = data.preferences || {};
  const minScore = Number(prefs.minAlertScore ?? 70);
  const maxItems = Number(prefs.maxListingsPerDigest ?? 20);
  const today = new Date().toISOString().slice(0, 10);

  const canonicalJobs = Object.values(data.jobs || {}).filter((j) => !j.canonical_job_id && j.status === "active");
  const topJobs = canonicalJobs
    .map((job) => ({
      job,
      score: data.scores?.[job.id]?.overall_relevance ?? 0,
      fresherScore: data.scores?.[job.id]?.fresher_compatibility ?? 0,
      classification: data.classifications?.[job.id]?.primary || UNAVAILABLE,
    }))
    .filter((entry) => entry.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxItems);

  const dueFollowUps = Object.values(data.applications || {}).filter(
    (app) => app.follow_up_date && app.follow_up_date !== UNAVAILABLE && app.follow_up_date <= today &&
      !["Offer", "Rejected", "Withdrawn"].includes(app.status)
  );

  const idempotencyKey = `digest_${today}`;
  const alreadyLogged = (data.notificationLogs || []).some((n) => n.idempotency_key === idempotencyKey);
  if (!alreadyLogged) {
    data.notificationLogs.unshift({
      id: makeId("ntf"),
      idempotency_key: idempotencyKey,
      generated_at: new Date().toISOString(),
      high_priority_count: topJobs.length,
      follow_ups_due: dueFollowUps.length,
      status: "GENERATED_IN_APP",
    });
    if (data.notificationLogs.length > 60) data.notificationLogs = data.notificationLogs.slice(0, 60);
  }

  return {
    date: today,
    topJobs,
    dueFollowUps,
    contactsCount: Object.keys(data.contacts || {}).length,
    socialCount: Object.keys(data.socialOpportunities || {}).length,
  };
}
