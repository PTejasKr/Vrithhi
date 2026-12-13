import { RESTRICTED_DOMAINS, VERIFICATION_STATUS } from "../core/constants.js";
import {
  extractJobIntelligence,
  extractPublicContactsFromText,
  extractSocialCapture,
} from "../core/extractor.js";
import { validateWeights, valOrUnavailable } from "../core/schema.js";
import { recalculateAllScores } from "../core/scorer.js";
import {
  buildDailyDigest,
  ingestJobPackage,
  runEnabledConnectors,
  submitManualUrl,
} from "../core/pipeline.js";
import { approveAndPrepareOutreach, generateOutreachDraft } from "../core/outreach.js";
import { runStructuredLlmExtraction, verifyInferenceEndpoint } from "../core/ai_adapter.js";
import { generateCsvForSheet, generateXlsxWorkbook } from "../core/exporter.js";
import { VritthiStorage } from "../core/storage.js";
import { createJobApplication } from "../core/schema.js";

const storage = new VritthiStorage();

const ALARM_SYNC = "vritthi_connector_sync";
const ALARM_DIGEST = "vritthi_daily_digest";

chrome.runtime.onInstalled.addListener(async () => {
  await storage.ensureInitialized();
  chrome.alarms.create(ALARM_SYNC, { periodInMinutes: 120 });
  chrome.alarms.create(ALARM_DIGEST, { periodInMinutes: 1440 });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  const { activeProfile, data } = await storage.loadActive();
  if (alarm.name === ALARM_SYNC) {
    const results = await runEnabledConnectors({ data });
    if (results.length > 0) {
      storage.appendAudit(data, "SCHEDULED_SYNC", `Ran ${results.length} Tier 1/2 source(s).`);
      await storage.saveProfileData(activeProfile.id, data);
      notifyUiRefresh();
    }
  } else if (alarm.name === ALARM_DIGEST) {
    const digest = buildDailyDigest(data);
    await storage.saveProfileData(activeProfile.id, data);
    if (digest.dueFollowUps.length > 0 || digest.topJobs.length > 0) {
      chrome.notifications?.create({
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon128.png"),
        title: "Vritthi Daily Opportunity Digest",
        message: `${digest.topJobs.length} top matches and ${digest.dueFollowUps.length} application follow-up(s) due.`,
      });
    }
  }
});

function notifyUiRefresh() {
  chrome.runtime.sendMessage({ type: "VRITTHI_STATE_UPDATED" }).catch(() => {});
}

function isRestrictedUrl(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return RESTRICTED_DOMAINS.some((d) => host.includes(d));
  } catch {
    return false;
  }
}

async function captureActiveTabDom(tabId) {
  const [tab] = tabId
    ? [await chrome.tabs.get(tabId)]
    : await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || !tab.id || !tab.url) {
    throw new Error("No active browser tab found.");
  }
  if (!/^https?:\/\//i.test(tab.url)) {
    throw new Error("Chrome internal pages cannot be captured. Open a public job or company page first.");
  }

  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["content/capture.js"],
  });
  const payload = results?.[0]?.result;
  if (!payload) {
    throw new Error("Could not extract visible content from this tab.");
  }
  return payload;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: err?.message || "Unexpected error" }));
  return true; // Keep async response channel open
});

