import {
  APPLICATION_STATUSES,
  DEFAULT_WEIGHTS,
  OUTREACH_TEMPLATE_TYPES,
  REPORT_SHEETS,
  UNAVAILABLE,
  VERIFICATION_STATUS,
  WEIGHT_LABELS,
} from "../core/constants.js";
import { AI_MODES } from "../core/ai_adapter.js";
import { ConnectorRegistry } from "../core/connectors.js";
import { validateUrlPolicy, validateWeights } from "../core/schema.js";
import {
  base64ToUint8,
  clearAndAppend,
  el,
  scoreBadgeClass,
  sendBg,
  triggerFileDownload,
  verificationBadgeClass,
} from "./dom.js";

let appState = null;
let activeTab = "overview";
let jobSearchQuery = "";
let jobFilter = "all"; // all | fresher | remote | saved
let jobSort = "overall_relevance";
let expandedJobIds = new Set();
let fullDescOpenIds = new Set();
let compareJobIds = new Set();
let showCompareView = false;
let contactFilter = "all"; // all | recruiters | leadership
let activeDraftId = null;

async function refreshState() {
  appState = await sendBg("VRITTHI_GET_STATE");
  renderProfileSwitcher();
  renderCurrentView();
}

function showNotice(message, type = "info") {
  const root = document.getElementById("globalNotice");
  if (!message) {
    root.replaceChildren();
    return;
  }
  clearAndAppend(root, el("div", { class: `status-banner ${type}`, text: message }));
}

function renderProfileSwitcher() {
  const select = document.getElementById("activeProfileSelect");
  const profiles = appState.registry?.profiles || [];
  const activeId = appState.registry?.activeProfileId;
  clearAndAppend(
    select,
    profiles.map((p) => el("option", { value: p.id, text: p.name, selected: p.id === activeId ? "selected" : null }))
  );
  select.value = activeId;
}

async function captureActiveTabWithFallback(mode = "job") {
  showNotice(`Capturing ${mode} from active tab…`);
  try {
    const res = await sendBg("VRITTHI_CAPTURE_TAB", { mode });
    showNotice(`Captured ${mode} successfully.`, "success");
    await refreshState();
    return res;
  } catch (err) {
    // Side Panel doesn't hold activeTab unless toolbar icon was clicked; offer 1-click origin grant on user click
    if (/Cannot access|permission|manifest/i.test(err.message)) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.url && /^https?:\/\//i.test(tab.url)) {
        const originPattern = `${new URL(tab.url).origin}/*`;
        const granted = await chrome.permissions.request({ origins: [originPattern] });
        if (granted) {
          const retry = await sendBg("VRITTHI_CAPTURE_TAB", { mode, tabId: tab.id });
          showNotice(`Permission granted for ${originPattern} & captured ${mode}.`, "success");
          await refreshState();
          return retry;
        }
      }
    }
    showNotice(err.message, "error");
    return null;
  }
}

function renderCurrentView() {
  const root = document.getElementById("viewRoot");
  if (!appState) return;
  if (activeTab === "overview") renderOverview(root);
  else if (activeTab === "jobs") renderJobs(root);
  else if (activeTab === "contacts") renderContacts(root);
  else if (activeTab === "social") renderSocial(root);
  else if (activeTab === "tracker") renderTrackerAndOutreach(root);
  else if (activeTab === "reports") renderReports(root);
  else if (activeTab === "settings") renderSettings(root);
}

