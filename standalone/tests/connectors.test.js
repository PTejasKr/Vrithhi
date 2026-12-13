import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ConnectorRegistry, markExpiredFromFeed } from "../core/connectors.js";
import { runEnabledConnectors } from "../core/pipeline.js";
import { createEmptyProfileData } from "../core/storage.js";

const fixtures = JSON.parse(
  fs.readFileSync(path.resolve("tests/fixtures/connectors_fixtures.json"), "utf-8")
);

function createMockFetch({ failRemotive = false } = {}) {
  return async (url) => {
    if (url.startsWith("https://remotive.com/")) {
      if (failRemotive) return new Response("Upstream error", { status: 500 });
      return new Response(JSON.stringify(fixtures.remotive), { status: 200 });
    }
    if (url.startsWith("https://himalayas.app/")) {
      return new Response(JSON.stringify(fixtures.himalayas), { status: 200 });
    }
    if (url.startsWith("https://boards-api.greenhouse.io/")) {
      return new Response(JSON.stringify(fixtures.greenhouse), { status: 200 });
    }
    if (url.startsWith("https://api.lever.co/")) {
      return new Response(JSON.stringify(fixtures.lever), { status: 200 });
    }
    if (url.startsWith("https://api.ashbyhq.com/")) {
      return new Response(JSON.stringify(fixtures.ashby), { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  };
}

test("all 5 Tier 1/2 connectors pass contract tests against recorded fixtures", async () => {
  const mockFetch = createMockFetch();
  const configs = [
    ["remotive", {}],
    ["himalayas", {}],
    ["greenhouse", { targetId: "acmedata" }],
    ["lever", { targetId: "orbit" }],
    ["ashby", { targetId: "verge" }],
  ];

  for (const [id, params] of configs) {
    const connector = ConnectorRegistry.get(id);
    assert.ok(connector, `Missing connector ${id}`);
    const { items } = await connector.fetch_listings({ ...params, fetchImpl: mockFetch });
    assert.equal(items.length, 1);
    const parsed = connector.parse(items[0]);
    assert.equal(parsed.job.source_id, id);
    assert.ok(parsed.description.original_text.length > 20);
    assert.ok(parsed.classification.primary.length > 0);
  }
});

test("connector pipeline isolates failed source without blocking healthy sources", async () => {
  const data = createEmptyProfileData();
  data.preferences.connectors.remotive.enabled = true;
  data.preferences.connectors.himalayas.enabled = true;
  data.preferences.connectors.greenhouse = { enabled: true, boardTokens: ["acmedata"] };

  const runs = await runEnabledConnectors({
    data,
    fetchImpl: createMockFetch({ failRemotive: true }),
  });

  const remotiveRun = runs.find((r) => r.source_id === "remotive");
  const himalayasRun = runs.find((r) => r.source_id === "himalayas");
  const ghRun = runs.find((r) => r.source_id === "greenhouse");

  assert.equal(remotiveRun.status, "FAILED");
  assert.equal(data.sourceHealth.remotive.status, "DEGRADED");
  assert.equal(himalayasRun.status, "SUCCEEDED");
  assert.equal(ghRun.status, "SUCCEEDED");
  assert.equal(Object.keys(data.jobs).length, 2);

  // Expiry check marks missing feed listings as expired
  const expiredCount = markExpiredFromFeed(data.jobs, "himalayas", new Set(["different-guid-only"]));
  assert.equal(expiredCount, 1);
});
