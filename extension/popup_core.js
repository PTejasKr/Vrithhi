/**
 * Pure helpers for Vritthi MV3 popup & background service worker.
 * Testable in Node without browser dependencies.
 */

export const SETTINGS_FIELDS = [
  "server",
  "token",
  "base",
  "model",
  "cap",
  "email",
  "reportDestination",
  "query",
  "greenhouseTokens",
  "leverSlugs",
  "ashbyBoards",
];

export const BOOLEAN_SETTINGS = [
  "autoCheckStartup",
  "srcRemotive",
  "srcHimalayas",
  "srcArbeitnow",
  "srcJobicy",
  "srcHackernews",
  "enrichWithAi",
  "emailConsent",
];

export const ROLE_CATEGORIES = [
  "All",
  "Backend",
  "Frontend",
  "Fullstack",
  "Data & AI",
  "DevOps & Cloud",
  "Mobile",
  "Design",
  "Product",
  "Marketing",
  "Sales",
  "QA & Security",
  "Other",
];

export const QUICK_FILTER_CATEGORIES = [
  "All",
  "Backend",
  "Frontend",
  "Fullstack",
  "Marketing",
  "Sales",
  "Data & AI",
  "Design",
  "Product",
  "DevOps & Cloud",
];

/**
 * Formats a Unix epoch seconds timestamp into a concise relative age string.
 */
export function formatRelativeAge(createdAtSec, nowSec = Date.now() / 1000) {
  if (typeof createdAtSec !== "number" || !Number.isFinite(createdAtSec)) return "";
  const diff = Math.max(0, Math.floor(nowSec - createdAtSec));
  if (diff < 60) return "Just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function splitCsv(val) {
  return String(val || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Builds the /v1/discover/run request payload from extension storage settings.
 */
export function buildDiscoverPayload(settings = {}) {
  return {
    query: String(settings.query || "").trim(),
    remotive: settings.srcRemotive !== false,
    himalayas: settings.srcHimalayas !== false,
    arbeitnow: settings.srcArbeitnow !== false,
    jobicy: settings.srcJobicy !== false,
    hackernews: settings.srcHackernews !== false,
    greenhouse_tokens: splitCsv(settings.greenhouseTokens),
    lever_slugs: splitCsv(settings.leverSlugs),
    ashby_boards: splitCsv(settings.ashbyBoards),
    limit_per_source: 8,
    enrich_with_ai: settings.enrichWithAi !== false,
  };
}

/**
 * Computes usage bar width, warning tier class ('ok' | 'warn' | 'bad'), and status text.
 */
export function computeUsageDisplay(usage) {
  if (!usage || typeof usage.used !== "number") {
    return {
      pct: 0,
      barClass: "",
      statusState: "",
      statusText: "Not connected",
      usageText: "Not connected",
      warningNote: "",
    };
  }
  const usedStr = usage.used.toLocaleString("en-US");
  if (usage.llm_configured === false && usage.used === 0) {
    return {
      pct: 0,
      barClass: "",
      statusState: "ok",
      statusText: "Ready (No-AI)",
      usageText: "Deterministic mode active (0 AI tokens)",
      warningNote: "",
    };
  }
  if (!usage.cap || usage.cap <= 0) {
    return {
      pct: 0,
      barClass: "",
      statusState: "ok",
      statusText: "Connected",
      usageText: `${usedStr} tokens used (no cap set)`,
      warningNote: "",
    };
  }

  const pct = usage.percent ?? Math.round((usage.used / usage.cap) * 1000) / 10;
  const clampedPct = Math.min(100, Math.max(0, pct));
  const capStr = usage.cap.toLocaleString("en-US");
  const usageText = `${usedStr} of ${capStr} (${pct}%)`;

  if (pct >= 100) {
    return {
      pct: 100,
      barClass: "bad",
      statusState: "bad",
      statusText: "Budget exhausted",
      usageText,
      warningNote: "Monthly token cap reached (100%). New AI calls are blocked until cap is raised.",
    };
  }
  if (pct >= 95) {
    return {
      pct: clampedPct,
      barClass: "bad",
      statusState: "bad",
      statusText: "Almost exhausted",
      usageText,
      warningNote: "Warning: 95% of monthly token cap reached.",
    };
  }
  if (pct >= 80) {
    return {
      pct: clampedPct,
      barClass: "warn",
      statusState: "warn",
      statusText: "Usage high",
      usageText,
      warningNote: "Warning: 80% of monthly token cap reached.",
    };
  }
  return {
    pct: clampedPct,
    barClass: "",
    statusState: "ok",
    statusText: "Connected",
    usageText,
    warningNote: "",
  };
}

/**
 * Computes concise Excel-delivery / capture confirmation notice (never rendering full job cards in popup).
 */
export function formatCaptureConfirmation(captureRes, destination = "") {
  if (!captureRes) return "Capture completed.";
  if (!captureRes.is_listing) {
    return "Page is not a job listing — skipped adding as job.";
  }
  const target = destination ? ` (ready for ${destination})` : " (ready in Excel)";
  return `Saved listing, dates & HR details to Excel report${target}.`;
}

/**
 * Formats visible user-facing error messages for all expected failure states.
 */
export function formatApiError(status, body, serverUrl = "") {
  const detail = typeof body?.detail === "string" ? body.detail : body?.error || "";
  if (status === 401) return "Invalid access token (401). Check Access token in Settings.";
  if (status === 402) return detail || "Monthly token budget exhausted (402).";
  if (status === 409) return detail || "Provider not configured. Open Settings and save your provider.";
  if (status === 429) return detail || "Rate limit exceeded (429). Wait a moment and retry.";
  if (status === 502) return detail || "AI provider failure (502). Check base URL, model ID, and API key.";
  if (status === 0) {
    return `Cannot reach Vritthi server${serverUrl ? ` at ${serverUrl}` : ""}. Ensure the backend is running.`;
  }
  return detail || `Server returned HTTP ${status}`;
}

/**
 * Ensures bearer tokens and API keys are never transmitted over cleartext non-local HTTP.
 */
export function normalizeSafeServerUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Server URL must be a valid https:// URL (or http://localhost).");
  }
  const isLocal = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
    throw new Error("Refusing insecure HTTP server URL. Use https:// (or http://localhost for local dev).");
  }
  return parsed.origin + parsed.pathname.replace(/\/$/, "");
}

