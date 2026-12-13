import test from "node:test";
import assert from "node:assert/strict";

import { REPORT_SHEETS, VERIFICATION_STATUS } from "../core/constants.js";
import { createEmptyProfileData } from "../core/storage.js";
import { extractJobIntelligence, extractSocialCapture } from "../core/extractor.js";
import { ingestJobPackage } from "../core/pipeline.js";
import { createContactRecord, createJobApplication } from "../core/schema.js";
import { generateCsvForSheet, generateXlsxWorkbook } from "../core/exporter.js";

function readZipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const files = {};
  let pos = 0;
  while (pos + 30 <= bytes.length) {
    const sig = view.getUint32(pos, true);
    if (sig !== 0x04034b50) break;
    const compSize = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const name = decoder.decode(bytes.subarray(pos + 30, pos + 30 + nameLen));
    const dataStart = pos + 30 + nameLen + extraLen;
    files[name] = decoder.decode(bytes.subarray(dataStart, dataStart + compSize));
    pos = dataStart + compSize;
  }
  return files;
}

test("10-sheet .xlsx exporter writes all sheets, formatting, duplicate-free rows, and >32,767 companion files", async () => {
  const data = createEmptyProfileData();

  const hugeDesc = "Fresher Software Engineer. Python & React. " + "Detailed spec line. ".repeat(2000);
  assert.ok(hugeDesc.length > 32767);

  const job1 = extractJobIntelligence({
    url: "https://example.org/jobs/canonical-1",
    title: "Fresher Software Engineer",
    companyName: "Acme Corp",
    text: hugeDesc,
  });
  const dupJob = extractJobIntelligence({
    url: "https://remotive.com/jobs/acme-copy",
    title: "Fresher Software Engineer",
    companyName: "Acme Corp",
    text: hugeDesc,
  });
  const seniorJob = extractJobIntelligence({
    url: "https://example.org/jobs/senior-2",
    title: "Principal Staff Architect",
    companyName: "MegaCorp",
    text: "Minimum 10+ years experience in distributed systems required.",
  });

  await ingestJobPackage({ data, extracted: job1 });
  await ingestJobPackage({ data, extracted: dupJob });
  await ingestJobPackage({ data, extracted: seniorJob });

  const leader = createContactRecord({
    full_name: "Priya Sharma",
    designation: "CTO",
    is_leadership: true,
    company_name: "Acme Corp",
    public_email: "priya@acme.example.org",
    source_url: "https://acme.example.org/team",
    verification_status: VERIFICATION_STATUS.VERIFIED,
    verification_basis: "Published on official team page",
  });
  const recruiter = createContactRecord({
    full_name: "Rahul Verma",
    designation: "Technical Recruiter",
    is_leadership: false,
    company_name: "Acme Corp",
    source_url: "https://acme.example.org/careers",
    verification_status: VERIFICATION_STATUS.UNVERIFIED,
  });
  data.contacts[leader.id] = leader;
  data.contacts[recruiter.id] = recruiter;

  const soc = extractSocialCapture({
    url: "https://x.com/acme/status/99",
    platform: "X / Twitter",
    accountHandle: "acme",
    displayName: "Acme",
    caption: "Hiring freshers! Apply at careers@acme.example.org",
  });
  data.socialOpportunities[soc.id] = soc;

  const app = createJobApplication({
    job_id: job1.job.id,
    company: "Acme Corp",
    position: "Fresher Software Engineer",
    status: "Applied",
  });
  data.applications[app.id] = app;

  const workbook = generateXlsxWorkbook(data);
  assert.deepEqual(workbook.sheetNames, REPORT_SHEETS);
  assert.equal(workbook.companionFiles.length, 1);
  assert.ok(workbook.companionFiles[0].content.includes(hugeDesc));

  const zipFiles = readZipEntries(workbook.bytes);
  const wbXml = zipFiles["xl/workbook.xml"];
  assert.ok(wbXml);
  for (const name of REPORT_SHEETS) {
    assert.ok(wbXml.includes(name), `Workbook XML missing sheet "${name}"`);
  }

  const allJobsSheet = zipFiles["xl/worksheets/sheet1.xml"];
  assert.ok(allJobsSheet.includes('state="frozen"'));
  assert.ok(allJobsSheet.includes("<autoFilter"));
  assert.ok(allJobsSheet.includes('type="colorScale"'));
  assert.ok(allJobsSheet.includes("<hyperlinks>"));
  // Canonical job + duplicate share ONE row (row 1 header, row 2 canonical-1, row 3 senior-2; no row 4)
  assert.ok(!allJobsSheet.includes('<row r="4">'), "Duplicate job must not appear as a separate row");

  const csv = generateCsvForSheet(data, "All Jobs");
  assert.ok(csv.content.includes("Fresher Software Engineer"));
  assert.ok(csv.content.includes("Principal Staff Architect"));
});
