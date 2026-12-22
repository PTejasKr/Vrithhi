import {
  BOOLEAN_SETTINGS,
  QUICK_FILTER_CATEGORIES,
  ROLE_CATEGORIES,
  SETTINGS_FIELDS,
  apiRequest,
  computeUsageDisplay,
  fetchRecentCaptures,
  formatCaptureConfirmation,
  formatRelativeAge,
  saveSettingsAndTest,
} from "./popup_core.js";

const $ = (id) => document.getElementById(id);

let activeRecentCategory = "All";

function categoryBadgeClass(category) {
  const c = String(category || "").toLowerCase();
  if (c.includes("backend")) return "cat-badge cat-backend";
  if (c.includes("fullstack")) return "cat-badge cat-fullstack";
  if (c.includes("frontend")) return "cat-badge cat-frontend";
  if (c.includes("design")) return "cat-badge cat-design";
  if (c.includes("marketing")) return "cat-badge cat-marketing";
  if (c.includes("product")) return "cat-badge cat-product";
  if (c.includes("sales")) return "cat-badge cat-sales";
  if (c.includes("devops")) return "cat-badge cat-devops";
  if (c.includes("data")) return "cat-badge cat-data";
  return "cat-badge";
}

function initCategoryFilterControls() {
  const sel = $("recentCategory");
  sel.replaceChildren();
  for (const cat of ROLE_CATEGORIES) {
    const opt = document.createElement("option");
    opt.value = cat;
    opt.textContent = cat === "All" ? "All categories" : cat;
    sel.appendChild(opt);
  }
  sel.value = activeRecentCategory;

  const chips = $("recentCategoryChips");
  chips.replaceChildren();
  for (const cat of QUICK_FILTER_CATEGORIES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = cat === activeRecentCategory ? "filter-chip active" : "filter-chip";
    btn.dataset.category = cat;
    btn.textContent = cat;
    btn.addEventListener("click", () => selectRecentCategory(cat));
    chips.appendChild(btn);
  }
}

function syncCategoryFilterUi(category) {
  activeRecentCategory = category || "All";
  if ($("recentCategory").value !== activeRecentCategory) {
    $("recentCategory").value = activeRecentCategory;
  }
  for (const chip of $("recentCategoryChips").querySelectorAll(".filter-chip")) {
    chip.classList.toggle("active", chip.dataset.category === activeRecentCategory);
  }
}

function renderRecentItems(items) {
  const list = $("recentsList");
  list.replaceChildren();
  if (!Array.isArray(items) || items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "recent-empty";
    empty.textContent =
      activeRecentCategory === "All"
        ? "No job postings found in the last 24 hours yet."
        : `No ${activeRecentCategory} job postings found in the last 24 hours.`;
    list.appendChild(empty);
    return;
  }

  for (const item of items) {
    const card = document.createElement("article");
    card.className = "recent-item";

    const head = document.createElement("div");
    head.className = "recent-head";

    const targetUrl = item.apply_url || item.url || "";
    const titleEl = /^https?:\/\//i.test(targetUrl)
      ? Object.assign(document.createElement("a"), {
          href: targetUrl,
          target: "_blank",
          rel: "noopener noreferrer",
        })
      : document.createElement("span");
    titleEl.className = "recent-title";
    titleEl.textContent = item.title || item.structured?.title || "Untitled role";

    const cat = item.role_category || "Other";
    const badge = document.createElement("span");
    badge.className = categoryBadgeClass(cat);
    badge.textContent = cat;

    head.append(titleEl, badge);

    const company = item.company || item.structured?.company || "Unknown company";
    const age = formatRelativeAge(item.created_at);
    const metaParts = [company];
    if (item.source_id && item.source_id !== "user_capture") metaParts.push(item.source_id);
    if (age) metaParts.push(age);
    if (item.date_posted && item.date_posted !== "unavailable") metaParts.push(`Posted ${item.date_posted}`);

    const meta = document.createElement("div");
    meta.className = "recent-meta";
    meta.textContent = metaParts.join(" · ");

    card.append(head, meta);
    list.appendChild(card);
  }
}

async function refreshRecents({ silent = false } = {}) {
  try {
    const data = await fetchRecentCaptures(chrome.storage.local, {
      hours: 24,
      category: activeRecentCategory,
      limit: 100,
    });
    const items = Array.isArray(data?.items) ? data.items : [];
    const badge = $("recentsCountBadge");
    if (activeRecentCategory === "All") {
      badge.textContent = String(items.length);
      badge.hidden = items.length === 0;
    }
    renderRecentItems(items);
  } catch (err) {
    if (!silent) showError(err.message);
  }
}

