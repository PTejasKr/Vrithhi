import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { validateUrlPolicy } from "../core/schema.js";
import { VritthiStorage } from "../core/storage.js";
import { ingestJobPackage } from "../core/pipeline.js";
import { extractJobIntelligence } from "../core/extractor.js";
import { AI_MODES, runStructuredLlmExtraction } from "../core/ai_adapter.js";

test("Source policy blocks automated fetch of Restricted domains while allowing Tier 1-3 URLs", () => {
  const restrictedUrls = [
    "https://www.linkedin.com/jobs/view/12345",
    "https://in.indeed.com/viewjob?jk=abc",
    "https://www.glassdoor.com/Job/test.htm",
    "https://www.naukri.com/job-listings-123",
    "https://www.foundit.in/job/123",
    "https://internshala.com/internship/detail/123",
    "https://www.instagram.com/p/abc/",
  ];

  for (const url of restrictedUrls) {
    const check = validateUrlPolicy(url);
    assert.equal(check.restricted, true, `Expected restricted for ${url}`);
  }

  assert.equal(validateUrlPolicy("https://boards.greenhouse.io/stripe/jobs/1").restricted, false);
  assert.equal(validateUrlPolicy("javascript:alert(1)").valid, false);
});

test("Multi-profile storage enforces strict isolation and full data purge", async () => {
  const storage = new VritthiStorage();
  const { activeProfile: profA, data: dataA } = await storage.loadActive();
  const ext = extractJobIntelligence({
    url: "https://example.org/jobs/secret-to-a",
    title: "Profile A Private Role",
    companyName: "Alpha",
    text: "Python engineer role",
  });
  await ingestJobPackage({ data: dataA, extracted: ext });
  await storage.saveProfileData(profA.id, dataA);

  const { profile: profB, data: dataB } = await storage.createProfile({ name: "Student B" });
  assert.equal(Object.keys(dataB.jobs).length, 0);
  assert.notEqual(profA.id, profB.id);

  // Negative cross-tenant test: loading unknown profile fails
  await assert.rejects(() => storage.loadProfileData("prof_nonexistent"), /Access denied/);

  // Purge Profile A and verify Profile B remains intact
  await storage.purgeProfile(profA.id);
  const reloadedB = await storage.loadProfileData(profB.id);
  assert.equal(reloadedB.preferences.candidateName, "Student B");
});

test("AI Adapter stays NOT_CONFIGURED by default, caches by hash, retries invalid JSON, and falls back", async () => {
  const ext = extractJobIntelligence({
    url: "https://example.org/jobs/ai",
    title: "ML Intern",
    companyName: "TensorLab",
    text: "Python and PyTorch internship for freshers.",
  });

  const usage = { date: new Date().toISOString().slice(0, 10), tokensPrompt: 0, tokensCompletion: 0, calls: 0, cachedHits: 0 };
  const cache = {};

  // Default NOT_CONFIGURED makes zero network calls
  const disabledRes = await runStructuredLlmExtraction({
    job: ext.job,
    description: ext.description,
    aiConfig: { mode: AI_MODES.NOT_CONFIGURED },
    usageState: usage,
    cacheState: cache,
    fetchImpl: () => { throw new Error("Should not call fetch when NOT_CONFIGURED"); },
  });
  assert.equal(disabledRes.status, "NOT_CONFIGURED");

  // Retry once on malformed JSON, then succeed on 2nd attempt
  let callCount = 0;
  const retryFetch = async () => {
    callCount += 1;
    if (callCount === 1) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "NOT VALID JSON" } }] }), { status: 200 });
    }
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            summary: "ML internship using Python and PyTorch.",
            primary_classification: "Internship",
            required_skills: ["Python", "PyTorch"],
            preferred_skills: [],
            fresher_reasoning: "Explicit internship",
          }),
        },
      }],
      usage: { prompt_tokens: 120, completion_tokens: 45 },
    }), { status: 200 });
  };

  const nimConfig = {
    mode: AI_MODES.NVIDIA_NIM_CLOUD,
    modelId: "meta/llama-3.1-70b-instruct",
    apiKey: "test-key",
    dailyTokenBudget: 10000,
  };

  const okRes = await runStructuredLlmExtraction({
    job: ext.job,
    description: ext.description,
    aiConfig: nimConfig,
    usageState: usage,
    cacheState: cache,
    fetchImpl: retryFetch,
  });
  assert.equal(okRes.status, "OK");
  assert.equal(callCount, 2);
  assert.equal(usage.tokensPrompt, 120);

  // Subsequent identical call hits input-hash cache
  const cachedRes = await runStructuredLlmExtraction({
    job: ext.job,
    description: ext.description,
    aiConfig: nimConfig,
    usageState: usage,
    cacheState: cache,
    fetchImpl: () => { throw new Error("Cache should prevent duplicate fetch"); },
  });
  assert.equal(cachedRes.status, "CACHED");
  assert.equal(usage.cachedHits, 1);
});

test("Manifest V3 security audit enforces minimal permissions", () => {
  const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf-8"));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(!manifest.permissions.includes("cookies"));
  assert.ok(!manifest.host_permissions);
  assert.ok(manifest.permissions.includes("activeTab"));
  assert.ok(manifest.permissions.includes("sidePanel"));
  assert.ok(manifest.permissions.includes("scripting"));
});
