import { PRIORITY_CONTACT_ROLES, TECH_TAXONOMY, UNAVAILABLE, VERIFICATION_STATUS } from "./constants.js";
import {
  createCanonicalJob,
  createContactRecord,
  createJobDescription,
  createSocialOpportunity,
  makeProvenance,
  valOrUnavailable,
} from "./schema.js";

/**
 * Strips HTML markup cleanly into readable structured text without truncation.
 * @param {string} html
 * @returns {string}
 */
export function stripHtmlPreserveStructure(html) {
  if (!html || typeof html !== "string") return "";
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h1|h2|h3|h4|h5|h6|tr|section|article)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchTaxonomyList(text, items) {
  const matched = [];
  for (const item of items) {
    const escaped = escapeRegExp(item);
    // Use non-alphanumeric boundary checks so C++, C#, .NET, Node.js match accurately
    const pattern = new RegExp(`(^|[^a-zA-Z0-9_])${escaped}([^a-zA-Z0-9_]|$)`, "i");
    if (pattern.test(text)) {
      matched.push(item);
    }
  }
  return matched;
}

/**
 * Extracts technical requirements across all 7 categories deterministically.
 */
export function extractTechnicalRequirements(text) {
  const safeText = text || "";
  return {
    languages: matchTaxonomyList(safeText, TECH_TAXONOMY.languages),
    frameworks: matchTaxonomyList(safeText, TECH_TAXONOMY.frameworks),
    libraries: matchTaxonomyList(safeText, TECH_TAXONOMY.libraries),
    cloud: matchTaxonomyList(safeText, TECH_TAXONOMY.cloud),
    databases: matchTaxonomyList(safeText, TECH_TAXONOMY.databases),
    tools: matchTaxonomyList(safeText, TECH_TAXONOMY.tools),
    soft_skills: matchTaxonomyList(safeText, TECH_TAXONOMY.soft_skills),
  };
}

/**
 * Parses explicit minimum and maximum years of experience from text.
 */
export function extractExperienceBounds(text, title = "") {
  const combined = `${title}\n${text}`;
  const lower = combined.toLowerCase();

  let min_years = null;
  let max_years = null;

  const rangeMatch = combined.match(/\b(\d{1,2})\s*(?:-|to|–|—)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/i);
  if (rangeMatch) {
    min_years = Number(rangeMatch[1]);
    max_years = Number(rangeMatch[2]);
  } else {
    const plusMatch = combined.match(/\b(\d{1,2})\s*\+\s*(?:years?|yrs?)\b/i)
      || combined.match(/(?:minimum|at\s+least|min\.?)\s*(\d{1,2})\s*(?:years?|yrs?)/i)
      || combined.match(/\b(\d{1,2})\s*(?:years?|yrs?)\s+(?:of\s+)?experience/i);
    if (plusMatch) {
      min_years = Number(plusMatch[1]);
    }
  }

  const fresher_accepted = /\b(fresher|freshers|fresh\s+graduate|new\s+grad|entry[- ]level|no\s+(?:prior\s+)?experience\s+required|0\s*(?:-|to|–)\s*[12]\s*(?:years?|yrs?))\b/i.test(combined);
  const internship = /\b(intern|internship|summer\s+intern|winter\s+intern|co-?op)\b/i.test(lower);
  const graduate = /\b(graduate\s+trainee|grad\s+program|graduate\s+engineer|campus\s+hire|university\s+grad|new\s+grad)\b/i.test(lower);
  const apprenticeship = /\b(apprentice|apprenticeship)\b/i.test(lower);
  const experience_preferred = /\b(experience\s+preferred|preferred[,:\s]+(?:not\s+mandatory|not\s+required)|nice\s+to\s+have.*\bexperience\b|prior\s+experience\s+is\s+a\s+plus)\b/i.test(lower);

  return {
    min_years,
    max_years,
    fresher_accepted,
    internship,
    graduate,
    apprenticeship,
    experience_preferred,
  };
}

/**
 * Extracts compensation details deterministically without guessing currency or numbers.
 */
