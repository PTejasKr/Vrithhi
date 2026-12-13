import { UNAVAILABLE } from "./constants.js";

/**
 * Normalizes strings for fingerprinting and canonical comparison.
 */
export function normalizeText(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeUrl(rawUrl) {
  if (!rawUrl || rawUrl === UNAVAILABLE) return UNAVAILABLE;
  try {
    const u = new URL(rawUrl);
    u.hash = "";
    // Strip common tracking query parameters while keeping job ID params
    const trackingParams = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "ref", "gh_src"];
    for (const p of trackingParams) u.searchParams.delete(p);
    return u.toString().replace(/\/$/, "");
  } catch {
    return String(rawUrl).trim();
  }
}

/**
 * Produces a deterministic composite fingerprint from normalized company, title, location, and canonical URL.
 */
export function computeJobFingerprint(job) {
  const company = normalizeText(job.company?.name || "");
  const title = normalizeText(job.title || "");
  const loc = normalizeText(`${job.location?.city || ""} ${job.location?.country || ""} ${job.location?.remote_status || ""}`);
  const url = normalizeUrl(job.source_url);
  const base = `${company}|${title}|${loc}|${url}`;
  // Fast deterministic 64-bit FNV-1a hex digest pair
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < base.length; i++) {
    const c = base.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (c + i) & 0xff;
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return `fp_${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

/**
 * Computes TF cosine similarity between two job descriptions for duplicate detection.
 */
export function cosineTextSimilarity(textA, textB) {
  if (!textA || !textB || textA === UNAVAILABLE || textB === UNAVAILABLE) return 0;
  const tokensA = normalizeText(textA).split(" ").filter((t) => t.length > 2);
  const tokensB = normalizeText(textB).split(" ").filter((t) => t.length > 2);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const freqA = new Map();
  const freqB = new Map();
  for (const t of tokensA) freqA.set(t, (freqA.get(t) || 0) + 1);
  for (const t of tokensB) freqB.set(t, (freqB.get(t) || 0) + 1);

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [term, count] of freqA.entries()) {
    normA += count * count;
    if (freqB.has(term)) dot += count * freqB.get(term);
  }
  for (const count of freqB.values()) normB += count * count;
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Checks whether `candidateJob` duplicates an existing canonical job.
 * Per FR-2.3: Duplicates are linked to `canonical_job_id` and NEVER deleted; source info is retained.
 * @returns {{ isDuplicate: boolean, canonicalJobId: string | null, reason: string | null, similarity: number }}
 */
export function findDuplicateCanonical(
  candidateJob,
  candidateDesc,
  existingJobsMap = {},
  existingDescsMap = {},
  similarityThreshold = 0.85
) {
  const candidateFp = computeJobFingerprint(candidateJob);
  const candNormUrl = normalizeUrl(candidateJob.source_url);
  const candCompany = normalizeText(candidateJob.company?.name);
  const candTitle = normalizeText(candidateJob.title);

  for (const existing of Object.values(existingJobsMap)) {
    if (existing.canonical_job_id) continue; // Only link to canonical records

    // 1. Exact external_id + source_id match
    if (
      candidateJob.external_id &&
      existing.external_id &&
      candidateJob.source_id === existing.source_id &&
      candidateJob.external_id === existing.external_id
    ) {
      return {
        isDuplicate: true,
        canonicalJobId: existing.id,
        reason: "Exact source external ID match",
        similarity: 1,
      };
    }

    // 2. Exact normalized URL or fingerprint match
    if (
      existing.fingerprint === candidateFp ||
      (candNormUrl !== UNAVAILABLE && normalizeUrl(existing.source_url) === candNormUrl)
    ) {
      return {
        isDuplicate: true,
        canonicalJobId: existing.id,
        reason: "Exact normalized URL / composite fingerprint match",
        similarity: 1,
      };
    }

    // 3. Same company + near-identical title + high text similarity
    const exCompany = normalizeText(existing.company?.name);
    const exTitle = normalizeText(existing.title);
    if (
      candCompany &&
      candCompany !== UNAVAILABLE &&
      candCompany === exCompany &&
      candTitle === exTitle
    ) {
      const existingDesc = existingDescsMap[existing.id];
      const sim = cosineTextSimilarity(candidateDesc?.original_text, existingDesc?.original_text);
      if (sim >= similarityThreshold || (!candidateDesc?.original_text && !existingDesc?.original_text)) {
        return {
          isDuplicate: true,
          canonicalJobId: existing.id,
          reason: `Matched company & title with description similarity ${(sim * 100).toFixed(0)}%`,
          similarity: Number(sim.toFixed(2)),
        };
      }
    }
  }

  return { isDuplicate: false, canonicalJobId: null, reason: null, similarity: 0 };
}
