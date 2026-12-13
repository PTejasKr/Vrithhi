/**
 * On-demand visible-page capture script injected strictly via user action (`activeTab` + `scripting`).
 * Never inspects cookies, passwords, hidden inputs, or browser session tokens.
 */
(() => {
  const url = window.location.href;
  const host = window.location.hostname.toLowerCase();
  const title = document.title || "";

  // Collect schema.org JobPosting JSON-LD if present
  let jsonLdJob = null;
  const ldNodes = document.querySelectorAll('script[type="application/ld+json"]');
  for (const node of ldNodes) {
    try {
      const parsed = JSON.parse(node.textContent || "");
      const queue = Array.isArray(parsed) ? parsed : [parsed];
      while (queue.length > 0) {
        const item = queue.shift();
        if (!item || typeof item !== "object") continue;
        if (Array.isArray(item["@graph"])) queue.push(...item["@graph"]);
        const types = Array.isArray(item["@type"]) ? item["@type"] : [item["@type"]];
        if (types.includes("JobPosting")) {
          jsonLdJob = item;
          break;
        }
      }
      if (jsonLdJob) break;
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  // Pick main job/article container text when available, falling back to full visible body text (never truncated)
  const preferredSelectors = [
    "[data-qa='job-description']",
    ".jobs-description__content",
    "#jobDescriptionText",
    ".job-description",
    "article",
    "main",
  ];
  let primaryText = "";
  for (const sel of preferredSelectors) {
    const el = document.querySelector(sel);
    if (el && el.innerText && el.innerText.trim().length > 200) {
      primaryText = el.innerText.trim();
      break;
    }
  }
  const fullBodyText = (document.body?.innerText || "").trim();
  const visibleText = primaryText.length >= 200 && fullBodyText.length < primaryText.length * 4
    ? `${primaryText}\n\n${fullBodyText}`
    : fullBodyText || primaryText;

  // Detect page type
  const socialHosts = ["x.com", "twitter.com", "linkedin.com", "instagram.com", "news.ycombinator.com", "reddit.com"];
  const isSocialPostUrl =
    /\/status\/|\/posts\/|\/feed\/update\/|\/p\/|news\.ycombinator\.com\/item/i.test(url) ||
    (socialHosts.some((sh) => host.includes(sh)) && !/\/jobs\/|\/view\//i.test(url));

  const isCompanyTeamPage = /\/(about|team|leadership|people|contact|careers)\b/i.test(window.location.pathname) && !jsonLdJob;

  const detectedPageType = isSocialPostUrl ? "social" : isCompanyTeamPage ? "company" : "job";

  // Extract visible title & company hints cleanly
  const h1Text = document.querySelector("h1")?.innerText?.trim() || "";
  const ogSite = document.querySelector('meta[property="og:site_name"]')?.getAttribute("content")?.trim() || "";
  const companyMeta =
    document.querySelector(".job-details-jobs-unified-top-card__company-name")?.innerText?.trim() ||
    document.querySelector('[data-testid="inlineHeader-companyName"]')?.innerText?.trim() ||
    document.querySelector(".company-name")?.innerText?.trim() ||
    "";

  // Collect mailto & visible apply/contact links without reading auth inputs
  const mailtoLinks = [];
  for (const a of document.querySelectorAll('a[href^="mailto:"]')) {
    if (a.href) mailtoLinks.push(a.href);
  }

  // Extract visible social author info if applicable
  const authorHandleMatch = url.match(/x\.com\/([^/]+)|twitter\.com\/([^/]+)|instagram\.com\/([^/]+)/i);
  const authorHandle = authorHandleMatch ? (authorHandleMatch[1] || authorHandleMatch[2] || authorHandleMatch[3]) : "";
  const articleEl = document.querySelector("article");
  const socialCaption = articleEl?.innerText?.trim() || visibleText.slice(0, 3000);

  let platform = "Web Page";
  if (host.includes("linkedin.com")) platform = "LinkedIn";
  else if (host.includes("x.com") || host.includes("twitter.com")) platform = "X / Twitter";
  else if (host.includes("instagram.com")) platform = "Instagram";
  else if (host.includes("ycombinator.com")) platform = "Hacker News";
  else if (host.includes("github.com")) platform = "GitHub";

  const restrictedDomains = [
    "linkedin.com", "indeed.com", "glassdoor.", "naukri.com", "foundit.", "internshala.com", "instagram.com",
  ];
  const isRestrictedHost = restrictedDomains.some((d) => host.includes(d));

  return {
    url,
    hostname: host,
    isRestrictedHost,
    detectedPageType,
    pageTitle: title,
    headingTitle: h1Text || title,
    companyHint: jsonLdJob?.hiringOrganization?.name || companyMeta || ogSite || "",
    jsonLd: jsonLdJob,
    visibleText,
    mailtoLinks,
    social: {
      platform,
      accountHandle: authorHandle,
      displayName: ogSite || authorHandle || "",
      caption: socialCaption,
    },
    capturedAt: new Date().toISOString(),
  };
})();