const RETRYABLE_WAKE_STATUSES = new Set([503, 504]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Performs an authenticated JSON request against the configured Vritthi backend,
 * automatically retrying cold-start 503/504 wakeups and timeouts.
 */
export async function apiRequest(storageApi, path, opts = {}, fetchImpl = fetch) {
  const settings = await storageApi.get(["server", "token"]);
  if (!settings.server || !settings.token) {
    throw new Error("Open Settings (gear icon) and enter Server URL and Access token.");
  }
  const cleanServer = normalizeSafeServerUrl(settings.server);
  const maxRetries = Number.isInteger(opts.retries) ? opts.retries : 2;
  const baseDelayMs = typeof opts.retryDelayMs === "number" ? opts.retryDelayMs : 1500;
  const fetchOpts = { ...opts };
  delete fetchOpts.retries;
  delete fetchOpts.retryDelayMs;

  let res;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const signal =
        fetchOpts.signal ||
        (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(45000)
          : undefined);
      res = await fetchImpl(cleanServer + path, {
        ...fetchOpts,
        ...(signal ? { signal } : {}),
        headers: {
          "Content-Type": "application/json",
          "X-Vritthi-Token": settings.token,
          ...(fetchOpts.headers || {}),
        },
      });
      if (RETRYABLE_WAKE_STATUSES.has(res.status) && attempt < maxRetries) {
        await sleep(baseDelayMs * (attempt + 1));
        continue;
      }
      break;
    } catch (networkErr) {
      const isTimeout = networkErr?.name === "TimeoutError" || networkErr?.name === "AbortError";
      if (isTimeout && attempt < maxRetries) {
        await sleep(baseDelayMs * (attempt + 1));
        continue;
      }
      if (
        isTimeout ||
        networkErr instanceof TypeError ||
        /fetch|network|econnrefused/i.test(String(networkErr?.message || ""))
      ) {
        const err = new Error(formatApiError(0, null, cleanServer));
        err.status = 0;
        throw err;
      }
      throw networkErr;
    }
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(formatApiError(res.status, body, cleanServer));
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

export async function fetchRecentCaptures(
  storageApi,
  { hours = 24, category = "All", limit = 100 } = {},
  fetchImpl = fetch
) {
  const params = new URLSearchParams({
    hours: String(hours),
    category: String(category || "All"),
    limit: String(limit),
  });
  return apiRequest(storageApi, `/v1/captures/recent?${params.toString()}`, { method: "GET" }, fetchImpl);
}

/**
 * Saves non-secret settings locally (NEVER stores apikey locally) and persists config to backend.
 */
export async function saveSettingsAndTest({ storageApi, values, booleans = {}, apiKey = "", fetchImpl = fetch }) {
  const toPersist = {};
  for (const field of SETTINGS_FIELDS) {
    toPersist[field] = String(values[field] ?? "").trim();
  }
  for (const flag of BOOLEAN_SETTINGS) {
    toPersist[flag] = booleans[flag] !== undefined ? Boolean(booleans[flag]) : true;
  }
  await storageApi.set(toPersist);

  const discoveryConfig = buildDiscoverPayload(toPersist);
  const reportDestination = toPersist.emailConsent ? (toPersist.reportDestination || null) : null;

  if (Boolean(toPersist.base) !== Boolean(toPersist.model)) {
    throw new Error("Enter both Provider base URL and Chat model ID to enable AI, or clear both for zero-key mode.");
  }

  if (toPersist.base && toPersist.model) {
    const adapterType = toPersist.base.toLowerCase().includes("api.anthropic.com")
      ? "anthropic"
      : "openai_compatible";

    const setupRes = await apiRequest(
      storageApi,
      "/v1/setup",
      {
        method: "POST",
        body: JSON.stringify({
          base_url: toPersist.base,
          chat_model: toPersist.model,
          api_key: String(apiKey || ""),
          monthly_token_cap: Number(toPersist.cap) || 0,
          alert_email: toPersist.email || null,
          adapter_type: adapterType,
          report_destination: reportDestination,
          discovery_config: discoveryConfig,
        }),
      },
      fetchImpl
    );

    const testRes = await apiRequest(storageApi, "/v1/setup/test", { method: "POST" }, fetchImpl);
    return { setupRes, testRes, deliveryOnly: false };
  }

  const deliveryRes = await apiRequest(
    storageApi,
    "/v1/settings/delivery",
    {
      method: "POST",
      body: JSON.stringify({
        report_destination: reportDestination,
        discovery_config: discoveryConfig,
      }),
    },
    fetchImpl
  );
  return { setupRes: deliveryRes, testRes: null, deliveryOnly: true };
}
