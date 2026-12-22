import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  ROLE_CATEGORIES,
  apiRequest,
  buildDiscoverPayload,
  computeUsageDisplay,
  fetchRecentCaptures,
  formatCaptureConfirmation,
  formatRelativeAge,
  saveSettingsAndTest,
} from "../extension/popup_core.js";

function makeMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    _raw: store,
    async get(keys) {
      const out = {};
      for (const k of keys) {
        if (store.has(k)) out[k] = store.get(k);
      }
      return out;
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) store.set(k, v);
    },
  };
}

test("usage bar displays normal, 80% warn, 95% critical, and 100% exhausted states", () => {
  assert.equal(computeUsageDisplay({ used: 200, cap: 1000, percent: 20 }).barClass, "");
  assert.equal(computeUsageDisplay({ used: 800, cap: 1000, percent: 80 }).barClass, "warn");
  assert.equal(computeUsageDisplay({ used: 950, cap: 1000, percent: 95 }).barClass, "bad");
  assert.equal(computeUsageDisplay({ used: 1000, cap: 1000, percent: 100 }).statusText, "Budget exhausted");
});

test("saveSettingsAndTest respects emailConsent, saves delivery settings, and NEVER stores API key locally", async () => {
  const storage = makeMemoryStorage();
  const requests = [];
  const mockFetch = async (url, opts) => {
    requests.push({ url, body: opts?.body ? JSON.parse(opts.body) : null });
    if (url.endsWith("/v1/setup")) {
      return new Response(JSON.stringify({ saved: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, reply: "OK", usage: { used: 6, cap: 50000, percent: 0 } }), {
      status: 200,
    });
  };

  await saveSettingsAndTest({
    storageApi: storage,
    values: {
      server: "http://localhost:8000",
      token: "tok-123",
      base: "https://integrate.api.nvidia.com/v1",
      model: "example-model",
      cap: "50000",
      email: "user@example.com",
      reportDestination: "jobs@example.com",
      query: "python, fresher",
      greenhouseTokens: "stripe, figma",
    },
    booleans: { autoCheckStartup: true, srcRemotive: true, srcHimalayas: false, enrichWithAi: true, emailConsent: true },
    apiKey: "nvapi-test-placeholder-not-persisted",
    fetchImpl: mockFetch,
  });

  assert.equal(requests.length, 2);
  assert.equal(requests[0].body.api_key, "nvapi-test-placeholder-not-persisted");
  assert.equal(requests[0].body.report_destination, "jobs@example.com");
  assert.deepEqual(requests[0].body.discovery_config.greenhouse_tokens, ["stripe", "figma"]);
  assert.equal(storage._raw.has("apikey"), false);
  assert.equal(storage._raw.has("api_key"), false);
  assert.equal(JSON.stringify(Object.fromEntries(storage._raw)).includes("nvapi-test-placeholder"), false);
});

test("formatCaptureConfirmation hides job card details in popup and routes them to Excel email", () => {
  const okMsg = formatCaptureConfirmation({ is_listing: true }, "jobs@example.com");
  assert.match(okMsg, /Saved listing, dates & HR details to Excel report/);
  assert.match(okMsg, /jobs@example\.com/);

  const nonMsg = formatCaptureConfirmation({ is_listing: false }, "jobs@example.com");
  assert.match(nonMsg, /not a job listing/);
});

test("buildDiscoverPayload splits comma-separated board tokens cleanly", () => {
  const payload = buildDiscoverPayload({
    query: "intern",
    srcRemotive: true,
    srcHimalayas: false,
    greenhouseTokens: "acme, beta ",
    leverSlugs: "orbit",
    ashbyBoards: "",
    enrichWithAi: false,
  });
  assert.equal(payload.query, "intern");
  assert.equal(payload.remotive, true);
  assert.equal(payload.himalayas, false);
  assert.deepEqual(payload.greenhouse_tokens, ["acme", "beta"]);
  assert.deepEqual(payload.lever_slugs, ["orbit"]);
  assert.deepEqual(payload.ashby_boards, []);
  assert.equal(payload.enrich_with_ai, false);
});

test("apiRequest maps offline, 401, 402, and 502 into clear user messages", async () => {
  const storage = makeMemoryStorage({ server: "http://localhost:8000", token: "tok" });

  await assert.rejects(
    () => apiRequest(storage, "/v1/usage", {}, async () => { throw new TypeError("Failed to fetch"); }),
    /Cannot reach Vritthi server/
  );
  await assert.rejects(
    () => apiRequest(storage, "/v1/usage", {}, async () => new Response("{}", { status: 401 })),
    /Invalid access token \(401\)/
  );
  await assert.rejects(
    () => apiRequest(storage, "/v1/capture", { method: "POST" }, async () =>
      new Response(JSON.stringify({ detail: "Monthly token cap reached" }), { status: 402 })
    ),
    /Monthly token cap reached/
  );
  await assert.rejects(
    () => apiRequest(storage, "/v1/capture", { method: "POST" }, async () =>
      new Response(JSON.stringify({ detail: "Provider returned HTTP 502" }), { status: 502 })
    ),
    /Provider returned HTTP 502/
  );

  const insecureStorage = makeMemoryStorage({ server: "http://remote.example.com:8000", token: "tok" });
  await assert.rejects(
    () => apiRequest(insecureStorage, "/v1/usage", {}, async () => new Response("{}")),
    /Refusing insecure HTTP server URL/
  );

  // Cold-start 503 wakeup automatically retries and succeeds
  let coldAttempts = 0;
  const coldOk = await apiRequest(
    storage,
    "/v1/usage",
    { retryDelayMs: 0 },
    async () => {
      coldAttempts += 1;
      if (coldAttempts === 1) return new Response("waking", { status: 503 });
      return new Response(JSON.stringify({ used: 0, cap: 0, llm_configured: false }), { status: 200 });
    }
  );
  assert.equal(coldAttempts, 2);
  assert.equal(coldOk.llm_configured, false);

  // Half-filled AI base URL without model ID throws clear validation error
  await assert.rejects(
    () =>
      saveSettingsAndTest({
        storageApi: makeMemoryStorage(),
        values: { server: "http://localhost:8000", token: "tok", base: "https://api.openai.com/v1", model: "" },
        fetchImpl: async () => new Response("{}"),
      }),
    /Enter both Provider base URL and Chat model ID/
  );
});

test("popup HTML removes Vritthi naming text and puts book-with-gear capsule at bottom end", () => {
  const html = fs.readFileSync(new URL("../extension/popup.html", import.meta.url), "utf-8");
  assert.ok(!/>Vritthi</i.test(html), "Popup must not display Vritthi naming text");
  assert.ok(html.includes('id="settingsToggleBtn"'));
  assert.ok(html.includes('class="gear-capsule"'));
  assert.ok(html.includes('id="tabMain"') && html.includes('id="tabRecents"'));
  assert.ok(html.includes('id="recentCategory"') && html.includes('id="recentsList"'));
  assert.ok(!html.includes('id="result"'), "Popup must not render verbose job cards inline");
});

test("Recents 24h helpers validate role categories, relative age, and category API query", async () => {
  for (const required of ["All", "Backend", "Frontend", "Marketing", "Sales"]) {
    assert.ok(ROLE_CATEGORIES.includes(required), `Missing category ${required}`);
  }
  const now = 1_760_000_000;
  assert.equal(formatRelativeAge(now - 20, now), "Just now");
  assert.equal(formatRelativeAge(now - 900, now), "15m ago");
  assert.equal(formatRelativeAge(now - 7200, now), "2h ago");
  assert.equal(formatRelativeAge(now - 90000, now), "1d ago");

  const storage = makeMemoryStorage({ server: "https://example.org", token: "tok-recent" });
  let capturedUrl = "";
  const data = await fetchRecentCaptures(
    storage,
    { hours: 24, category: "Marketing", limit: 50 },
    async (url) => {
      capturedUrl = url;
      return new Response(
        JSON.stringify({ hours: 24, category: "Marketing", count: 1, items: [{ id: 9, title: "Growth Lead" }] }),
        { status: 200 }
      );
    }
  );
  assert.equal(capturedUrl, "https://example.org/v1/captures/recent?hours=24&category=Marketing&limit=50");
  assert.equal(data.items[0].title, "Growth Lead");
});

test("extension manifest respects MV3 minimal permissions and optional identity.email", () => {
  const manifest = JSON.parse(fs.readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf-8"));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ["activeTab", "scripting", "storage", "alarms", "downloads"]);
  assert.deepEqual(manifest.optional_permissions, ["identity", "identity.email"]);
  assert.equal(manifest.background.service_worker, "background.js");
  assert.ok(!manifest.host_permissions.includes("https://*/*"));
  assert.ok(manifest.optional_host_permissions.includes("https://*/*"));
});
