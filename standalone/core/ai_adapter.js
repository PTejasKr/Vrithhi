import { CLASSIFICATIONS, UNAVAILABLE } from "./constants.js";

export const AI_MODES = Object.freeze({
  NOT_CONFIGURED: "NOT_CONFIGURED",
  NVIDIA_NIM_CLOUD: "NVIDIA_NIM_CLOUD",
  NVIDIA_NIM_LOCAL: "NVIDIA_NIM_LOCAL",
  OPENAI_COMPATIBLE: "OPENAI_COMPATIBLE",
});

export function resolveChatEndpoint(aiConfig = {}) {
  const mode = aiConfig.mode || AI_MODES.NOT_CONFIGURED;
  if (mode === AI_MODES.NOT_CONFIGURED) return null;
  let raw = "";
  if (mode === AI_MODES.NVIDIA_NIM_CLOUD) {
    raw = (aiConfig.endpointUrl || "https://integrate.api.nvidia.com/v1").replace(/\/$/, "");
  } else if (mode === AI_MODES.NVIDIA_NIM_LOCAL) {
    raw = (aiConfig.endpointUrl || "http://localhost:8000/v1").replace(/\/$/, "");
  } else {
    raw = (aiConfig.endpointUrl || "").replace(/\/$/, "");
  }
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    const isLocal = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
      return null;
    }
  } catch {
    return null;
  }
  return raw;
}

function hashText(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `in_${h.toString(16)}`;
}

/**
 * Validates structured LLM extraction output against Section 11.4 JSON contract.
 */
export function validateLlmExtractionPayload(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  if (typeof obj.summary !== "string" || obj.summary.trim().length === 0) return false;
  if (typeof obj.primary_classification !== "string" || !CLASSIFICATIONS.includes(obj.primary_classification)) {
    return false;
  }
  if (!Array.isArray(obj.required_skills) || !Array.isArray(obj.preferred_skills)) return false;
  return true;
}

/**
 * Verifies availability of configured OpenAI-compatible / NVIDIA NIM endpoint (`GET /v1/models`).
 */
export async function verifyInferenceEndpoint(aiConfig, fetchImpl = fetch) {
  const baseUrl = resolveChatEndpoint(aiConfig);
  if (!baseUrl) {
    return { ok: false, status: "NOT_CONFIGURED", message: "AI inference is not configured (deterministic mode active)." };
  }
  try {
    const headers = { Accept: "application/json" };
    if (aiConfig.apiKey) headers.Authorization = `Bearer ${aiConfig.apiKey}`;
    const res = await fetchImpl(`${baseUrl}/models`, { headers });
    if (!res.ok) {
      return { ok: false, status: "ERROR", message: `Endpoint returned HTTP ${res.status}` };
    }
    const data = await res.json().catch(() => ({}));
    const models = Array.isArray(data.data) ? data.data.map((m) => m.id).slice(0, 15) : [];
    return { ok: true, status: "CONFIGURED", models, message: `Connected (${models.length} model(s) listed)` };
  } catch (err) {
    return { ok: false, status: "UNREACHABLE", message: err.message || "Connection failed" };
  }
}

/**
 * Performs optional structured extraction through an OpenAI-compatible / NVIDIA NIM endpoint.
 * Enforces input minimization, input-hash caching, daily token budgets, JSON schema validation,
 * single retry, and deterministic fallback.
 */
export async function runStructuredLlmExtraction({
  job,
  description,
  aiConfig = {},
  usageState = {},
  cacheState = {},
  fetchImpl = fetch,
}) {
  const baseUrl = resolveChatEndpoint(aiConfig);
  if (!baseUrl || !aiConfig.modelId) {
    return { status: "NOT_CONFIGURED", enriched: null, usedCache: false };
  }

  const today = new Date().toISOString().slice(0, 10);
  if (usageState.date !== today) {
    usageState.date = today;
    usageState.tokensPrompt = 0;
    usageState.tokensCompletion = 0;
    usageState.calls = 0;
    usageState.cachedHits = 0;
  }

  const budget = Number(aiConfig.dailyTokenBudget || 25000);
  if (usageState.tokensPrompt + usageState.tokensCompletion >= budget) {
    return { status: "BUDGET_EXCEEDED", enriched: null, usedCache: false };
  }

  // Minimize data sent to inference: never include user credentials, personal data, or unrelated fields
  const minimalExcerpt = String(description?.original_text || "").slice(0, 6000);
  const inputHash = hashText(`${aiConfig.modelId}|v1|${job.title}|${minimalExcerpt}`);
  if (cacheState[inputHash]) {
    usageState.cachedHits += 1;
    return { status: "CACHED", enriched: cacheState[inputHash], usedCache: true };
  }

  const promptPayload = {
    title: job.title,
    company: job.company?.name || UNAVAILABLE,
    excerpt: minimalExcerpt,
  };

  const systemPrompt = [
    "You are Vritthi's structured job intelligence parser.",
    "Extract facts strictly from the provided job excerpt. Never invent skills, salaries, or contacts.",
    `Return ONLY valid JSON matching this schema: {"summary": string, "primary_classification": one of ${JSON.stringify(CLASSIFICATIONS)}, "required_skills": string[], "preferred_skills": string[], "fresher_reasoning": string}.`,
  ].join(" ");

  const headers = { "Content-Type": "application/json" };
  if (aiConfig.apiKey) headers.Authorization = `Bearer ${aiConfig.apiKey}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    const startMs = Date.now();
    try {
      const res = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: aiConfig.modelId,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: JSON.stringify(promptPayload) },
          ],
          temperature: Number(aiConfig.temperature ?? 0.1),
          max_tokens: Number(aiConfig.maxTokens ?? 900),
        }),
      });
      if (!res.ok) {
        return { status: "HTTP_ERROR", error: `HTTP ${res.status}`, enriched: null };
      }
      const json = await res.json();
      const rawContent = json.choices?.[0]?.message?.content || "";
      const cleaned = rawContent.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const parsed = JSON.parse(cleaned);

      usageState.calls += 1;
      usageState.tokensPrompt += Number(json.usage?.prompt_tokens || 0);
      usageState.tokensCompletion += Number(json.usage?.completion_tokens || 0);

      if (validateLlmExtractionPayload(parsed)) {
        const result = {
          ...parsed,
          model_id: aiConfig.modelId,
          prompt_version: "v1.0",
          input_hash: inputHash,
          latency_ms: Date.now() - startMs,
        };
        cacheState[inputHash] = result;
        return { status: "OK", enriched: result, usedCache: false };
      }
    } catch {
      // Retry once per Section 11.4, then fall back cleanly
    }
  }

  return { status: "SCHEMA_INVALID_FALLBACK", enriched: null, usedCache: false };
}
