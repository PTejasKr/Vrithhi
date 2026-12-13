import { RESTRICTED_DOMAINS } from "../core/constants.js";
import { clearAndAppend, el, scoreBadgeClass, sendBg } from "./dom.js";

let currentWindowId = null;
let currentTab = null;

async function initPopup() {
  const win = await chrome.windows.getCurrent();
  currentWindowId = win.id;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab || null;

  // Bind Side Panel synchronously in click handler (no await before chrome.sidePanel.open)
  document.getElementById("openPanelBtn").addEventListener("click", () => {
    if (currentWindowId !== null && chrome.sidePanel?.open) {
      chrome.sidePanel.open({ windowId: currentWindowId }).catch((err) => {
        showBanner(`Could not open side panel: ${err.message}`, "error");
      });
    }
  });

  document.getElementById("captureJobBtn").addEventListener("click", () => runCapture("job"));
  document.getElementById("captureSocialBtn").addEventListener("click", () => runCapture("social"));
  document.getElementById("captureContactsBtn").addEventListener("click", () => runCapture("contacts"));

  renderTabBanner();

  try {
    const state = await sendBg("VRITTHI_GET_STATE");
    document.getElementById("profilePill").textContent =
      `${state.activeProfile?.name || "Profile"} • ${Object.keys(state.data?.jobs || {}).length} jobs`;
  } catch (err) {
    document.getElementById("profilePill").textContent = err.message;
  }
}

function renderTabBanner() {
  const hostEl = document.getElementById("tabHost");
  const badgeEl = document.getElementById("policyBadge");
  const hintEl = document.getElementById("tabHint");

  if (!currentTab?.url || !/^https?:\/\//i.test(currentTab.url)) {
    hostEl.textContent = "Unsupported internal page";
    badgeEl.className = "badge badge-neutral";
    badgeEl.textContent = "Inactive";
    hintEl.textContent = "Navigate to a job posting, social post, or company page to capture.";
    for (const id of ["captureJobBtn", "captureSocialBtn", "captureContactsBtn"]) {
      document.getElementById(id).disabled = true;
    }
    return;
  }

  const host = new URL(currentTab.url).hostname.toLowerCase();
  const isRestricted = RESTRICTED_DOMAINS.some((d) => host.includes(d));
  hostEl.textContent = host;

  if (isRestricted) {
    badgeEl.className = "badge badge-amber";
    badgeEl.textContent = "Restricted • User Click Only";
    hintEl.textContent = "Visible-page Tier 4 capture allowed only on your explicit click. No background crawling.";
  } else {
    badgeEl.className = "badge badge-navy";
    badgeEl.textContent = "Permitted Capture";
    hintEl.textContent = "ActiveTab ready: extracts full verbatim description, eligibility, contacts, and scores.";
  }
}

function showBanner(msg, type = "info") {
  const area = document.getElementById("feedbackArea");
  clearAndAppend(area, el("div", { class: `status-banner ${type}`, text: msg }));
}

async function runCapture(mode) {
  showBanner(`Capturing ${mode} from active tab…`);
  try {
    const result = await sendBg("VRITTHI_CAPTURE_TAB", { mode, tabId: currentTab?.id });
    if (mode === "job") {
      showBanner(
        result.duplicate?.isDuplicate
          ? "Duplicate detected — linked to canonical record without deletion."
          : "Captured and scored successfully.",
        "success"
      );
      renderJobResult(result);
    } else if (mode === "social") {
      showBanner(`Captured social opportunity on ${result.social.platform}.`, "success");
      clearAndAppend(
        document.getElementById("resultArea"),
        el("div", { class: "card stack" }, [
          el("strong", { text: result.social.extracted_role }),
          el("span", { class: "muted", text: `${result.social.platform} • ${result.social.account_handle}` }),
          el("p", { style: "margin:0; font-size:12px;", text: result.social.caption.slice(0, 220) }),
        ])
      );
    } else {
      showBanner(`Extracted ${result.contacts.length} public contact(s).`, "success");
      clearAndAppend(
        document.getElementById("resultArea"),
        el("div", { class: "card stack" }, result.contacts.length === 0
          ? [el("span", { class: "muted", text: "No publicly listed emails or leadership titles found on visible page." })]
          : result.contacts.slice(0, 4).map((c) =>
              el("div", { class: "between" }, [
                el("span", { text: `${c.full_name !== "unavailable" ? c.full_name : c.designation} (${c.public_email !== "unavailable" ? c.public_email : c.recruitment_email})` }),
                el("span", { class: "badge badge-amber", text: c.verification_status }),
              ])
            ))
      );
    }
  } catch (err) {
    showBanner(err.message, "error");
  }
}

function renderJobResult(res) {
  const { job, classification, score, duplicate } = res;
  const miniScores = [
    ["Overall", score.overall_relevance],
    ["Fresher", score.fresher_compatibility],
    ["Skills", score.technical_skills_match],
    ["Remote", score.remote_compatibility],
    ["Exp", score.experience_compatibility],
  ];

  const card = el("div", { class: "card stack" }, [
    el("div", { class: "between" }, [
      el("strong", { text: job.title, style: "font-size: 13px;" }),
      el("span", { class: `badge ${scoreBadgeClass(score.overall_relevance)} mono-num`, text: `${score.overall_relevance}/100` }),
    ]),
    el("div", { class: "muted", text: `${job.company.name} • ${job.location.remote_status} • ${job.employment_types.join(", ")}` }),
    el("div", { class: "row" }, [
      el("span", { class: "badge badge-navy", text: classification.primary }),
      duplicate?.isDuplicate
        ? el("span", { class: "badge badge-amber", text: "Linked Duplicate" })
        : el("span", { class: "badge badge-green", text: "Canonical Record" }),
    ]),
    el("div", { class: "score-grid" }, miniScores.map(([lbl, val]) =>
      el("div", { class: "score-mini" }, [
        el("span", { class: "score-mini-val mono-num", text: val }),
        el("span", { class: "score-mini-lbl", text: lbl }),
      ])
    )),
    el("div", { class: "muted", style: "font-size:11px;", text: score.explanations.fresher_compatibility }),
    el("div", { class: "row" }, [
      el("button", {
        class: "btn btn-sm",
        text: "Save Job",
        onClick: async (e) => {
          e.target.disabled = true;
          await sendBg("VRITTHI_SAVE_JOB", { jobId: job.id });
          e.target.textContent = "Saved ✓";
        },
      }),
      el("button", {
        class: "btn btn-sm",
        text: "Track Application",
        onClick: async (e) => {
          e.target.disabled = true;
          await sendBg("VRITTHI_UPSERT_APPLICATION", {
            application: {
              job_id: job.id,
              company: job.company.name,
              position: job.title,
              application_url: job.application.url,
              status: "Draft",
            },
          });
          e.target.textContent = "Tracked ✓";
        },
      }),
    ]),
  ]);

  clearAndAppend(document.getElementById("resultArea"), card);
}

initPopup();