export function extractCompensation(text) {
  if (!text) {
    return { min: null, max: null, currency: UNAVAILABLE, period: UNAVAILABLE, paid_status: UNAVAILABLE, benefits: [] };
  }

  let paid_status = UNAVAILABLE;
  if (/\bunpaid\b/i.test(text)) {
    paid_status = "unpaid";
  }

  let currency = UNAVAILABLE;
  let min = null;
  let max = null;
  let period = UNAVAILABLE;

  const salRange = text.match(/(\$|USD|EUR|€|GBP|£|INR|₹|CAD|AUD)\s*([\d,]+(?:\.\d+)?)\s*(k|K|LPA|lpa)?\s*(?:-|to|–|—)\s*(?:\$|USD|EUR|€|GBP|£|INR|₹|CAD|AUD)?\s*([\d,]+(?:\.\d+)?)\s*(k|K|LPA|lpa)?\s*(?:per\s+|\/\s*)?(year|annum|yr|month|mo|hour|hr|week)?/i);
  if (salRange) {
    currency = mapCurrency(salRange[1]);
    min = parseScaledNumber(salRange[2], salRange[3] || salRange[5]);
    max = parseScaledNumber(salRange[4], salRange[5] || salRange[3]);
    period = mapPeriod(salRange[6], salRange[3] || salRange[5]);
    if (min > 0) paid_status = "paid";
  } else {
    const singleSal = text.match(/(\$|USD|EUR|€|GBP|£|INR|₹|CAD|AUD)\s*([\d,]+(?:\.\d+)?)\s*(k|K|LPA|lpa)?\s*(?:per\s+|\/\s*)?(year|annum|yr|month|mo|hour|hr|stipend)/i);
    if (singleSal) {
      currency = mapCurrency(singleSal[1]);
      min = parseScaledNumber(singleSal[2], singleSal[3]);
      max = min;
      period = mapPeriod(singleSal[4], singleSal[3]);
      if (min > 0) paid_status = "paid";
    }
  }

  const benefits = [];
  if (/\bhealth\s+insurance|medical\b/i.test(text)) benefits.push("Health insurance");
  if (/\bremote\s+stipend|home\s+office\b/i.test(text)) benefits.push("Remote/home office stipend");
  if (/\bequity|stock\s+options|esop\b/i.test(text)) benefits.push("Equity / ESOP");
  if (/\bpaid\s+time\s+off|pto|flexible\s+pto\b/i.test(text)) benefits.push("Paid time off");

  return { min, max, currency, period, paid_status, benefits };
}

function mapCurrency(token) {
  const t = (token || "").toUpperCase();
  if (t === "$" || t === "USD") return "USD";
  if (t === "€" || t === "EUR") return "EUR";
  if (t === "£" || t === "GBP") return "GBP";
  if (t === "₹" || t === "INR") return "INR";
  return t || UNAVAILABLE;
}

function parseScaledNumber(numStr, unit) {
  const val = Number(String(numStr).replace(/,/g, ""));
  if (!Number.isFinite(val)) return null;
  if (/^k$/i.test(unit || "")) return val * 1000;
  if (/^lpa$/i.test(unit || "")) return val * 100000;
  return val;
}

function mapPeriod(periodToken, unit) {
  if (/^lpa$/i.test(unit || "")) return "yearly";
  const p = (periodToken || "").toLowerCase();
  if (p === "year" || p === "annum" || p === "yr") return "yearly";
  if (p === "month" || p === "mo" || p === "stipend") return "monthly";
  if (p === "hour" || p === "hr") return "hourly";
  if (p === "week") return "weekly";
  return UNAVAILABLE;
}

/**
 * Extracts location and remote eligibility deterministically.
 */