function switchTab(tabName) {
  const isRecents = tabName === "recents";
  $("mainView").hidden = isRecents;
  $("recentsView").hidden = !isRecents;
  $("tabMain").classList.toggle("active", !isRecents);
  $("tabMain").setAttribute("aria-selected", String(!isRecents));
  $("tabRecents").classList.toggle("active", isRecents);
  $("tabRecents").setAttribute("aria-selected", String(isRecents));
  if (isRecents) {
    refreshRecents();
  }
}

async function selectRecentCategory(category) {
  showError("");
  syncCategoryFilterUi(category);
  await refreshRecents();
}

function setStatus(state, text) {
  $("status").className = state ? `status-pill ${state}` : "status-pill";
  $("statusText").textContent = text;
}

function showError(msg) {
  $("error").hidden = !msg;
  $("error").textContent = msg || "";
}

function setAutoNotice(msg, isOk = false) {
  const el = $("autoPill");
  el.className = isOk ? "auto-pill ok" : "auto-pill";
  el.textContent = msg;
}

function renderAutoPill(lastAutoRun) {
  if (!lastAutoRun) {
    setAutoNotice("Auto-check on browser startup: Ready");
    return;
  }
  const timePart = lastAutoRun.timestamp ? ` (${lastAutoRun.timestamp.slice(11, 16)} UTC)` : "";
  setAutoNotice(`${lastAutoRun.message || "Auto-check ready"}${timePart}`, Boolean(lastAutoRun.ok));
}

function renderUsage(u) {
  const display = computeUsageDisplay(u);
  $("bar").style.width = `${display.pct}%`;
  $("barWrap").className = display.barClass ? `bar ${display.barClass}` : "bar";
  $("usage").textContent = display.usageText;
  setStatus(display.statusState, display.statusText);
  $("warnNote").hidden = !display.warningNote;
  $("warnNote").textContent = display.warningNote;
}

function updateEmailPermissionBadge() {
  const dest = $("reportDestination").value.trim();
  const consent = $("emailConsent").checked;
  const badge = $("emailPermBadge");
  if (dest && consent) {
    badge.className = "status-pill ok";
    badge.textContent = "Permitted";
  } else {
    badge.className = "status-pill warn";
    badge.textContent = "Not Permitted";
  }
}

async function refreshScreenPermissionBadge() {
  const badge = $("screenPermBadge");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || !/^https?:\/\//i.test(tab.url)) {
      badge.className = "status-pill";
      badge.textContent = "Open Web Tab";
      return;
    }
    const originPattern = `${new URL(tab.url).origin}/*`;
    const hasOrigin = chrome.permissions?.contains
      ? await chrome.permissions.contains({ origins: [originPattern] })
      : true;
    badge.className = "status-pill ok";
    badge.textContent = hasOrigin ? "Permitted" : "ActiveTab Ready";
  } catch {
    badge.className = "status-pill ok";
    badge.textContent = "ActiveTab Ready";
  }
}

async function syncServerInputsIfNeeded() {
  const saved = await chrome.storage.local.get(["server", "token"]);
  const draftServer = $("server").value.trim();
  const draftToken = $("token").value.trim();
  const updates = {};
  if (draftServer && (!saved.server || draftServer !== saved.server)) updates.server = draftServer;
  if (draftToken && (!saved.token || draftToken !== saved.token)) updates.token = draftToken;
  if (Object.keys(updates).length > 0) {
    await chrome.storage.local.set(updates);
  }
  const activeServer = updates.server || saved.server || draftServer;
  if (activeServer) {
    await ensureServerOriginPermission(activeServer);
  }
}

async function ensureServerOriginPermission(serverUrl) {
  if (!serverUrl || !chrome.permissions?.request) return true;
  let parsed;
  try {
    parsed = new URL(serverUrl);
  } catch {
    throw new Error("Server URL must be a valid http:// or https:// URL.");
  }
  if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
    return true;
  }
  const granted = await chrome.permissions.request({ origins: [`${parsed.origin}/*`] });
  if (!granted) {
    throw new Error(`Host permission denied for ${parsed.origin}. Allow access to connect.`);
  }
  return true;
}

async function refresh() {
  const { lastAutoRun } = await chrome.storage.local.get(["lastAutoRun"]);
  renderAutoPill(lastAutoRun);
  updateEmailPermissionBadge();
  await refreshScreenPermissionBadge();
  try {
    const usage = await apiRequest(chrome.storage.local, "/v1/usage");
    renderUsage(usage);
    if (usage.has_api_key) {
      $("apikey").placeholder = "saved on server (leave blank to keep)";
    }
    await refreshRecents({ silent: true });
  } catch (err) {
    setStatus(err.status === 401 ? "bad" : "", err.status === 401 ? "Invalid token" : "Not connected");
    $("usage").textContent = err.message;
  }
}

