/**
 * Vritthi Free-Tier Cloudflare Worker (Cron Trigger + Authenticated Relay)
 *
 * Keeps Vritthi's open public job workers (Remotive, Himalayas, Arbeitnow, Jobicy, HN Jobs)
 * running on schedule even when Chrome is closed, using Cloudflare Workers Free tier.
 *
 * Required Worker Secret (never committed):
 *   wrangler secret put VRITTHI_TOKEN
 */

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...SECURITY_HEADERS,
    },
  });
}

function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(String(a || ""));
  const bb = enc.encode(String(b || ""));
  if (ab.length === 0 || ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i += 1) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

export function normalizeBackendBase(rawUrl) {
  const parsed = new URL(String(rawUrl || "").trim());
  const isLocal = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
    throw new Error("VRITTHI_API_URL must be https:// (or http://localhost for local dev).");
  }
  return parsed.origin + parsed.pathname.replace(/\/$/, "");
}

export async function triggerBackendDiscovery(
  env,
  { reason = "cron", retryDelayMs = 2000 } = {},
  fetchImpl = fetch
) {
  if (!env?.VRITTHI_TOKEN) {
    throw new Error("VRITTHI_TOKEN secret is not set on Cloudflare Worker.");
  }
  const baseUrl = normalizeBackendBase(env.VRITTHI_API_URL || "https://vritthi-ptk.fly.dev");
  const today = new Date().toISOString().slice(0, 10);
  const limit = Math.max(1, Math.min(Number(env.VRITTHI_LIMIT_PER_SOURCE || 8) || 8, 25));

  const payload = {
    query: String(env.VRITTHI_QUERY || "").trim(),
    remotive: true,
    himalayas: true,
    arbeitnow: true,
    jobicy: true,
    hackernews: true,
    limit_per_source: limit,
    enrich_with_ai: true,
    auto_deliver: true,
    idempotency_key: reason === "cron" ? `cf_cron_${today}` : null,
  };

  let res;
  for (let attempt = 0; attempt <= 1; attempt += 1) {
    res = await fetchImpl(`${baseUrl}/v1/discover/run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Vritthi-Token": env.VRITTHI_TOKEN,
        "User-Agent": "vritthi-cloudflare-worker/0.4.0",
      },
      body: JSON.stringify(payload),
    });
    if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt === 0) {
      await new Promise((r) => setTimeout(r, retryDelayMs));
      continue;
    }
    break;
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.detail || `Backend returned HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }

  return {
    ok: true,
    reason,
    fetched_count: data.fetched_count ?? 0,
    new_count: data.new_count ?? 0,
    duplicate_count: data.duplicate_count ?? 0,
    sources: data.sources || [],
    delivery: data.delivery || null,
  };
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(triggerBackendDiscovery(env, { reason: "cron" }));
  },

  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
      try {
        const baseUrl = normalizeBackendBase(env?.VRITTHI_API_URL || "https://vritthi-ptk.fly.dev");
        const upstream = await fetch(`${baseUrl}/v1/health`);
        const body = await upstream.json().catch(() => ({ ok: false }));
        return jsonResponse({ worker: "vritthi-cron-worker", backend: body }, upstream.status);
      } catch (err) {
        return jsonResponse({ ok: false, error: err?.message || "Health check failed" }, 502);
      }
    }

    if (request.method === "POST" && url.pathname === "/trigger") {
      const expected = env?.WORKER_TRIGGER_SECRET || env?.VRITTHI_TOKEN || "";
      const bearer = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const headerTok = request.headers.get("X-Vritthi-Token") || bearer;
      if (!timingSafeEqual(headerTok, expected)) {
        return jsonResponse({ error: "unauthorized" }, 401);
      }
      try {
        const result = await triggerBackendDiscovery(env, { reason: "manual_worker" });
        return jsonResponse(result, 200);
      } catch (err) {
        return jsonResponse({ ok: false, error: err?.message || "Discovery failed" }, err?.status || 502);
      }
    }

    return jsonResponse({ error: "not_found" }, 404);
  },
};