export function extractLocationInfo(text, rawLocation = "", title = "") {
  const combined = `${title}\n${rawLocation}\n${text.slice(0, 4000)}`;
  let remote_status = UNAVAILABLE;
  if (/\b(fully\s+remote|100%\s*remote|remote[- ]first|work\s+from\s+anywhere|\bremote\b)\b/i.test(combined)) {
    remote_status = "remote";
  }
  if (/\bhybrid\b/i.test(combined)) {
    remote_status = "hybrid";
  } else if (remote_status === UNAVAILABLE && /\b(on[- ]site|onsite|in[- ]office|in[- ]person)\b/i.test(combined)) {
    remote_status = "onsite";
  }

  const eligible_countries = [];
  const countryHints = [
    "Worldwide", "Global", "Anywhere", "India", "United States", "USA", "US",
    "United Kingdom", "UK", "Canada", "Germany", "Europe", "EU", "Singapore", "Australia",
  ];
  for (const c of countryHints) {
    if (new RegExp(`\\b${escapeRegExp(c)}\\b`, c.length <= 3 ? "" : "i").test(`${rawLocation}\n${text.slice(0, 2500)}`)) {
      eligible_countries.push(c);
    }
  }

  const tzMatch = combined.match(/\b(UTC\s*[+-]\d{1,2}(?::\d{2})?|GMT\s*[+-]\d{1,2}|EST|PST|IST|CET|BST)\b/);
  const timezone_requirements = tzMatch ? tzMatch[1] : UNAVAILABLE;
  const relocation = /\brelocation\s+(?:assistance|provided|package|supported)\b/i.test(combined)
    ? "supported"
    : /\bno\s+relocation\b/i.test(combined)
      ? "not supported"
      : UNAVAILABLE;

  let country = UNAVAILABLE;
  let city = UNAVAILABLE;
  if (rawLocation && rawLocation !== UNAVAILABLE) {
    const parts = rawLocation.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      city = parts[0];
      country = parts[parts.length - 1];
    } else if (parts.length === 1 && !/remote/i.test(parts[0])) {
      country = parts[0];
    }
  } else if (eligible_countries.length > 0 && eligible_countries[0] !== "Worldwide") {
    country = eligible_countries[0];
  }

  return {
    country,
    city,
    remote_status,
    eligible_countries,
    timezone_requirements,
    relocation,
  };
}

/**
 * Extracts bullet sections (responsibilities, required/preferred qualifications, degree, deadlines).
 */
