import { apiRequest, buildDiscoverPayload, normalizeSafeServerUrl } from "./popup_core.js";

const ALARM_NAME = "vritthi_periodic_discover";

function uint8ToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Runs background job discovery via the configured backend and triggers Excel mail/webhook delivery
 * automatically whenever Chrome starts up or the periodic alarm fires.
 */
export async function runAutoDiscovery({ reason = "manual" } = {}) {
  const saved = await chrome.storage.local.get(null);
  if (!saved.server || !saved.token) {
    const status = {
      timestamp: new Date().toISOString(),
      reason,
      ok: false,
      status: "not_configured",
      message: "Open Settings to configure Server URL & Access Token.",
    };
    await chrome.storage.local.set({ lastAutoRun: status });
    return status;
  }

  if (reason === "startup" && saved.autoCheckStartup === false) {
    return { timestamp: new Date().toISOString(), reason, ok: true, status: "disabled" };
  }

  const today = new Date().toISOString().slice(0, 10);
  const emailPermitted = saved.emailConsent !== false && Boolean(saved.reportDestination);
  const payload = {
    ...buildDiscoverPayload(saved),
    auto_deliver: emailPermitted,
    idempotency_key: reason === "startup" ? `startup_${today}` : null,
  };

  try {
    const res = await apiRequest(chrome.storage.local, "/v1/discover/run", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    const delStatus = res.delivery?.status || "skipped";
    const summary = {
      timestamp: new Date().toISOString(),
      reason,
      ok: true,
      status: "completed",
      fetchedCount: res.fetched_count ?? 0,
      newCount: res.new_count ?? 0,
      duplicateCount: res.duplicate_count ?? 0,
      deliveryMode: res.delivery?.delivery_mode || "none",
      deliveryStatus: delStatus,
      latestJob: res.new_jobs?.[0] || null,
      usage: res.usage || null,
      message:
        `Checked ${res.fetched_count ?? 0} job(s): ${res.new_count ?? 0} new, ${res.duplicate_count ?? 0} duplicate(s)` +
        (res.delivery?.sent
          ? ` • Mailed .xlsx (${res.delivery.delivery_mode})`
          : !emailPermitted && (res.new_count ?? 0) > 0
            ? " • Add email above to auto-mail"
            : ""),
    };
    await chrome.storage.local.set({ lastAutoRun: summary });
    chrome.runtime.sendMessage({ type: "VRITTHI_AUTO_UPDATED", data: summary }).catch(() => {});
    return summary;
  } catch (err) {
    const fail = {
      timestamp: new Date().toISOString(),
      reason,
      ok: false,
      status: "error",
      message: err?.message || "Startup job check failed.",
    };
    await chrome.storage.local.set({ lastAutoRun: fail });
    chrome.runtime.sendMessage({ type: "VRITTHI_AUTO_UPDATED", data: fail }).catch(() => {});
    return fail;
  }
}

export async function downloadExcelFile() {
  const saved = await chrome.storage.local.get(["server", "token"]);
  if (!saved.server || !saved.token) {
    throw new Error("Open Settings and enter Server URL and Access token.");
  }
  const cleanServer = normalizeSafeServerUrl(saved.server);
  let res;
  for (let attempt = 0; attempt <= 2; attempt += 1) {
    res = await fetch(`${cleanServer}/v1/report/xlsx`, {
      headers: { "X-Vritthi-Token": saved.token },
      ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? { signal: AbortSignal.timeout(45000) }
        : {}),
    });
    if ((res.status === 503 || res.status === 504) && attempt < 2) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    break;
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.detail || `Failed to download Excel report (HTTP ${res.status})`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const b64 = uint8ToBase64(bytes);
  const today = new Date().toISOString().slice(0, 10);
  const dataUrl = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${b64}`;
  await chrome.downloads.download({
    url: dataUrl,
    filename: `vritthi_jobs_${today}.xlsx`,
    saveAs: false,
  });
  return { downloaded: true, filename: `vritthi_jobs_${today}.xlsx` };
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 360 });
});

chrome.runtime.onStartup.addListener(() => {
  runAutoDiscovery({ reason: "startup" });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    runAutoDiscovery({ reason: "alarm" });
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "VRITTHI_RUN_DISCOVERY_NOW") {
    runAutoDiscovery({ reason: "manual" })
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || "Discovery failed" }));
    return true;
  }
  if (msg?.type === "VRITTHI_DOWNLOAD_XLSX") {
    downloadExcelFile()
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || "Download failed" }));
    return true;
  }
  return false;
});
