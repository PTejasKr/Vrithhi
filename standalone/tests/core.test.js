import test from "node:test";
import assert from "node:assert/strict";

import { extractJobIntelligence, extractPublicContactsFromText, extractSocialCapture } from "../core/extractor.js";
import { classifyJob } from "../core/classifier.js";
import { findDuplicateCanonical } from "../core/normalizer.js";
import { scoreJob, recalculateAllScores } from "../core/scorer.js";
import { createContactRecord, createDefaultPreferences, validateWeights } from "../core/schema.js";
import { approveAndPrepareOutreach, generateOutreachDraft } from "../core/outreach.js";
import { UNAVAILABLE, VERIFICATION_STATUS } from "../core/constants.js";

test("extractJobIntelligence preserves >32,767 char descriptions verbatim and defaults missing fields to unavailable", () => {
  const longText = "Python FastAPI PostgreSQL role for freshers. " + "Detailed architecture requirement. ".repeat(1500);
  assert.ok(longText.length > 35000);

  const { job, description } = extractJobIntelligence({
    url: "https://example.org/jobs/1",
    title: "Associate Backend Engineer",
    text: longText,
    companyName: "",
  });

  assert.equal(description.original_text.length, longText.length);
  assert.equal(description.original_text, longText);
  assert.equal(job.company.name, UNAVAILABLE);
  assert.equal(job.compensation.currency, UNAVAILABLE);
  assert.deepEqual(description.technical_requirements.languages, ["Python"]);
  assert.deepEqual(description.technical_requirements.frameworks, ["FastAPI"]);
  assert.deepEqual(description.technical_requirements.databases, ["PostgreSQL"]);
});

test("classifyJob covers all 9 classifications with explainable evidence snippets", () => {
  const cases = [
    ["Software Engineer - Freshers Welcome", "Freshers can apply. No prior experience required.", "Explicitly accepts freshers"],
    ["Backend Intern", "Summer internship for CS students.", "Internship"],
    ["Graduate Trainee Engineer", "2026 Graduate Trainee campus hire program.", "Graduate trainee"],
    ["Engineering Apprentice", "6-month paid Apprenticeship in QA.", "Apprenticeship"],
    ["Junior Developer", "0-1 years of experience with JavaScript.", "0–1 years experience"],
    ["Associate Engineer", "0-2 years experience in cloud platforms.", "0–2 years experience"],
    ["Entry-level Data Analyst", "Entry-level position working with SQL.", "Entry-level"],
    ["Developer I", "1 year experience preferred, not mandatory.", "Experience preferred, not mandatory"],
    ["Principal Architect", "Minimum 7+ years experience building distributed databases.", "Experienced candidates only"],
  ];

  for (const [title, body, expectedPrimary] of cases) {
    const ext = extractJobIntelligence({ url: "https://example.org/j", title, text: body, companyName: "Acme" });
    const cls = classifyJob({
      title: ext.job.title,
      originalText: ext.description.original_text,
      experience: ext.job.experience,
      employmentTypes: ext.job.employment_types,
    });
    assert.ok(
      cls.all.includes(expectedPrimary),
      `Expected "${expectedPrimary}" for "${title}", got ${JSON.stringify(cls.all)}`
    );
    assert.ok(cls.evidence.length > 0);
    assert.ok(cls.evidence[0].snippet.length > 0);
  }
});

test("deduplication links duplicate jobs to canonical_job_id without deletion", () => {
  const first = extractJobIntelligence({
    url: "https://boards.greenhouse.io/acme/jobs/101?utm_source=linkedin",
    title: "Software Engineer Intern",
    companyName: "Acme Corp",
    text: "Build Python and React microservices. Remote India internship with $1500/month stipend.",
  });
  const second = extractJobIntelligence({
    url: "https://remotive.com/remote-jobs/acme-swe-intern",
    title: "Software Engineer Intern",
    companyName: "Acme Corp",
    text: "Build Python and React microservices. Remote India internship with $1500/month stipend.",
  });

  const existingJobs = { [first.job.id]: first.job };
  const existingDescs = { [first.job.id]: first.description };
  const dup = findDuplicateCanonical(second.job, second.description, existingJobs, existingDescs);

  assert.equal(dup.isDuplicate, true);
  assert.equal(dup.canonicalJobId, first.job.id);
});