$("tabMain").addEventListener("click", () => switchTab("main"));
$("tabRecents").addEventListener("click", () => switchTab("recents"));
$("recentCategory").addEventListener("change", () => selectRecentCategory($("recentCategory").value));
$("refreshRecents").addEventListener("click", () => {
  showError("");
  refreshRecents();
});

$("settingsToggleBtn").addEventListener("click", () => {
  const drawer = $("settingsDrawer");
  const nextOpen = drawer.hidden;
  drawer.hidden = !nextOpen;
  $("settingsToggleBtn").setAttribute("aria-expanded", String(nextOpen));
});

$("grantScreenBtn").addEventListener("click", async () => {
  showError("");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || !/^https?:\/\//i.test(tab.url)) {
      throw new Error("Open an http:// or https:// web page first to grant screen access.");
    }
    const originPattern = `${new URL(tab.url).origin}/*`;
    const granted = await chrome.permissions.request({ origins: [originPattern] });
    if (!granted) {
      throw new Error(`Screen permission was declined for ${originPattern}.`);
    }
    await refreshScreenPermissionBadge();
    setAutoNotice(`Screen access permitted for ${new URL(tab.url).hostname}`, true);
  } catch (err) {
    showError(err.message);
  }
});

$("emailLoginBtn").addEventListener("click", async () => {
  showError("");
  try {
    const granted = await chrome.permissions.request({ permissions: ["identity", "identity.email"] });
    if (!granted) {
      throw new Error("Email login permission was declined. You can still type your email below.");
    }
    const info = await chrome.identity.getProfileUserInfo({ accountStatus: "ANY" });
    if (info?.email) {
      $("reportDestination").value = info.email;
      $("emailConsent").checked = true;
      await chrome.storage.local.set({ reportDestination: info.email, emailConsent: true });
      updateEmailPermissionBadge();
      setAutoNotice(`Signed in as ${info.email} — Excel links will mail here.`, true);
    } else {
      setAutoNotice("No signed-in Chrome email found; enter your email below.");
    }
  } catch (err) {
    showError(err.message || "Could not read Chrome email; enter your email manually below.");
  }
});

$("reportDestination").addEventListener("change", async () => {
  const val = $("reportDestination").value.trim();
  await chrome.storage.local.set({ reportDestination: val });
  updateEmailPermissionBadge();
});

$("emailConsent").addEventListener("change", async () => {
  await chrome.storage.local.set({ emailConsent: $("emailConsent").checked });
  updateEmailPermissionBadge();
});

$("preset").addEventListener("change", () => {
  if ($("preset").value) {
    $("base").value = $("preset").value;
  }
});

$("capture").addEventListener("click", async () => {
  showError("");
  $("capture").disabled = true;
  setStatus("", "Reading screen…");
  try {
    await syncServerInputsIfNeeded();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) {
      throw new Error("Open a web page (http:// or https://) before capturing.");
    }
    let page;
    try {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => ({
          url: location.href,
          html: document.documentElement.outerHTML.slice(0, 2500000),
          text: (document.body?.innerText || "").slice(0, 450000),
        }),
      });
      page = result;
    } catch {
      throw new Error("Cannot read this tab (restricted Chrome page or PDF). Open a regular job webpage.");
    }
    if (!page || (!page.html && !page.text)) {
      throw new Error("Page has no readable content yet. Wait for it to finish loading and retry.");
    }
    setStatus("", "Analyzing…");
    const response = await apiRequest(chrome.storage.local, "/v1/capture", {
      method: "POST",
      body: JSON.stringify(page),
    });
    const dest = $("emailConsent").checked ? $("reportDestination").value.trim() : "";
    setAutoNotice(formatCaptureConfirmation(response, dest), Boolean(response.is_listing));
    renderUsage(response.usage);
    await refreshRecents({ silent: true });
  } catch (err) {
    if (err.body?.usage) {
      renderUsage(err.body.usage);
    } else {
      setStatus("bad", err.status === 401 ? "Invalid token" : "Failed");
    }
    showError(err.message);
  } finally {
    $("capture").disabled = false;
  }
});

$("checkJobs").addEventListener("click", async () => {
  showError("");
  $("checkJobs").disabled = true;
  setAutoNotice("Checking jobs & mailing Excel links…");
  try {
    await syncServerInputsIfNeeded();
    await chrome.storage.local.set({
      reportDestination: $("reportDestination").value.trim(),
      emailConsent: $("emailConsent").checked,
    });
    const res = await chrome.runtime.sendMessage({ type: "VRITTHI_RUN_DISCOVERY_NOW" });
    if (!res?.ok || !res.data?.ok) {
      throw new Error(res?.error || res?.data?.message || "Job check failed.");
    }
    renderAutoPill(res.data);
    if (res.data.usage) renderUsage(res.data.usage);
    await refreshRecents({ silent: true });
  } catch (err) {
    showError(err.message);
  } finally {
    $("checkJobs").disabled = false;
  }
});