function renderOverview(root) {
  const data = appState.data;
  const allJobs = Object.values(data.jobs || {});
  const canonical = allJobs.filter((j) => !j.canonical_job_id);
  const fresherCount = canonical.filter((j) => data.classifications[j.id]?.primary !== "Experienced candidates only").length;
  const remoteCount = canonical.filter((j) => ["remote", "hybrid"].includes(j.location?.remote_status)).length;
  const contactsCount = Object.keys(data.contacts || {}).length;
  const appsCount = Object.keys(data.applications || {}).length;
  const aiMode = data.preferences?.aiConfig?.mode || "NOT_CONFIGURED";

  const today = new Date().toISOString().slice(0, 10);
  const dueFollowUps = Object.values(data.applications || {}).filter(
    (a) => a.follow_up_date && a.follow_up_date !== UNAVAILABLE && a.follow_up_date <= today &&
      !["Offer", "Rejected", "Withdrawn"].includes(a.status)
  );

  const topMatches = canonical
    .map((j) => ({ j, s: data.scores[j.id]?.overall_relevance ?? 0, c: data.classifications[j.id]?.primary }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 5);

  clearAndAppend(root, [
    el("div", { class: "kpi-grid" }, [
      kpiCard("Canonical Jobs", canonical.length, `${allJobs.length - canonical.length} duplicates linked`),
      kpiCard("Fresher Eligible", fresherCount, "Includes internships & 0–2 yr"),
      kpiCard("Remote / Hybrid", remoteCount, `${contactsCount} public contacts`),
      kpiCard("Tracked Apps", appsCount, `${dueFollowUps.length} follow-up(s) due`),
    ]),

    el("div", { class: "card stack" }, [
      el("div", { class: "between" }, [
        el("h2", { text: "Inference & Discovery Status", style: "font-size:13px;" }),
        el("span", {
          class: aiMode === "NOT_CONFIGURED" ? "badge badge-neutral" : "badge badge-green",
          text: aiMode === "NOT_CONFIGURED" ? "Deterministic Mode (AI Not Configured)" : aiMode,
        }),
      ]),
      el("div", { class: "row" }, [
        el("button", { class: "btn btn-sm btn-primary", text: "Sync Enabled Tier 1/2 Feeds", onClick: runConnectorSync }),
        el("button", { class: "btn btn-sm", text: "Generate Daily Digest", onClick: async () => {
          const d = await sendBg("VRITTHI_BUILD_DIGEST");
          showNotice(`Daily digest generated: ${d.topJobs.length} top matches, ${d.dueFollowUps.length} follow-ups due.`, "success");
          await refreshState();
        } }),
      ]),
      renderSourceHealthList(data.sourceHealth),
    ]),

    dueFollowUps.length > 0 ? el("div", { class: "card stack" }, [
      el("h2", { text: "Follow-up Reminders Due", style: "font-size:13px;" }),
      ...dueFollowUps.map((a) => el("div", { class: "between well" }, [
        el("span", { text: `${a.position} @ ${a.company}` }),
        el("span", { class: "badge badge-amber", text: `Due ${a.follow_up_date}` }),
      ])),
    ]) : null,

    el("div", { class: "card stack" }, [
      el("h2", { text: "Top Relevance Matches", style: "font-size:13px;" }),
      ...(topMatches.length === 0
        ? [el("p", { class: "muted", text: "No jobs captured yet. Visit a job page and click Capture Tab, or enable Tier 1/2 feeds in Settings." })]
        : topMatches.map(({ j, s, c }) =>
            el("div", { class: "between well" }, [
              el("div", {}, [
                el("div", { style: "font-weight:600;", text: j.title }),
                el("div", { class: "muted", style: "font-size:11px;", text: `${j.company.name} • ${c}` }),
              ]),
              el("span", { class: `badge ${scoreBadgeClass(s)} mono-num`, text: `${s}/100` }),
            ])
          )),
    ]),

    el("div", { class: "card stack" }, [
      el("h2", { text: "Recent Audit Log", style: "font-size:13px;" }),
      ...(data.auditLogs || []).slice(0, 6).map((log) =>
        el("div", { class: "between", style: "font-size:11px;" }, [
          el("span", { text: `${log.action}: ${log.detail}` }),
          el("span", { class: "muted mono-num", text: log.timestamp.slice(11, 19) }),
        ])
      ),
    ]),
  ]);
}

function kpiCard(labelText, value, subText) {
  return el("div", { class: "kpi-card" }, [
    el("div", { class: "muted", style: "font-size:11px;", text: labelText }),
    el("div", { class: "kpi-val mono-num", text: value }),
    el("div", { class: "muted", style: "font-size:11px;", text: subText }),
  ]);
}

function renderSourceHealthList(healthMap = {}) {
  const entries = Object.values(healthMap);
  if (entries.length === 0) {
    return el("div", { class: "muted", style: "font-size:11px;", text: "No automated connector runs recorded yet. Configure Tier 1/2 sources in Settings." });
  }
  return el("div", { class: "stack", style: "gap:4px;" }, entries.map((h) =>
    el("div", { class: "between", style: "font-size:11px;" }, [
      el("span", { text: `${h.source_id} (${h.lastRunAt ? h.lastRunAt.slice(0, 16).replace("T", " ") : "never"})` }),
      el("span", { class: `badge ${h.status === "HEALTHY" ? "badge-green" : "badge-red"}`, text: h.status }),
    ])
  ));
}

async function runConnectorSync() {
  showNotice("Running enabled Tier 1/2 connectors…");
  try {
    const runs = await sendBg("VRITTHI_RUN_CONNECTORS");
    if (runs.length === 0) {
      showNotice("No connectors are enabled. Enable Remotive, Himalayas, Greenhouse, Lever, or Ashby in Settings.", "info");
    } else {
      const added = runs.reduce((acc, r) => acc + r.addedCount, 0);
      const dups = runs.reduce((acc, r) => acc + r.duplicateCount, 0);
      showNotice(`Synced ${runs.length} source(s): ${added} new job(s), ${dups} duplicate(s) linked.`, "success");
    }
    await refreshState();
  } catch (err) {
    showNotice(err.message, "error");
  }
}

function renderJobs(root) {
  const data = appState.data;
  let jobs = Object.values(data.jobs || {});

  if (jobFilter === "fresher") {
    jobs = jobs.filter((j) => !j.canonical_job_id && data.classifications[j.id]?.primary !== "Experienced candidates only");
  } else if (jobFilter === "remote") {
    jobs = jobs.filter((j) => !j.canonical_job_id && ["remote", "hybrid"].includes(j.location?.remote_status));
  } else if (jobFilter === "saved") {
    jobs = jobs.filter((j) => Boolean(data.savedJobs[j.id]));
  } else {
    jobs = jobs.filter((j) => !j.canonical_job_id);
  }

  if (jobSearchQuery.trim()) {
    const q = jobSearchQuery.toLowerCase();
    jobs = jobs.filter((j) => {
      const desc = data.descriptions[j.id]?.original_text || "";
      return `${j.title} ${j.company.name} ${desc}`.toLowerCase().includes(q);
    });
  }

  jobs.sort((a, b) => {
    if (jobSort === "newest") {
      return String(b.discovered_at).localeCompare(String(a.discovered_at));
    }
    return (data.scores[b.id]?.[jobSort] ?? 0) - (data.scores[a.id]?.[jobSort] ?? 0);
  });

  const urlInput = el("input", { type: "url", placeholder: "Submit permitted Tier 1–3 URL (non-restricted)…" });

  const controls = el("div", { class: "card stack" }, [
    el("div", { class: "row" }, [
      el("button", { class: "btn btn-primary btn-sm", text: "Capture Active Tab", onClick: () => captureActiveTabWithFallback("job") }),
      el("button", { class: "btn btn-sm", text: "Sync Feeds", onClick: runConnectorSync }),
      compareJobIds.size >= 2
        ? el("button", {
            class: "btn btn-sm",
            text: showCompareView ? "Close Compare" : `Compare (${compareJobIds.size}/4)`,
            onClick: () => {
              showCompareView = !showCompareView;
              renderCurrentView();
            },
          })
        : null,
    ]),
    el("div", { class: "row" }, [
      el("div", { style: "flex:1;" }, [urlInput]),
      el("button", {
        class: "btn btn-sm",
        text: "Fetch URL",
        onClick: async () => {
          const rawUrl = urlInput.value.trim();
          const policy = validateUrlPolicy(rawUrl);
          if (!policy.valid || policy.restricted) {
            showNotice(policy.reason, "error");
            return;
          }
          const originPattern = `${new URL(policy.url).origin}/*`;
          const granted = await chrome.permissions.request({ origins: [originPattern] });
          if (!granted) {
            showNotice("Origin permission is required to fetch that URL.", "error");
            return;
          }
          showNotice("Fetching & extracting URL…");
          try {
            await sendBg("VRITTHI_SUBMIT_URL", { url: policy.url });
            urlInput.value = "";
            showNotice("URL ingested and scored.", "success");
            await refreshState();
          } catch (err) {
            showNotice(err.message, "error");
          }
        },
      }),
    ]),
    el("div", { class: "grid-2" }, [
      el("input", {
        type: "text",
        placeholder: "Search title, company, skill…",
        value: jobSearchQuery,
        onInput: (e) => {
          jobSearchQuery = e.target.value;
          renderCurrentView();
        },
      }),
      el("div", { class: "row", style: "gap:4px;" }, [
        el("select", {
          style: "flex:1;",
          onChange: (e) => {
            jobFilter = e.target.value;
            renderCurrentView();
          },
        }, [
          el("option", { value: "all", text: "All Canonical", selected: jobFilter === "all" ? "selected" : null }),
          el("option", { value: "fresher", text: "Fresher Eligible", selected: jobFilter === "fresher" ? "selected" : null }),
          el("option", { value: "remote", text: "Remote / Hybrid", selected: jobFilter === "remote" ? "selected" : null }),
          el("option", { value: "saved", text: "Saved Jobs", selected: jobFilter === "saved" ? "selected" : null }),
        ]),
        el("select", {
          style: "flex:1;",
          onChange: (e) => {
            jobSort = e.target.value;
            renderCurrentView();
          },
        }, [
          el("option", { value: "overall_relevance", text: "Sort: Overall", selected: jobSort === "overall_relevance" ? "selected" : null }),
          el("option", { value: "fresher_compatibility", text: "Sort: Fresher", selected: jobSort === "fresher_compatibility" ? "selected" : null }),
          el("option", { value: "technical_skills_match", text: "Sort: Skills", selected: jobSort === "technical_skills_match" ? "selected" : null }),
          el("option", { value: "remote_compatibility", text: "Sort: Remote", selected: jobSort === "remote_compatibility" ? "selected" : null }),
          el("option", { value: "experience_compatibility", text: "Sort: Experience", selected: jobSort === "experience_compatibility" ? "selected" : null }),
          el("option", { value: "newest", text: "Sort: Newest", selected: jobSort === "newest" ? "selected" : null }),
        ]),
      ]),
    ]),
  ]);

  const compareCard = showCompareView && compareJobIds.size >= 2
    ? renderComparisonTable([...compareJobIds].map((id) => data.jobs[id]).filter(Boolean), data)
    : null;

  const jobCards = jobs.length === 0
    ? [el("div", { class: "card muted", text: "No matching opportunities found." })]
    : jobs.map((job) => renderJobCard(job, data));

  clearAndAppend(root, [controls, compareCard, ...jobCards]);
}

function renderComparisonTable(selectedJobs, data) {
  const rows = [
    ["Company", (j) => j.company.name],
    ["Classification", (j) => data.classifications[j.id]?.primary || UNAVAILABLE],
    ["Overall Score", (j) => `${data.scores[j.id]?.overall_relevance ?? 0}/100`],
    ["Fresher Score", (j) => `${data.scores[j.id]?.fresher_compatibility ?? 0}/100`],
    ["Skills Score", (j) => `${data.scores[j.id]?.technical_skills_match ?? 0}/100`],
    ["Remote Status", (j) => j.location.remote_status],
    ["Min–Max Exp", (j) => j.experience.min_years !== null ? `${j.experience.min_years}–${j.experience.max_years ?? "+"} yrs` : UNAVAILABLE],
    ["Extracted Tech", (j) => [
      ...(data.descriptions[j.id]?.technical_requirements?.languages || []),
      ...(data.descriptions[j.id]?.technical_requirements?.frameworks || []),
    ].slice(0, 6).join(", ") || UNAVAILABLE],
    ["Compensation", (j) => j.compensation.min !== null ? `${j.compensation.currency} ${j.compensation.min}` : j.compensation.paid_status],
  ];

  return el("div", { class: "card stack", style: "overflow-x:auto;" }, [
    el("div", { class: "between" }, [
      el("strong", { text: `Side-by-Side Comparison (${selectedJobs.length} listings)` }),
      el("button", { class: "btn btn-sm", text: "Clear", onClick: () => { compareJobIds.clear(); showCompareView = false; renderCurrentView(); } }),
    ]),
    el("table", { class: "compare-table" }, [
      el("thead", {}, el("tr", {}, [
        el("th", { text: "Field" }),
        ...selectedJobs.map((j) => el("th", { text: j.title })),
      ])),
      el("tbody", {}, rows.map(([label, getter]) =>
        el("tr", {}, [
          el("td", { style: "font-weight:600;", text: label }),
          ...selectedJobs.map((j) => el("td", { text: getter(j) })),
        ])
      )),
    ]),
  ]);
}

function renderJobCard(job, data) {
  const cls = data.classifications[job.id] || { primary: UNAVAILABLE, secondary: [], evidence: [] };
  const sc = data.scores[job.id] || {};
  const desc = data.descriptions[job.id] || { original_text: UNAVAILABLE, technical_requirements: {} };
  const isExpanded = expandedJobIds.has(job.id);
  const isFullDesc = fullDescOpenIds.has(job.id);
  const isSaved = Boolean(data.savedJobs[job.id]);
  const dupCount = job.duplicate_sources?.length || 0;

  const detailNode = !isExpanded ? null : el("div", { class: "stack", style: "border-top:1px solid var(--border-hairline); padding-top:8px; margin-top:4px;" }, [
    el("div", { class: "well stack", style: "gap:5px;" }, [
      el("strong", { text: "5-Score Explainability", style: "font-size:12px;" }),
      scoreExplainLine("Overall Relevance", sc.overall_relevance, sc.explanations?.overall_relevance),
      scoreExplainLine("Fresher Compatibility", sc.fresher_compatibility, sc.explanations?.fresher_compatibility),
      scoreExplainLine("Technical Skills", sc.technical_skills_match, sc.explanations?.technical_skills_match),
      scoreExplainLine("Remote Fit", sc.remote_compatibility, sc.explanations?.remote_compatibility),
      scoreExplainLine("Experience Fit", sc.experience_compatibility, sc.explanations?.experience_compatibility),
    ]),
    el("div", { class: "well stack", style: "gap:4px;" }, [
      el("strong", { text: "Classification Evidence & Provenance", style: "font-size:12px;" }),
      el("div", { class: "muted", style: "font-size:11px;", text: `Source: ${job.source_id} (${job.provenance?.source_tier}) • Method: ${job.provenance?.extraction_method} • Retrieved: ${job.discovered_at}` }),
      ...(cls.evidence || []).map((ev) =>
        el("div", { style: "font-size:11px;" }, [
          el("span", { class: "badge badge-navy", text: ev.label }),
          " ",
          el("span", { class: "muted", text: `"${ev.snippet}" (${ev.rule_id}, conf ${ev.confidence})` }),
        ])
      ),
      dupCount > 0
        ? el("div", { class: "muted", style: "font-size:11px;", text: `Linked duplicates (${dupCount}): ${job.duplicate_sources.map((d) => d.source_url).join(", ")}` })
        : null,
    ]),
    desc.ai_summary && desc.ai_summary !== UNAVAILABLE
      ? el("div", { class: "well" }, [
          el("strong", { text: `AI Summary (${desc.ai_summary_model_id}): `, style: "font-size:11px;" }),
          el("span", { style: "font-size:12px;", text: desc.ai_summary }),
        ])
      : null,
    el("div", { class: "row" }, [
      el("button", {
        class: "btn btn-sm",
        text: isFullDesc ? "Hide Full Original Description" : `Show Full Original Description (${desc.original_text.length} chars)`,
        onClick: () => {
          if (isFullDesc) fullDescOpenIds.delete(job.id);
          else fullDescOpenIds.add(job.id);
          renderCurrentView();
        },
      }),
      data.preferences?.aiConfig?.mode && data.preferences.aiConfig.mode !== "NOT_CONFIGURED"
        ? el("button", {
            class: "btn btn-sm",
            text: "Run AI Summary",
            onClick: async () => {
              showNotice("Running configured AI extraction…");
              const res = await sendBg("VRITTHI_REEXTRACT_AI", { jobId: job.id });
              showNotice(`AI extraction status: ${res.status}`, res.enriched ? "success" : "info");
              await refreshState();
            },
          })
        : null,
    ]),
    isFullDesc ? el("div", { class: "job-desc-box", text: desc.original_text }) : null,
  ]);

  return el("div", { class: "card stack", style: "gap:6px;" }, [
    el("div", { class: "between" }, [
      el("div", { class: "row", style: "gap:6px;" }, [
        el("input", {
          type: "checkbox",
          style: "width:auto;",
          checked: compareJobIds.has(job.id),
          title: "Select for side-by-side comparison (max 4)",
          onChange: (e) => {
            if (e.target.checked) {
              if (compareJobIds.size >= 4) {
                e.target.checked = false;
                showNotice("Comparison supports up to 4 listings at once.", "error");
                return;
              }
              compareJobIds.add(job.id);
            } else {
              compareJobIds.delete(job.id);
            }
            renderCurrentView();
          },
        }),
        el("strong", { text: job.title }),
      ]),
      el("span", { class: `badge ${scoreBadgeClass(sc.overall_relevance ?? 0)} mono-num`, text: `${sc.overall_relevance ?? 0}/100` }),
    ]),
    el("div", { class: "muted", style: "font-size:11px;", text: `${job.company.name} • ${job.location.remote_status} • ${job.employment_types.join(", ")}${dupCount > 0 ? ` • +${dupCount} duplicate link(s)` : ""}` }),
    el("div", { class: "row" }, [
      el("span", { class: "badge badge-navy", text: cls.primary }),
      el("span", { class: "badge badge-neutral mono-num", text: `Fresher ${sc.fresher_compatibility ?? 0}` }),
      el("span", { class: "badge badge-neutral mono-num", text: `Skills ${sc.technical_skills_match ?? 0}` }),
      el("span", { class: "badge badge-neutral mono-num", text: `Remote ${sc.remote_compatibility ?? 0}` }),
    ]),
    el("div", { class: "row" }, [
      el("button", {
        class: "btn btn-sm",
        text: isExpanded ? "Collapse" : "Details & Scores",
        onClick: () => {
          if (isExpanded) expandedJobIds.delete(job.id);
          else expandedJobIds.add(job.id);
          renderCurrentView();
        },
      }),
      el("button", {
        class: "btn btn-sm",
        text: isSaved ? "Saved ✓" : "Save",
        onClick: async () => {
          await sendBg(isSaved ? "VRITTHI_UNSAVE_JOB" : "VRITTHI_SAVE_JOB", { jobId: job.id });
          await refreshState();
        },
      }),
      el("button", {
        class: "btn btn-sm",
        text: "Track",
        onClick: async () => {
          await sendBg("VRITTHI_UPSERT_APPLICATION", {
            application: {
              job_id: job.id,
              company: job.company.name,
              position: job.title,
              application_url: job.application.url,
              status: "Draft",
            },
          });
          showNotice(`Added "${job.title}" to Application Tracker.`, "success");
          await refreshState();
        },
      }),
      el("button", {
        class: "btn btn-sm",
        text: "Draft Outreach",
        onClick: async () => {
          const linked = (data.jobRecruiterLinks || []).find((l) => l.jobId === job.id);
          const draft = await sendBg("VRITTHI_GENERATE_OUTREACH", {
            jobId: job.id,
            contactId: linked?.contactId || null,
            templateType: "job_application_email",
          });
          activeDraftId = draft.id;
          switchNavTab("tracker");
        },
      }),
      job.source_url !== UNAVAILABLE && /^https?:\/\//i.test(job.source_url)
        ? el("a", { href: job.source_url, target: "_blank", rel: "noopener noreferrer", class: "btn btn-sm", text: "Source ↗", style: "text-decoration:none;" })
        : null,
    ]),
    detailNode,
  ]);
}

function scoreExplainLine(title, val, desc) {
  return el("div", { style: "font-size:11px;" }, [
    el("div", { class: "between" }, [
      el("strong", { text: title }),
      el("span", { class: "mono-num", text: `${val ?? 0}/100` }),
    ]),
    el("div", { class: "muted", text: desc || "" }),
  ]);
}

function renderContacts(root) {
  let contacts = Object.values(appState.data.contacts || {});
  if (contactFilter === "recruiters") contacts = contacts.filter((c) => !c.is_leadership);
  if (contactFilter === "leadership") contacts = contacts.filter((c) => c.is_leadership);

  clearAndAppend(root, [
    el("div", { class: "card between" }, [
      el("div", { class: "row" }, [
        el("button", { class: `btn btn-sm ${contactFilter === "all" ? "btn-primary" : ""}`, text: "All", onClick: () => { contactFilter = "all"; renderCurrentView(); } }),
        el("button", { class: `btn btn-sm ${contactFilter === "recruiters" ? "btn-primary" : ""}`, text: "Recruiters", onClick: () => { contactFilter = "recruiters"; renderCurrentView(); } }),
        el("button", { class: `btn btn-sm ${contactFilter === "leadership" ? "btn-primary" : ""}`, text: "Founders & Leadership", onClick: () => { contactFilter = "leadership"; renderCurrentView(); } }),
      ]),
      el("button", { class: "btn btn-sm btn-primary", text: "Extract From Active Page", onClick: () => captureActiveTabWithFallback("contacts") }),
    ]),
    ...(contacts.length === 0
      ? [el("div", { class: "card muted", text: "No contacts captured yet. Open an official company About/Team/Careers page and click Extract From Active Page." })]
      : contacts.map((c) => {
          const basisInput = el("input", { type: "text", placeholder: "Documented verification basis (required for VERIFIED)…", value: c.verification_basis !== UNAVAILABLE ? c.verification_basis : "" });
          return el("div", { class: "card stack", style: "gap:5px;" }, [
            el("div", { class: "between" }, [
              el("strong", { text: c.full_name !== UNAVAILABLE ? `${c.full_name} — ${c.designation}` : c.designation }),
              el("span", { class: `badge ${verificationBadgeClass(c.verification_status)}`, text: c.verification_status }),
            ]),
            el("div", { class: "muted", style: "font-size:11px;", text: `Company: ${c.company_name} • Public Email: ${c.public_email} • Recruitment Email: ${c.recruitment_email}` }),
            el("div", { class: "muted", style: "font-size:11px;", text: `Source: ${c.source_url} • Basis: ${c.verification_basis}` }),
            el("div", { class: "row" }, [
              el("div", { style: "flex:1;" }, [basisInput]),
              el("button", {
                class: "btn btn-sm",
                text: "Verify",
                onClick: async () => {
                  try {
                    await sendBg("VRITTHI_UPDATE_CONTACT_VERIFICATION", {
                      contactId: c.id,
                      verification_status: VERIFICATION_STATUS.VERIFIED,
                      basis: basisInput.value,
                    });
                    showNotice("Contact marked VERIFIED with documented basis.", "success");
                    await refreshState();
                  } catch (err) {
                    showNotice(err.message, "error");
                  }
                },
              }),
            ]),
          ]);
        })),
  ]);
}

function renderSocial(root) {
  const items = Object.values(appState.data.socialOpportunities || {});
  clearAndAppend(root, [
    el("div", { class: "card between" }, [
      el("span", { class: "muted", text: "User-initiated social capture only (FR-8). No automated background social crawling." }),
      el("button", { class: "btn btn-sm btn-primary", text: "Capture Active Post", onClick: () => captureActiveTabWithFallback("social") }),
    ]),
    ...(items.length === 0
      ? [el("div", { class: "card muted", text: "No social opportunities captured yet." })]
      : items.map((s) =>
          el("div", { class: "card stack", style: "gap:5px;" }, [
            el("div", { class: "between" }, [
              el("strong", { text: `${s.platform} • ${s.extracted_role}` }),
              el("span", { class: `badge ${verificationBadgeClass(s.verification_status)}`, text: s.verification_status }),
            ]),
            el("div", { class: "muted", style: "font-size:11px;", text: `Author: ${s.display_name} (${s.account_handle}) • Company: ${s.company} • Contact: ${s.contact_info}` }),
            el("div", { class: "well", style: "font-size:12px; white-space:pre-wrap;", text: s.caption }),
          ])
        )),
  ]);
}

function renderTrackerAndOutreach(root) {
  const data = appState.data;
  const apps = Object.values(data.applications || {});
  const drafts = Object.values(data.outreachDrafts || {});
  const jobs = Object.values(data.jobs || {}).filter((j) => !j.canonical_job_id);
  const contacts = Object.values(data.contacts || {});

  const jobSel = el("select", {}, [
    el("option", { value: "", text: "Select job for outreach draft…" }),
    ...jobs.map((j) => el("option", { value: j.id, text: `${j.title} @ ${j.company.name}` })),
  ]);
  const contactSel = el("select", {}, [
    el("option", { value: "", text: "No specific contact (uses placeholder)" }),
    ...contacts.map((c) => el("option", { value: c.id, text: `${c.full_name !== UNAVAILABLE ? c.full_name : c.designation} (${c.company_name})` })),
  ]);
  const tmplSel = el("select", {}, OUTREACH_TEMPLATE_TYPES.map((t) => el("option", { value: t.id, text: t.label })));

  const currentDraft = (activeDraftId && data.outreachDrafts[activeDraftId]) || drafts[0] || null;
  let draftEditor = null;

  if (currentDraft) {
    const subjInput = el("input", { type: "text", value: currentDraft.subject });
    const bodyInput = el("textarea", { rows: "8", value: currentDraft.body });
    bodyInput.value = currentDraft.body;
    const approvalCheck = el("input", { type: "checkbox", style: "width:auto;", checked: currentDraft.approved });
    const mailtoBtn = el("button", { class: "btn btn-primary btn-sm", text: "Approve & Open Mail Client", disabled: !approvalCheck.checked });
    const copyBtn = el("button", { class: "btn btn-sm", text: "Approve & Copy Text", disabled: !approvalCheck.checked });

    approvalCheck.addEventListener("change", () => {
      mailtoBtn.disabled = !approvalCheck.checked;
      copyBtn.disabled = !approvalCheck.checked;
    });

    const handleApprove = async (action) => {
      try {
        const res = await sendBg("VRITTHI_APPROVE_OUTREACH", {
          draftId: currentDraft.id,
          subject: subjInput.value,
          body: bodyInput.value,
          explicitApproval: approvalCheck.checked,
          action,
        });
        if (action === "copy") {
          await navigator.clipboard.writeText(`Subject: ${res.draft.subject}\n\n${res.draft.body}`);
          showNotice("Outreach draft explicitly approved and copied to clipboard.", "success");
        } else {
          window.open(res.mailtoUrl, "_blank");
          showNotice("Outreach draft explicitly approved and opened in default mail client.", "success");
        }
        await refreshState();
      } catch (err) {
        showNotice(err.message, "error");
      }
    };

    mailtoBtn.addEventListener("click", () => handleApprove("mailto"));
    copyBtn.addEventListener("click", () => handleApprove("copy"));

    draftEditor = el("div", { class: "well stack", style: "gap:6px;" }, [
      el("div", { class: "between" }, [
        el("strong", { text: `Draft (${currentDraft.template_type})` }),
        el("span", { class: `badge ${currentDraft.approved ? "badge-green" : "badge-amber"}`, text: currentDraft.approved ? "APPROVED" : "AWAITING HUMAN APPROVAL" }),
      ]),
      el("label", { text: "Subject" }),
      subjInput,
      el("label", { text: "Body (grounded in captured facts — replace [PLACEHOLDER] tokens before approving)" }),
      bodyInput,
      el("label", { class: "row", style: "font-weight:500; cursor:pointer;" }, [
        approvalCheck,
        el("span", { text: "I have reviewed, edited, and explicitly approve this communication." }),
      ]),
      el("div", { class: "row" }, [mailtoBtn, copyBtn]),
    ]);
  }

  clearAndAppend(root, [
    el("div", { class: "card stack" }, [
      el("h2", { text: `Application Tracker (${apps.length})`, style: "font-size:13px;" }),
      ...(apps.length === 0
        ? [el("p", { class: "muted", text: "No tracked applications yet. Click Track on any job card." })]
        : apps.map((app) => {
            const statusSel = el("select", { style: "width:auto;" },
              APPLICATION_STATUSES.map((st) => el("option", { value: st, text: st, selected: st === app.status ? "selected" : null }))
            );
            const followInput = el("input", { type: "date", style: "width:auto;", value: app.follow_up_date !== UNAVAILABLE ? app.follow_up_date : "" });
            const notesInput = el("input", { type: "text", placeholder: "Notes…", value: app.notes || "" });

            return el("div", { class: "well stack", style: "gap:6px;" }, [
              el("div", { class: "between" }, [
                el("strong", { text: `${app.position} @ ${app.company}` }),
                el("span", { class: "muted mono-num", style: "font-size:11px;", text: app.application_date }),
              ]),
              el("div", { class: "row" }, [statusSel, followInput]),
              notesInput,
              el("button", {
                class: "btn btn-sm",
                text: "Save Application Update",
                onClick: async () => {
                  await sendBg("VRITTHI_UPSERT_APPLICATION", {
                    application: {
                      id: app.id,
                      status: statusSel.value,
                      follow_up_date: followInput.value || UNAVAILABLE,
                      notes: notesInput.value,
                    },
                  });
                  showNotice("Application tracker updated.", "success");
                  await refreshState();
                },
              }),
            ]);
          })),
    ]),

    el("div", { class: "card stack" }, [
      el("h2", { text: "Approval-Gated Outreach Assistant (FR-13)", style: "font-size:13px;" }),
      jobSel,
      contactSel,
      tmplSel,
      el("button", {
        class: "btn btn-primary btn-sm",
        text: "Generate Grounded Draft",
        onClick: async () => {
          if (!jobSel.value) {
            showNotice("Select a captured job first.", "error");
            return;
          }
          const draft = await sendBg("VRITTHI_GENERATE_OUTREACH", {
            jobId: jobSel.value,
            contactId: contactSel.value || null,
            templateType: tmplSel.value,
          });
          activeDraftId = draft.id;
          showNotice("Draft generated. Review placeholders and approve manually before sending.", "success");
          await refreshState();
        },
      }),
      draftEditor,
    ]),
  ]);
}

function renderReports(root) {
  const data = appState.data;
  const sheetSel = el("select", {}, REPORT_SHEETS.map((s) => el("option", { value: s, text: s })));

  clearAndAppend(root, [
    el("div", { class: "card stack" }, [
      el("h2", { text: "10-Sheet Excel Workbook (.xlsx)", style: "font-size:13px;" }),
      el("p", { class: "muted", style: "margin:0;", text: "Includes frozen headers, auto-filters, clickable URLs, ISO 8601 dates, color scales on scores, duplicate-free rows, and linked companion files if any description exceeds 32,767 characters." }),
      el("button", {
        class: "btn btn-primary",
        text: "Download 10-Sheet .xlsx Workbook",
        onClick: async () => {
          showNotice("Generating 10-sheet OOXML workbook…");
          const res = await sendBg("VRITTHI_EXPORT_REPORT", { format: "xlsx" });
          const bytes = base64ToUint8(res.base64);
          triggerFileDownload(res.filename, new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
          for (const comp of res.companionFiles || []) {
            triggerFileDownload(comp.filename, new Blob([comp.content], { type: comp.mimeType }));
          }
          showNotice(
            `Downloaded ${res.filename}${res.companionFiles?.length ? ` + ${res.companionFiles.length} companion full-text archive(s)` : ""}.`,
            "success"
          );
        },
      }),
      el("div", { class: "well" }, [
        el("strong", { text: "Included Sheets:", style: "font-size:11px;" }),
        el("div", { class: "muted", style: "font-size:11px; margin-top:4px;", text: REPORT_SHEETS.map((s, i) => `${i + 1}. ${s}`).join(" • ") }),
      ]),
    ]),
    el("div", { class: "card stack" }, [
      el("h2", { text: "CSV Report Export", style: "font-size:13px;" }),
      sheetSel,
      el("button", {
        class: "btn btn-sm",
        text: "Download Selected CSV",
        onClick: async () => {
          const res = await sendBg("VRITTHI_EXPORT_REPORT", { format: "csv", sheetName: sheetSel.value });
          triggerFileDownload(res.filename, new Blob([res.content], { type: "text/csv;charset=utf-8" }));
          showNotice(`Downloaded ${res.filename}.`, "success");
        },
      }),
    ]),
  ]);
}

function renderSettings(root) {
  const data = appState.data;
  const prefs = data.preferences;
  const activeProf = appState.registry.profiles.find((p) => p.id === appState.registry.activeProfileId);

  // Candidate Profile inputs
  const candName = el("input", { type: "text", value: prefs.candidateName || "" });
  const candEmail = el("input", { type: "email", value: prefs.candidateEmail || "" });
  const candDegree = el("input", { type: "text", placeholder: "e.g., B.Tech CSE, 2026", value: prefs.degree || "" });
  const candExp = el("input", { type: "number", min: "0", max: "30", value: prefs.experienceYears ?? 0 });
  const candSkills = el("input", { type: "text", value: (prefs.skills || []).join(", ") });
  const candLocs = el("input", { type: "text", value: (prefs.preferredLocations || []).join(", ") });
  const candRemote = el("select", {}, [
    el("option", { value: "remote_or_hybrid", text: "Remote or Hybrid", selected: prefs.remotePreference === "remote_or_hybrid" ? "selected" : null }),
    el("option", { value: "remote_only", text: "Remote Only", selected: prefs.remotePreference === "remote_only" ? "selected" : null }),
    el("option", { value: "any", text: "Any (Remote / Hybrid / Onsite)", selected: prefs.remotePreference === "any" ? "selected" : null }),
  ]);

  // Weights inputs
  const weightInputs = {};
  const weightsTotalSpan = el("span", { class: "badge badge-green mono-num", text: "Total: 100%" });
  const updateWeightTotal = () => {
    const w = {};
    for (const k of Object.keys(DEFAULT_WEIGHTS)) w[k] = Number(weightInputs[k].value || 0);
    const chk = validateWeights(w);
    weightsTotalSpan.className = `badge ${chk.valid ? "badge-green" : "badge-red"} mono-num`;
    weightsTotalSpan.textContent = `Total: ${chk.total}%`;
  };
  for (const [k, label] of Object.entries(WEIGHT_LABELS)) {
    const inp = el("input", { type: "number", min: "0", max: "100", value: prefs.weights?.[k] ?? DEFAULT_WEIGHTS[k], onInput: updateWeightTotal });
    weightInputs[k] = inp;
  }

  // AI Config inputs
  const aiModeSel = el("select", {}, [
    el("option", { value: AI_MODES.NOT_CONFIGURED, text: "NOT_CONFIGURED (Deterministic Only — Free)", selected: prefs.aiConfig?.mode === AI_MODES.NOT_CONFIGURED ? "selected" : null }),
    el("option", { value: AI_MODES.NVIDIA_NIM_CLOUD, text: "Hosted NVIDIA NIM (integrate.api.nvidia.com)", selected: prefs.aiConfig?.mode === AI_MODES.NVIDIA_NIM_CLOUD ? "selected" : null }),
    el("option", { value: AI_MODES.NVIDIA_NIM_LOCAL, text: "Self-Hosted Local NIM (localhost:8000)", selected: prefs.aiConfig?.mode === AI_MODES.NVIDIA_NIM_LOCAL ? "selected" : null }),
    el("option", { value: AI_MODES.OPENAI_COMPATIBLE, text: "Custom OpenAI-Compatible Endpoint", selected: prefs.aiConfig?.mode === AI_MODES.OPENAI_COMPATIBLE ? "selected" : null }),
  ]);
  const aiUrlInput = el("input", { type: "url", placeholder: "https://integrate.api.nvidia.com/v1", value: prefs.aiConfig?.endpointUrl || "" });
  const aiModelInput = el("input", { type: "text", placeholder: "e.g., meta/llama-3.1-70b-instruct", value: prefs.aiConfig?.modelId || "" });
  const aiKeyInput = el("input", { type: "password", placeholder: "Bearer API Key (kept strictly local)", value: prefs.aiConfig?.apiKey || "" });
  const aiBudgetInput = el("input", { type: "number", min: "1000", value: prefs.aiConfig?.dailyTokenBudget ?? 25000 });

  // Connectors inputs
  const connControls = {};
  for (const [id, connector] of ConnectorRegistry.entries()) {
    const cfg = prefs.connectors?.[id] || {};
    const enabledCb = el("input", { type: "checkbox", style: "width:auto;", checked: Boolean(cfg.enabled) });
    const extraVal = id === "greenhouse" ? (cfg.boardTokens || []).join(", ")
      : id === "lever" ? (cfg.clientSlugs || []).join(", ")
      : id === "ashby" ? (cfg.boardNames || []).join(", ")
      : cfg.query || "";
    const extraInput = el("input", {
      type: "text",
      placeholder: ["greenhouse", "lever", "ashby"].includes(id) ? "Comma-separated company slugs/tokens…" : "Search keyword (optional)",
      value: extraVal,
    });
    connControls[id] = { connector, enabledCb, extraInput };
  }

  // Multi-profile create input
  const newProfName = el("input", { type: "text", placeholder: "New profile name (e.g., Placement Cell)" });

  clearAndAppend(root, [
    el("div", { class: "card stack" }, [
      el("h2", { text: "Candidate Profile & Skills", style: "font-size:13px;" }),
      el("div", { class: "grid-2" }, [
        el("div", {}, [el("label", { text: "Full Name" }), candName]),
        el("div", {}, [el("label", { text: "Email" }), candEmail]),
        el("div", {}, [el("label", { text: "Degree / Batch" }), candDegree]),
        el("div", {}, [el("label", { text: "Experience (Years)" }), candExp]),
      ]),
      el("div", {}, [el("label", { text: "Technical Skills (comma-separated)" }), candSkills]),
      el("div", { class: "grid-2" }, [
        el("div", {}, [el("label", { text: "Preferred Locations" }), candLocs]),
        el("div", {}, [el("label", { text: "Remote Preference" }), candRemote]),
      ]),
    ]),

    el("div", { class: "card stack" }, [
      el("div", { class: "between" }, [
        el("h2", { text: "Appendix A Scoring Weights", style: "font-size:13px;" }),
        weightsTotalSpan,
      ]),
      el("div", { class: "grid-2" }, Object.entries(WEIGHT_LABELS).map(([k, label]) =>
        el("div", {}, [el("label", { text: `${label} (%)` }), weightInputs[k]])
      )),
      el("button", {
        class: "btn btn-sm",
        text: "Reset Appendix A Defaults (25/20/15/10/10/10/10)",
        onClick: () => {
          for (const [k, val] of Object.entries(DEFAULT_WEIGHTS)) weightInputs[k].value = val;
          updateWeightTotal();
        },
      }),
    ]),

    el("div", { class: "card stack" }, [
      el("h2", { text: "Permitted Tier 1 & Tier 2 Discovery Connectors", style: "font-size:13px;" }),
      ...Object.entries(connControls).map(([id, ctrl]) =>
        el("div", { class: "well stack", style: "gap:4px;" }, [
          el("div", { class: "between" }, [
            el("label", { class: "row", style: "margin:0; font-size:12px;" }, [
              ctrl.enabledCb,
              el("span", { text: `${ctrl.connector.name} (${ctrl.connector.tier})` }),
            ]),
          ]),
          el("div", { class: "muted", style: "font-size:11px;", text: ctrl.connector.attributionPolicy }),
          ctrl.extraInput,
        ])
      ),
    ]),

    el("div", { class: "card stack" }, [
      el("h2", { text: "AI Inference Adapter (BYO NVIDIA NIM / OpenAI-Compatible)", style: "font-size:13px;" }),
      el("div", {}, [el("label", { text: "Inference Mode" }), aiModeSel]),
      el("div", { class: "grid-2" }, [
        el("div", {}, [el("label", { text: "Endpoint Base URL" }), aiUrlInput]),
        el("div", {}, [el("label", { text: "Model Identifier" }), aiModelInput]),
        el("div", {}, [el("label", { text: "API Key (Optional for Local NIM)" }), aiKeyInput]),
        el("div", {}, [el("label", { text: "Daily Token Budget" }), aiBudgetInput]),
      ]),
      el("button", {
        class: "btn btn-sm",
        text: "Test Inference Endpoint",
        onClick: async () => {
          try {
            const cfg = {
              mode: aiModeSel.value,
              endpointUrl: aiUrlInput.value.trim(),
              modelId: aiModelInput.value.trim(),
              apiKey: aiKeyInput.value.trim(),
            };
            if (cfg.mode !== "NOT_CONFIGURED") {
              const targetUrl = cfg.mode === AI_MODES.NVIDIA_NIM_CLOUD ? (cfg.endpointUrl || "https://integrate.api.nvidia.com/v1")
                : cfg.mode === AI_MODES.NVIDIA_NIM_LOCAL ? (cfg.endpointUrl || "http://localhost:8000/v1")
                : cfg.endpointUrl;
              if (targetUrl) {
                const parsed = new URL(targetUrl);
                await chrome.permissions.request({ origins: [`${parsed.origin}/*`] }).catch(() => {});
              }
            }
            const res = await sendBg("VRITTHI_VERIFY_AI", { aiConfig: cfg });
            showNotice(res.message, res.ok ? "success" : "error");
          } catch (err) {
            showNotice(err.message, "error");
          }
        },
      }),
    ]),

    el("button", {
      class: "btn btn-primary",
      text: "Save All Preferences & Recalculate Scores",
      onClick: async () => {
        const weights = {};
        for (const k of Object.keys(DEFAULT_WEIGHTS)) weights[k] = Number(weightInputs[k].value || 0);
        const wCheck = validateWeights(weights);
        if (!wCheck.valid) {
          showNotice(wCheck.error, "error");
          return;
        }

        // Request narrow optional host permissions only for newly enabled connectors / AI endpoint
        const neededOrigins = [];
        const connectors = {};
        for (const [id, ctrl] of Object.entries(connControls)) {
          const enabled = ctrl.enabledCb.checked;
          if (enabled) neededOrigins.push(...ctrl.connector.requiredOrigins);
          const rawStr = ctrl.extraInput.value.trim();
          const list = rawStr ? rawStr.split(",").map((s) => s.trim()).filter(Boolean) : [];
          connectors[id] = {
            enabled,
            syncIntervalMinutes: 120,
            ...(id === "greenhouse" ? { boardTokens: list } : id === "lever" ? { clientSlugs: list } : id === "ashby" ? { boardNames: list } : { query: rawStr }),
          };
        }
        if (aiModeSel.value === AI_MODES.NVIDIA_NIM_CLOUD) neededOrigins.push("https://integrate.api.nvidia.com/*");
        else if (aiModeSel.value === AI_MODES.NVIDIA_NIM_LOCAL) neededOrigins.push("http://localhost/*");
        else if (aiModeSel.value === AI_MODES.OPENAI_COMPATIBLE && aiUrlInput.value.trim()) {
          neededOrigins.push(`${new URL(aiUrlInput.value.trim()).origin}/*`);
        }
        if (neededOrigins.length > 0) {
          await chrome.permissions.request({ origins: neededOrigins }).catch(() => {});
        }

        await sendBg("VRITTHI_UPDATE_PREFERENCES", {
          preferences: {
            candidateName: candName.value.trim(),
            candidateEmail: candEmail.value.trim(),
            degree: candDegree.value.trim(),
            experienceYears: Number(candExp.value || 0),
            skills: candSkills.value.split(",").map((s) => s.trim()).filter(Boolean),
            preferredLocations: candLocs.value.split(",").map((s) => s.trim()).filter(Boolean),
            remotePreference: candRemote.value,
            weights,
            connectors,
            aiConfig: {
              mode: aiModeSel.value,
              endpointUrl: aiUrlInput.value.trim(),
              modelId: aiModelInput.value.trim(),
              apiKey: aiKeyInput.value.trim(),
              dailyTokenBudget: Number(aiBudgetInput.value || 25000),
              temperature: 0.1,
              maxTokens: 900,
            },
          },
        });
        showNotice("Preferences saved and all 5 scores recalculated.", "success");
        await refreshState();
      },
    }),

    el("div", { class: "card stack" }, [
      el("h2", { text: "Multi-Profile Isolation & Data Privacy (Section 13.2)", style: "font-size:13px;" }),
      el("div", { class: "row" }, [
        el("div", { style: "flex:1;" }, [newProfName]),
        el("button", {
          class: "btn btn-sm",
          text: "Create Isolated Profile",
          onClick: async () => {
            if (!newProfName.value.trim()) return;
            await sendBg("VRITTHI_MANAGE_PROFILE", { action: "create", name: newProfName.value.trim() });
            showNotice(`Created & switched to isolated profile "${newProfName.value.trim()}".`, "success");
            await refreshState();
          },
        }),
      ]),
      el("div", { class: "row" }, [
        el("button", {
          class: "btn btn-sm",
          text: "Export Profile JSON Backup",
          onClick: async () => {
            const backup = await sendBg("VRITTHI_MANAGE_PROFILE", { action: "export_json", profileId: activeProf.id });
            triggerFileDownload(`vritthi_backup_${activeProf.id}.json`, new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }));
          },
        }),
        el("button", {
          class: "btn btn-sm btn-danger",
          text: `Delete Profile "${activeProf.name}"`,
          onClick: async () => {
            await sendBg("VRITTHI_MANAGE_PROFILE", { action: "purge", profileId: activeProf.id });
            showNotice("Profile data purged cleanly.", "success");
            await refreshState();
          },
        }),
      ]),
      el("p", { class: "muted", style: "margin:0; font-size:11px;", text: "Privacy Notice: Vritthi never reads browser cookies, stored passwords, or third-party session tokens. All data stays locally inside your isolated Chrome profile storage unless you configure an external AI endpoint." }),
    ]),
  ]);
}

function switchNavTab(tabId) {
  activeTab = tabId;
  for (const btn of document.querySelectorAll(".nav-tab")) {
    btn.setAttribute("aria-selected", btn.dataset.tab === tabId ? "true" : "false");
  }
  renderCurrentView();
}

function bindEvents() {
  for (const btn of document.querySelectorAll(".nav-tab")) {
    btn.addEventListener("click", () => switchNavTab(btn.dataset.tab));
  }

  document.getElementById("headerCaptureBtn").addEventListener("click", () => captureActiveTabWithFallback("job"));

  document.getElementById("activeProfileSelect").addEventListener("change", async (e) => {
    await sendBg("VRITTHI_MANAGE_PROFILE", { action: "switch", profileId: e.target.value });
    showNotice("Switched isolated profile workspace.", "success");
    await refreshState();
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "VRITTHI_STATE_UPDATED") {
      refreshState().catch(() => {});
    }
  });
}

bindEvents();
refreshState();