test("Appendix A weights validation and 5-score calculation", () => {
  const prefs = createDefaultPreferences();
  assert.equal(validateWeights(prefs.weights).valid, true);
  assert.equal(validateWeights({ ...prefs.weights, technical_skills: 30 }).valid, false);

  const ext = extractJobIntelligence({
    url: "https://example.org/jobs/fresher",
    title: "Junior Python Developer",
    companyName: "Delta AI",
    text: "Freshers welcome! Remote role. Skills: Python, JavaScript, SQL, Git.",
  });
  const cls = classifyJob({
    title: ext.job.title,
    originalText: ext.description.original_text,
    experience: ext.job.experience,
    employmentTypes: ext.job.employment_types,
  });

  const scores = scoreJob({
    job: ext.job,
    description: ext.description,
    classification: cls,
    contactsForJob: [],
    preferences: prefs,
  });

  assert.ok(scores.overall_relevance >= 70);
  assert.ok(scores.fresher_compatibility >= 90);
  assert.ok(scores.technical_skills_match >= 90);
  assert.match(scores.explanations.overall_relevance, /not an offer probability/i);

  // Recalculation without re-fetch changes overall score when weights shift
  const updatedData = {
    preferences: {
      ...prefs,
      weights: {
        technical_skills: 0,
        fresher_compatibility: 0,
        remote_eligibility: 0,
        experience_compatibility: 0,
        company_credibility: 0,
        job_recency: 0,
        contact_availability: 100,
      },
    },
    jobs: { [ext.job.id]: ext.job },
    descriptions: { [ext.job.id]: ext.description },
    classifications: { [ext.job.id]: cls },
    contacts: {},
    jobRecruiterLinks: [],
  };
  const recalc = recalculateAllScores(updatedData);
  assert.equal(recalc[ext.job.id].overall_relevance, 0);
});

test("contact verification refuses VERIFIED without documented basis and never guesses personal emails", () => {
  const ungrounded = createContactRecord({
    full_name: "Alex Rivera",
    designation: "Technical Recruiter",
    company_name: "Acme",
    public_email: "alex@acme.com",
    verification_status: VERIFICATION_STATUS.VERIFIED,
    verification_basis: "", // Missing basis!
  });
  assert.equal(ungrounded.verification_status, VERIFICATION_STATUS.UNVERIFIED);

  const extracted = extractPublicContactsFromText({
    text: "Contact Jane Doe - Head of Talent Acquisition or careers@acme.com",
    sourceUrl: "https://acme.com/careers",
    companyName: "Acme",
    isOfficialCompanySite: true,
  });
  const careers = extracted.find((c) => c.recruitment_email === "careers@acme.com");
  const jane = extracted.find((c) => c.full_name === "Jane Doe");
  assert.equal(careers?.verification_status, VERIFICATION_STATUS.VERIFIED);
  assert.equal(jane?.public_email, UNAVAILABLE);
  assert.equal(jane?.verification_status, VERIFICATION_STATUS.UNVERIFIED);
});

test("social capture extracts visible post metadata cleanly", () => {
  const soc = extractSocialCapture({
    url: "https://x.com/founder_dev/status/12345",
    platform: "X / Twitter",
    accountHandle: "founder_dev",
    displayName: "Sam Founder",
    caption: "We are hiring a Junior Fullstack Engineer at NovaCloud! Send resume to hiring@novacloud.dev",
  });
  assert.equal(soc.platform, "X / Twitter");
  assert.equal(soc.account_handle, "founder_dev");
  assert.match(soc.contact_info, /hiring@novacloud\.dev/);
  assert.equal(soc.verification_status, VERIFICATION_STATUS.UNVERIFIED);
});

test("outreach assistant uses placeholders for missing fields and enforces human approval gate", () => {
  const ext = extractJobIntelligence({
    url: "https://example.org/j/1",
    title: "Frontend Intern",
    companyName: "PixelForge",
    text: "React and TypeScript internship.",
  });
  const draft = generateOutreachDraft({
    job: ext.job,
    description: ext.description,
    preferences: { candidateName: "", skills: ["React"] },
    templateType: "founder_outreach",
  });

  assert.equal(draft.approved, false);
  assert.match(draft.body, /\[PLACEHOLDER:/);
  assert.throws(() => approveAndPrepareOutreach(draft, { explicitApproval: false }), /Human approval gate/);

  const approved = approveAndPrepareOutreach(draft, {
    subject: draft.subject,
    body: draft.body.replace("[PLACEHOLDER: Your Full Name]", "Aarav Mehta"),
    explicitApproval: true,
    action: "mailto",
  });
  assert.equal(approved.draft.approved, true);
  assert.ok(approved.mailtoUrl.startsWith("mailto:"));
});
