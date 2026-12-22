import test from "node:test";
import assert from "node:assert/strict";

import worker, { normalizeBackendBase, triggerBackendDiscovery } from "../workers/cloudflare/src/worker.js";

test("normalizeBackendBase allows HTTPS and localhost, rejects remote HTTP", () => {
  assert.equal(normalizeBackendBase("https://vritthi-ptk.fly.dev/"), "https://vritthi-ptk.fly.dev");
  assert.equal(normalizeBackendBase("http://localhost:8000/"), "http://localhost:8000");
  assert.throws(() => normalizeBackendBase("http://remote.example.com"), /must be https/);
});

test("triggerBackendDiscovery sends open-source worker flags and X-Vritthi-Token", async () => {
  const calls = [];
  const mockFetch = async (url, opts) => {
    calls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    return new Response(
      JSON.stringify({ fetched_count: 10, new_count: 4, duplicate_count: 6, sources: [], delivery: { sent: false } }),
      { status: 200 }
    );
  };

  const res = await triggerBackendDiscovery(
    { VRITTHI_API_URL: "https://vritthi-ptk.fly.dev", VRITTHI_TOKEN: "test-worker-token", VRITTHI_QUERY: "python" },
    { reason: "cron" },
    mockFetch
  );

  assert.equal(res.ok, true);
  assert.equal(res.new_count, 4);
  assert.equal(calls[0].url, "https://vritthi-ptk.fly.dev/v1/discover/run");
  assert.equal(calls[0].headers["X-Vritthi-Token"], "test-worker-token");
  assert.equal(calls[0].body.arbeitnow, true);
  assert.equal(calls[0].body.jobicy, true);
  assert.equal(calls[0].body.hackernews, true);
  assert.match(calls[0].body.idempotency_key, /^cf_cron_\d{4}-\d{2}-\d{2}$/);
});

test("worker fetch enforces auth on POST /trigger and retries 503 cold wakeups", async () => {
  const unauth = await worker.fetch(
    new Request("https://worker.example.com/trigger", { method: "POST" }),
    { VRITTHI_TOKEN: "expected-secret-token" }
  );
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get("x-content-type-options"), "nosniff");

  let attempts = 0;
  const res = await triggerBackendDiscovery(
    { VRITTHI_API_URL: "https://vritthi-ptk.fly.dev", VRITTHI_TOKEN: "tok" },
    { reason: "cron", retryDelayMs: 0 },
    async () => {
      attempts += 1;
      if (attempts === 1) return new Response("waking", { status: 503 });
      return new Response(JSON.stringify({ fetched_count: 5, new_count: 2, duplicate_count: 3 }), { status: 200 });
    }
  );
  assert.equal(attempts, 2);
  assert.equal(res.new_count, 2);
});