$("downloadXlsx").addEventListener("click", async () => {
  showError("");
  $("downloadXlsx").disabled = true;
  try {
    await syncServerInputsIfNeeded();
    const res = await chrome.runtime.sendMessage({ type: "VRITTHI_DOWNLOAD_XLSX" });
    if (!res?.ok) throw new Error(res?.error || "Excel download failed.");
    setAutoNotice(`Downloaded ${res.data.filename}`, true);
  } catch (err) {
    showError(err.message);
  } finally {
    $("downloadXlsx").disabled = false;
  }
});

$("deliverNow").addEventListener("click", async () => {
  showError("");
  $("deliverNow").disabled = true;
  try {
    if (!$("emailConsent").checked) {
      throw new Error("Enable email permission checkbox above before mailing.");
    }
    const dest = $("reportDestination").value.trim();
    const res = await apiRequest(chrome.storage.local, "/v1/report/deliver", {
      method: "POST",
      body: JSON.stringify({ destination: dest || null, unsent_only: false }),
    });
    const mode = res.delivery?.delivery_mode || "report";
    const st = res.delivery?.status || "done";
    setAutoNotice(`Mailed Excel (${res.job_count} jobs) via ${mode}: ${st}`, Boolean(res.delivery?.sent));
  } catch (err) {
    showError(err.message);
  } finally {
    $("deliverNow").disabled = false;
  }
});

async function saveAllSettings() {
  const values = Object.fromEntries(SETTINGS_FIELDS.map((f) => [f, $(f).value.trim()]));
  const booleans = {
    autoCheckStartup: $("autoCheckStartup").checked,
    srcRemotive: $("srcRemotive").checked,
    srcHimalayas: $("srcHimalayas").checked,
    srcArbeitnow: $("srcArbeitnow").checked,
    srcJobicy: $("srcJobicy").checked,
    srcHackernews: $("srcHackernews").checked,
    enrichWithAi: $("enrichWithAi").checked,
    emailConsent: $("emailConsent").checked,
  };
  await ensureServerOriginPermission(values.server);
  const { testRes, deliveryOnly } = await saveSettingsAndTest({
    storageApi: chrome.storage.local,
    values,
    booleans,
    apiKey: $("apikey").value,
  });
  $("apikey").value = "";
  updateEmailPermissionBadge();
  if (testRes?.usage) renderUsage(testRes.usage);
  else await refresh();
  if (deliveryOnly) {
    setAutoNotice("Connected & saved settings (deterministic zero-key mode active).", true);
  }
}

$("quickConnectBtn").addEventListener("click", async () => {
  $("quickConnectBtn").disabled = true;
  showError("");
  try {
    await saveAllSettings();
  } catch (err) {
    showError(err.message);
    setStatus("bad", err.status === 401 ? "Invalid token" : "Setup failed");
  } finally {
    $("quickConnectBtn").disabled = false;
  }
});

$("save").addEventListener("click", async () => {
  $("save").disabled = true;
  showError("");
  try {
    await saveAllSettings();
  } catch (err) {
    showError(err.message);
    setStatus("bad", err.status === 401 ? "Invalid token" : "Setup failed");
  } finally {
    $("save").disabled = false;
  }
});

$("testConn").addEventListener("click", async () => {
  $("testConn").disabled = true;
  showError("");
  try {
    const serverVal = $("server").value.trim();
    const tokenVal = $("token").value.trim();
    if (serverVal && tokenVal) {
      await chrome.storage.local.set({ server: serverVal, token: tokenVal });
    }
    await ensureServerOriginPermission(serverVal);
    const res = await apiRequest(chrome.storage.local, "/v1/setup/test", { method: "POST" });
    if (res?.usage) renderUsage(res.usage);
    else await refresh();
  } catch (err) {
    showError(err.message);
    setStatus("bad", "Connection failed");
  } finally {
    $("testConn").disabled = false;
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "VRITTHI_AUTO_UPDATED" && msg.data) {
    renderAutoPill(msg.data);
    if (msg.data.usage) renderUsage(msg.data.usage);
  }
});

(async () => {
  const saved = await chrome.storage.local.get([...SETTINGS_FIELDS, ...BOOLEAN_SETTINGS]);
  for (const field of SETTINGS_FIELDS) {
    if (saved[field] !== undefined) $(field).value = saved[field];
  }
  if (!saved.server) {
    $("server").value = "https://vritthi-ptk.fly.dev";
  }
  for (const flag of BOOLEAN_SETTINGS) {
    if (saved[flag] !== undefined && $(flag)) $(flag).checked = Boolean(saved[flag]);
  }
  initCategoryFilterControls();
  await refresh();
})();