async function handleMessage(message) {
  const { type, payload = {} } = message || {};

  if (type === "VRITTHI_GET_STATE") {
    const state = await storage.loadActive();
    return state;
  }

  if (type === "VRITTHI_CAPTURE_TAB") {
    const snap = await captureActiveTabDom(payload.tabId);
    const { activeProfile, data } = await storage.loadActive();
    const captureMode = payload.mode || snap.detectedPageType || "job";

    if (captureMode === "social") {
      const social = extractSocialCapture({
        url: snap.url,
        platform: snap.social.platform,
        accountHandle: snap.social.accountHandle,
        displayName: snap.social.displayName,
        caption: snap.social.caption,
      });
      data.socialOpportunities[social.id] = social;
      storage.appendAudit(data, "SOCIAL_CAPTURED", `Captured ${social.platform} post (${snap.url})`);
      await storage.saveProfileData(activeProfile.id, data);
      notifyUiRefresh();
      return { mode: "social", social, snap };
    }

    if (captureMode === "contacts") {
      const contacts = extractPublicContactsFromText({
        text: snap.visibleText,
        links: snap.mailtoLinks,
        sourceUrl: snap.url,
        companyName: snap.companyHint || valOrUnavailable(null),
        isOfficialCompanySite: !isRestrictedUrl(snap.url),
      });
      for (const c of contacts) {
        data.contacts[c.id] = c;
      }
      storage.appendAudit(data, "CONTACTS_CAPTURED", `Extracted ${contacts.length} public contact(s) from ${snap.hostname}`);
      await storage.saveProfileData(activeProfile.id, data);
      notifyUiRefresh();
      return { mode: "contacts", contacts, snap };
    }

    // Default: Job Capture (Tier 4 User-Initiated)
    const extracted = extractJobIntelligence({
      url: snap.url,
      title: snap.headingTitle || snap.pageTitle,
      text: snap.visibleText,
      jsonLd: snap.jsonLd,
      companyName: snap.companyHint,
      links: snap.mailtoLinks,
      sourceId: snap.isRestrictedHost ? `user_capture_${snap.hostname}` : "user_capture_web",
      sourceTier: "Tier 4",
      extractionMethod: "user_capture",
      retrievedAt: snap.capturedAt,
    });
    const ingested = await ingestJobPackage({ data, extracted });
    storage.appendAudit(
      data,
      "JOB_CAPTURED",
      `Captured "${ingested.job.title}" (${ingested.duplicate.isDuplicate ? "linked duplicate" : "new canonical"})`
    );
    await storage.saveProfileData(activeProfile.id, data);
    notifyUiRefresh();
    return { mode: "job", ...ingested, snap };
  }

  if (type === "VRITTHI_SUBMIT_URL") {
    const { activeProfile, data } = await storage.loadActive();
    const res = await submitManualUrl({ data, rawUrl: payload.url });
    if (!res.ok) throw new Error(res.error);
    storage.appendAudit(data, "URL_SUBMITTED", `Ingested manual URL: ${payload.url}`);
    await storage.saveProfileData(activeProfile.id, data);
    notifyUiRefresh();
    return res.result;
  }

  if (type === "VRITTHI_RUN_CONNECTORS") {
    const { activeProfile, data } = await storage.loadActive();
    const runs = await runEnabledConnectors({ data, sourceIds: payload.sourceIds || null });
    storage.appendAudit(data, "CONNECTORS_SYNCED", `Synced ${runs.length} enabled connector(s).`);
    await storage.saveProfileData(activeProfile.id, data);
    notifyUiRefresh();
    return runs;
  }

  if (type === "VRITTHI_UPDATE_PREFERENCES") {
    const { activeProfile, data } = await storage.loadActive();
    const nextPrefs = { ...data.preferences, ...payload.preferences };
    if (payload.preferences?.weights) {
      const check = validateWeights(payload.preferences.weights);
      if (!check.valid) throw new Error(check.error);
    }
    data.preferences = nextPrefs;
    data.scores = recalculateAllScores(data);
    storage.appendAudit(data, "PREFERENCES_UPDATED", "Updated preferences and recalculated all job scores.");
    await storage.saveProfileData(activeProfile.id, data);
    notifyUiRefresh();
    return data;
  }

  if (type === "VRITTHI_SAVE_JOB") {
    const { activeProfile, data } = await storage.loadActive();
    data.savedJobs[payload.jobId] = {
      jobId: payload.jobId,
      savedAt: new Date().toISOString(),
      note: payload.note || "",
    };
    await storage.saveProfileData(activeProfile.id, data);
    notifyUiRefresh();
    return data.savedJobs;
  }

  if (type === "VRITTHI_UNSAVE_JOB") {
    const { activeProfile, data } = await storage.loadActive();
    delete data.savedJobs[payload.jobId];
    await storage.saveProfileData(activeProfile.id, data);
    notifyUiRefresh();
    return data.savedJobs;
  }

  if (type === "VRITTHI_UPSERT_APPLICATION") {
    const { activeProfile, data } = await storage.loadActive();
    const incoming = payload.application || {};
    const existing = incoming.id ? data.applications[incoming.id] : null;
    let record;
    if (existing) {
      const events = [...(existing.events || [])];
      if (incoming.status && incoming.status !== existing.status) {
        events.push({
          timestamp: new Date().toISOString(),
          status: incoming.status,
          note: incoming.eventNote || `Status updated to ${incoming.status}`,
        });
      }
      record = {
        ...existing,
        ...incoming,
        events,
        updated_at: new Date().toISOString(),
      };
    } else {
      record = createJobApplication(incoming);
    }
    data.applications[record.id] = record;
    storage.appendAudit(data, "APPLICATION_UPDATED", `${record.position} @ ${record.company} -> ${record.status}`);
    await storage.saveProfileData(activeProfile.id, data);
    notifyUiRefresh();
    return record;
  }

  if (type === "VRITTHI_UPDATE_CONTACT_VERIFICATION") {
    const { activeProfile, data } = await storage.loadActive();
    const contact = data.contacts[payload.contactId];
    if (!contact) throw new Error("Contact record not found.");
    const nextStatus = payload.verification_status;
    if (!Object.values(VERIFICATION_STATUS).includes(nextStatus)) {
      throw new Error("Invalid verification status.");
    }
    if (nextStatus === VERIFICATION_STATUS.VERIFIED && (!payload.basis || !payload.basis.trim())) {
      throw new Error("Verification basis is required to mark a contact VERIFIED.");
    }
    contact.verification_status = nextStatus;
    contact.verification_basis = valOrUnavailable(payload.basis);
    storage.appendAudit(data, "CONTACT_VERIFICATION_UPDATED", `${contact.full_name} -> ${nextStatus}`);
    await storage.saveProfileData(activeProfile.id, data);
    notifyUiRefresh();
    return contact;
  }

  if (type === "VRITTHI_GENERATE_OUTREACH") {
    const { activeProfile, data } = await storage.loadActive();
    const job = data.jobs[payload.jobId];
    const desc = data.descriptions[payload.jobId];
    const contact = payload.contactId ? data.contacts[payload.contactId] : null;
    const draft = generateOutreachDraft({
      job,
      description: desc,
      contact,
      preferences: data.preferences,
      templateType: payload.templateType,
    });
    data.outreachDrafts[draft.id] = draft;
    await storage.saveProfileData(activeProfile.id, data);
    notifyUiRefresh();
    return draft;
  }

  if (type === "VRITTHI_APPROVE_OUTREACH") {
    const { activeProfile, data } = await storage.loadActive();
    const existing = data.outreachDrafts[payload.draftId];
    if (!existing) throw new Error("Outreach draft not found.");
    const res = approveAndPrepareOutreach(existing, {
      subject: payload.subject,
      body: payload.body,
      explicitApproval: Boolean(payload.explicitApproval),
      action: payload.action || "mailto",
    });
    data.outreachDrafts[existing.id] = res.draft;
    storage.appendAudit(data, "OUTREACH_APPROVED", `Approved draft ${existing.id} (${res.draft.template_type})`);
    await storage.saveProfileData(activeProfile.id, data);
    notifyUiRefresh();
    return res;
  }

  if (type === "VRITTHI_REEXTRACT_AI") {
    const { activeProfile, data } = await storage.loadActive();
    const job = data.jobs[payload.jobId];
    const description = data.descriptions[payload.jobId];
    if (!job || !description) throw new Error("Job not found.");
    const aiRes = await runStructuredLlmExtraction({
      job,
      description,
      aiConfig: data.preferences.aiConfig,
      usageState: data.aiUsageRecords,
      cacheState: data.aiResponseCache,
    });
    if (aiRes.enriched) {
      description.ai_summary = aiRes.enriched.summary;
      description.ai_summary_model_id = aiRes.enriched.model_id;
    }
    await storage.saveProfileData(activeProfile.id, data);
    notifyUiRefresh();
    return aiRes;
  }

  if (type === "VRITTHI_VERIFY_AI") {
    return verifyInferenceEndpoint(payload.aiConfig);
  }

  if (type === "VRITTHI_BUILD_DIGEST") {
    const { activeProfile, data } = await storage.loadActive();
    const digest = buildDailyDigest(data);
    await storage.saveProfileData(activeProfile.id, data);
    notifyUiRefresh();
    return digest;
  }

  if (type === "VRITTHI_EXPORT_REPORT") {
    const { activeProfile, data } = await storage.loadActive();
    if (payload.format === "csv") {
      const csv = generateCsvForSheet(data, payload.sheetName);
      storage.appendAudit(data, "CSV_EXPORTED", `Exported ${csv.filename}`);
      await storage.saveProfileData(activeProfile.id, data);
      return csv;
    }
    const workbook = generateXlsxWorkbook(data);
    storage.appendAudit(data, "XLSX_EXPORTED", `Exported 10-sheet workbook ${workbook.filename}`);
    await storage.saveProfileData(activeProfile.id, data);
    return {
      filename: workbook.filename,
      base64: uint8ToBase64(workbook.bytes),
      sheetNames: workbook.sheetNames,
      companionFiles: workbook.companionFiles,
    };
  }

  if (type === "VRITTHI_MANAGE_PROFILE") {
    if (payload.action === "create") {
      const created = await storage.createProfile(payload);
      notifyUiRefresh();
      return created;
    }
    if (payload.action === "switch") {
      const switched = await storage.switchProfile(payload.profileId);
      notifyUiRefresh();
      return switched;
    }
    if (payload.action === "export_json") {
      return storage.exportProfileBackup(payload.profileId);
    }
    if (payload.action === "purge") {
      const reg = await storage.purgeProfile(payload.profileId);
      notifyUiRefresh();
      return reg;
    }
    throw new Error("Unsupported profile action.");
  }

  throw new Error(`Unknown message type: ${type}`);
}

function uint8ToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