export function extractStructuredLists(text) {
  const lines = (text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const responsibilities = [];
  const qualifications_required = [];
  const qualifications_preferred = [];

  let section = "none";
  for (const line of lines) {
    if (/^(responsibilities|what you['’]?ll do|role|key duties)/i.test(line)) {
      section = "resp";
      continue;
    }
    if (/^(requirements|required qualifications|qualifications|what you bring|must have|eligibility)/i.test(line)) {
      section = "req";
      continue;
    }
    if (/^(preferred|nice to have|bonus|good to have)/i.test(line)) {
      section = "pref";
      continue;
    }
    if (/^(benefits|perks|about us|compensation|how to apply)/i.test(line)) {
      section = "none";
      continue;
    }
    const clean = line.replace(/^[-•*]\s*/, "");
    if (clean.length < 12) continue;
    if (section === "resp" && responsibilities.length < 12) responsibilities.push(clean);
    else if (section === "req" && qualifications_required.length < 12) qualifications_required.push(clean);
    else if (section === "pref" && qualifications_preferred.length < 10) qualifications_preferred.push(clean);
  }

  const degreeMatch = text.match(/\b(B\.?Tech|B\.?E\.?|B\.?Sc|M\.?Tech|M\.?Sc|MCA|BCA|Bachelor['’]?s|Master['’]?s|PhD|Computer Science|Engineering\s+degree)\b[^.\n]{0,80}/i);
  const gradMatch = text.match(/\b(202[4-9]|2030)\s*(?:grad|graduates?|batch|passout|passing\s+out)|(?:batch|class)\s+of\s+(202[4-9]|2030)\b/i);
  const deadlineMatch = text.match(/\b(?:apply\s+by|deadline|closing\s+date|last\s+date)[:\s]+([A-Za-z0-9,\s/-]{4,35})/i);
  const portfolioReq = /\b(github|portfolio|personal\s+projects|open[- ]source)\b/i.test(text)
    ? "Portfolio / GitHub mentioned in description"
    : UNAVAILABLE;

  const required_documents = [];
  if (/\bresume|cv\b/i.test(text)) required_documents.push("Resume / CV");
  if (/\bcover\s+letter\b/i.test(text)) required_documents.push("Cover letter");
  if (/\btranscript\b/i.test(text)) required_documents.push("Academic transcript");
  if (/\bportfolio\b/i.test(text)) required_documents.push("Portfolio");

  const assessment_info = /\b(take[- ]home|coding\s+challenge|hackerrank|codility|online\s+assessment|technical\s+interview)\b/i.test(text)
    ? (text.match(/[^.\n]*\b(?:take[- ]home|coding\s+challenge|hackerrank|codility|online\s+assessment|technical\s+interview)\b[^.\n]*/i)?.[0] || UNAVAILABLE).trim()
    : UNAVAILABLE;

  return {
    responsibilities,
    qualifications_required,
    qualifications_preferred,
    degree_requirements: degreeMatch ? degreeMatch[0].trim() : UNAVAILABLE,
    graduation_year_requirements: gradMatch ? gradMatch[0].trim() : UNAVAILABLE,
    deadline: deadlineMatch ? deadlineMatch[1].trim() : UNAVAILABLE,
    portfolio_requirements: portfolioReq,
    required_documents,
    assessment_info,
  };
}

/**
 * Extracts explicit publicly visible emails from a job posting or company page.
 * Strictly avoids fabricating or upgrading unconfirmed addresses to VERIFIED.
 */
export function extractPublicContactsFromText({
  text = "",
  links = [],
  sourceUrl = "",
  companyName = UNAVAILABLE,
  isOfficialCompanySite = false,
  retrievedAt = new Date().toISOString(),
}) {
  const emailRegex = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g;
  const foundEmails = new Set();
  for (const m of text.matchAll(emailRegex)) {
    const email = m[0].toLowerCase();
    if (!email.endsWith(".png") && !email.endsWith(".jpg") && !email.includes("example.com")) {
      foundEmails.add(email);
    }
  }
  for (const href of links) {
    if (typeof href === "string" && href.toLowerCase().startsWith("mailto:")) {
      const clean = href.slice(7).split("?")[0].trim().toLowerCase();
      if (clean.includes("@")) foundEmails.add(clean);
    }
  }

  let sourceHost = "";
  try {
    sourceHost = new URL(sourceUrl).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    sourceHost = "";
  }

  const contacts = [];
  for (const email of foundEmails) {
    const domain = email.split("@")[1] || "";
    const isRecruitmentMailbox = /^(jobs|careers|hiring|talent|recruit|recruiting|hr|people|internships|apply)@/.test(email);
    // Only mark VERIFIED if explicitly published by the company on its own canonical domain
    const domainMatchesOfficialSite = Boolean(isOfficialCompanySite && sourceHost && (domain === sourceHost || sourceHost.endsWith(`.${domain}`)));

    const verification_status = domainMatchesOfficialSite
      ? VERIFICATION_STATUS.VERIFIED
      : VERIFICATION_STATUS.UNVERIFIED;

    const verification_basis = domainMatchesOfficialSite
      ? `Explicitly published on official company domain (${sourceHost})`
      : "";

    contacts.push(
      createContactRecord({
        full_name: isRecruitmentMailbox ? "Recruitment Team" : UNAVAILABLE,
        designation: isRecruitmentMailbox ? "recruitment team" : "Publicly Listed Contact",
        role_priority_rank: isRecruitmentMailbox ? PRIORITY_CONTACT_ROLES.indexOf("recruitment team") : 50,
        is_leadership: false,
        company_name: companyName,
        official_contact_page: isOfficialCompanySite ? sourceUrl : UNAVAILABLE,
        public_email: isRecruitmentMailbox ? UNAVAILABLE : email,
        recruitment_email: isRecruitmentMailbox ? email : UNAVAILABLE,
        source_url: sourceUrl,
        discovered_at: retrievedAt,
        verification_status,
        verification_basis,
        confidence: domainMatchesOfficialSite ? 0.92 : 0.65,
        provenance: makeProvenance({
          source_id: "public_page_contact_extract",
          source_tier: isOfficialCompanySite ? "Tier 3" : "Tier 4",
          source_url: sourceUrl,
          retrieved_at: retrievedAt,
          extraction_method: "deterministic",
          confidence: domainMatchesOfficialSite ? 0.92 : 0.65,
        }),
      })
    );
  }

  // Extract named leadership/recruiter mentions near priority titles from team/about text
  const rolePatterns = PRIORITY_CONTACT_ROLES.map((r) => escapeRegExp(r)).join("|");
  const namedRegex = new RegExp(`([A-Za-z][A-Za-z'.-]+(?:\\s+[A-Za-z][A-Za-z'.-]+){1,3})\\s*[-–,|:]\\s*(${rolePatterns})\\b`, "gi");
  const leadingStopWords = /^(contact|email|reach|message|meet|about|with|to|from|our|the)\b\s*/i;
  for (const m of text.matchAll(namedRegex)) {
    let fullName = m[1].trim();
    while (leadingStopWords.test(fullName)) {
      fullName = fullName.replace(leadingStopWords, "").trim();
    }
    const nameTokens = fullName.split(/\s+/).filter(Boolean);
    if (nameTokens.length < 2 || nameTokens.length > 3 || !nameTokens.every((t) => /^[A-Z]/.test(t))) {
      continue;
    }
    const roleRaw = m[2].trim();
    const rank = PRIORITY_CONTACT_ROLES.findIndex((r) => r.toLowerCase() === roleRaw.toLowerCase());
    const isLeadership = rank >= 0 && rank <= 5;
    contacts.push(
      createContactRecord({
        full_name: fullName,
        designation: roleRaw,
        role_priority_rank: rank >= 0 ? rank : 50,
        is_leadership: isLeadership,
        company_name: companyName,
        official_contact_page: isOfficialCompanySite ? sourceUrl : UNAVAILABLE,
        source_url: sourceUrl,
        discovered_at: retrievedAt,
        verification_status: VERIFICATION_STATUS.UNVERIFIED,
        confidence: 0.72,
        provenance: makeProvenance({
          source_id: "public_page_leadership_extract",
          source_tier: isOfficialCompanySite ? "Tier 3" : "Tier 4",
          source_url: sourceUrl,
          retrieved_at: retrievedAt,
          extraction_method: "deterministic",
          confidence: 0.72,
        }),
      })
    );
    if (contacts.length >= 25) break;
  }

  return contacts.sort((a, b) => a.role_priority_rank - b.role_priority_rank);
}

/**
 * Main deterministic job extractor converting raw DOM / HTML / JSON-LD / text into
 * canonical Job + JobDescription + extracted Contact records.
 */
export function extractJobIntelligence({
  url = "",
  title = "",
  html = "",
  text = "",
  jsonLd = null,
  companyName = "",
  rawLocation = "",
  links = [],
  sourceId = "user_capture_web",
  sourceTier = "Tier 4",
  extractionMethod = "user_capture",
  retrievedAt = new Date().toISOString(),
  publishedAt = UNAVAILABLE,
  externalId = null,
  applicationUrl = "",
} = {}) {
  const plainFromHtml = html ? stripHtmlPreserveStructure(html) : "";
  const originalText = (typeof text === "string" && text.trim().length > 0 && text.length >= plainFromHtml.length ? text : plainFromHtml)
    || valOrUnavailable(jsonLd?.description ? stripHtmlPreserveStructure(jsonLd.description) : "");

  const resolvedTitle = valOrUnavailable(jsonLd?.title || title);
  const resolvedCompany = valOrUnavailable(
    jsonLd?.hiringOrganization?.name || companyName
  );
  const resolvedLocationStr = rawLocation
    || formatJsonLdLocation(jsonLd?.jobLocation)
    || "";

  const exp = extractExperienceBounds(originalText, resolvedTitle);
  const comp = extractCompensation(originalText);
  const loc = extractLocationInfo(originalText, resolvedLocationStr, resolvedTitle);
  const lists = extractStructuredLists(originalText);
  const tech = extractTechnicalRequirements(originalText);

  const employment_types = [];
  if (exp.internship || /intern/i.test(resolvedTitle)) employment_types.push("Internship");
  if (exp.apprenticeship) employment_types.push("Apprenticeship");
  if (/\bfull[- ]?time\b/i.test(originalText) || jsonLd?.employmentType === "FULL_TIME") employment_types.push("Full-time");
  if (/\bpart[- ]?time\b/i.test(originalText) || jsonLd?.employmentType === "PART_TIME") employment_types.push("Part-time");
  if (/\bcontract|freelance\b/i.test(originalText) || jsonLd?.employmentType === "CONTRACTOR") employment_types.push("Contract");
  if (employment_types.length === 0) employment_types.push(UNAVAILABLE);

  let seniority = UNAVAILABLE;
  if (exp.internship) seniority = "Internship";
  else if (exp.fresher_accepted || exp.graduate || (exp.min_years !== null && exp.min_years <= 1)) seniority = "Entry-level";
  else if (exp.min_years !== null && exp.min_years <= 3) seniority = "Early-career";
  else if (/\b(senior|staff|principal|lead|director)\b/i.test(resolvedTitle)) seniority = "Senior+";

  const sentences = originalText
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .filter((s) => s.length > 25);
  const deterministicSummary = sentences.slice(0, 3).join(" ").slice(0, 480) || UNAVAILABLE;

  const provenance = makeProvenance({
    source_id: sourceId,
    source_tier: sourceTier,
    source_url: url,
    retrieved_at: retrievedAt,
    extracted_at: new Date().toISOString(),
    extraction_method: extractionMethod,
    confidence: 0.85,
  });

  const job = createCanonicalJob({
    external_id: externalId,
    title: resolvedTitle,
    title_normalized: resolvedTitle.toLowerCase().replace(/[^a-z0-9\s]+/g, " ").replace(/\s+/g, " ").trim(),
    company: {
      name: resolvedCompany,
      industry: valOrUnavailable(jsonLd?.industry),
      department: valOrUnavailable(jsonLd?.occupationalCategory),
      website: valOrUnavailable(jsonLd?.hiringOrganization?.sameAs),
    },
    job_category: inferJobCategory(resolvedTitle, originalText),
    employment_types,
    seniority,
    location: loc,
    experience: exp,
    compensation: comp,
    application: {
      url: applicationUrl || url,
      deadline: valOrUnavailable(jsonLd?.validThrough || lists.deadline),
      procedure: UNAVAILABLE,
      recruiter_instructions: UNAVAILABLE,
      required_documents: lists.required_documents,
      assessment_info: lists.assessment_info,
    },
    published_at: valOrUnavailable(jsonLd?.datePosted || publishedAt),
    discovered_at: retrievedAt,
    last_seen_at: retrievedAt,
    source_id: sourceId,
    source_url: url,
    provenance,
  });

  const description = createJobDescription({
    job_id: job.id,
    original_text: originalText,
    deterministic_summary: deterministicSummary,
    responsibilities: lists.responsibilities,
    qualifications_required: lists.qualifications_required,
    qualifications_preferred: lists.qualifications_preferred,
    degree_requirements: lists.degree_requirements,
    graduation_year_requirements: lists.graduation_year_requirements,
    portfolio_requirements: lists.portfolio_requirements,
    technical_requirements: tech,
  });

  const contacts = extractPublicContactsFromText({
    text: originalText,
    links,
    sourceUrl: url,
    companyName: resolvedCompany,
    isOfficialCompanySite: sourceTier === "Tier 3" || /\/careers|\/jobs/i.test(url),
    retrievedAt,
  });

  return { job, description, contacts };
}

function formatJsonLdLocation(jobLocation) {
  if (!jobLocation) return "";
  const loc = Array.isArray(jobLocation) ? jobLocation[0] : jobLocation;
  const addr = loc?.address;
  if (!addr) return "";
  return [addr.addressLocality, addr.addressRegion, addr.addressCountry].filter(Boolean).join(", ");
}

function inferJobCategory(title, text) {
  const s = `${title} ${text.slice(0, 600)}`.toLowerCase();
  if (/\b(data|machine learning|ml|ai|analytics|scientist)\b/.test(s)) return "Data & AI";
  if (/\b(design|ui|ux|product designer|figma)\b/.test(s)) return "Design";
  if (/\b(product manager|product management)\b/.test(s)) return "Product";
  if (/\b(devops|sre|cloud|infrastructure|security)\b/.test(s)) return "DevOps & Security";
  if (/\b(qa|quality assurance|test|sdet)\b/.test(s)) return "QA & Testing";
  if (/\b(software|developer|engineer|frontend|backend|fullstack|full-stack|mobile)\b/.test(s)) return "Software Engineering";
  return UNAVAILABLE;
}

/**
 * Extracts a Social Opportunity record from user-captured social post content (FR-8).
 */
export function extractSocialCapture({
  url = "",
  platform = "Web Social",
  accountHandle = "",
  displayName = "",
  caption = "",
  publishedAt = UNAVAILABLE,
} = {}) {
  const emails = caption.match(/\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g) || [];
  const links = caption.match(/https?:\/\/[^\s)]+/g) || [];
  const roleMatch = caption.match(/\b(?:hiring|looking\s+for|opening\s+for|role[:\s]+)\s*(?:an?\s+)?([A-Za-z0-9/+\s-]{3,50})/i);
  const companyMatch = caption.match(/\b(?:at|@)\s+([A-Z][A-Za-z0-9.&-]{1,35})/);

  return createSocialOpportunity({
    platform,
    account_handle: accountHandle,
    display_name: displayName,
    company: companyMatch ? companyMatch[1].trim() : UNAVAILABLE,
    post_url: url,
    caption,
    extracted_role: roleMatch ? roleMatch[1].trim() : UNAVAILABLE,
    contact_info: [...emails, ...links].join(", ") || UNAVAILABLE,
    published_at: publishedAt,
    verification_status: emails.length || links.length ? VERIFICATION_STATUS.UNVERIFIED : VERIFICATION_STATUS.NOT_AVAILABLE,
  });
}
