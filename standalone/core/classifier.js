import { CLASSIFICATIONS } from "./constants.js";

/**
 * Explains and assigns one primary classification and secondary tags
 * across all 9 Vritthi FR-4 classes using deterministic rules + evidence snippets.
 */
export function classifyJob({ title = "", originalText = "", experience = {}, employmentTypes = [] } = {}) {
  const combined = `${title}\n${originalText}`;
  const evidence = [];
  const matched = new Set();

  const addMatch = (label, snippet, ruleId, confidence = 0.88) => {
    matched.add(label);
    evidence.push({
      label,
      snippet: String(snippet || "").trim().slice(0, 220),
      rule_id: ruleId,
      method: "deterministic",
      confidence,
    });
  };

  // 1. Internship
  const internMatch = combined.match(/.{0,40}\b(internship|summer\s+intern|winter\s+intern|software\s+intern|engineering\s+intern|\bintern\b).{0,60}/i);
  if (internMatch || experience.internship || employmentTypes.includes("Internship")) {
    addMatch("Internship", internMatch?.[0] || title, "rule_internship", 0.95);
  }

  // 2. Apprenticeship
  const apprenMatch = combined.match(/.{0,40}\b(apprentice|apprenticeship).{0,60}/i);
  if (apprenMatch || experience.apprenticeship) {
    addMatch("Apprenticeship", apprenMatch?.[0] || title, "rule_apprenticeship", 0.94);
  }

  // 3. Graduate trainee
  const gradMatch = combined.match(/.{0,40}\b(graduate\s+trainee|graduate\s+program|graduate\s+engineer|new\s+grad|university\s+grad|campus\s+hire).{0,60}/i);
  if (gradMatch || experience.graduate) {
    addMatch("Graduate trainee", gradMatch?.[0] || title, "rule_graduate_trainee", 0.92);
  }

  // 4. Explicitly accepts freshers
  const fresherMatch = combined.match(/.{0,40}\b(freshers?(?:\s+(?:welcome|accepted|eligible|can\s+apply|encouraged))?|no\s+(?:prior\s+)?experience\s+required).{0,60}/i);
  if (fresherMatch || /\bfreshers?\b/i.test(combined)) {
    addMatch("Explicitly accepts freshers", fresherMatch?.[0] || "Explicit fresher reference", "rule_explicit_fresher", 0.93);
  }

  // 5. Experience preferred, not mandatory
  const expPrefMatch = combined.match(/.{0,40}\b(experience\s+preferred|preferred[,:\s]+(?:not\s+mandatory|not\s+required)|prior\s+experience\s+is\s+a\s+plus|nice\s+to\s+have[^.\n]{0,30}experience).{0,60}/i);
  if (expPrefMatch || experience.experience_preferred) {
    addMatch("Experience preferred, not mandatory", expPrefMatch?.[0] || "Experience noted as preferred", "rule_experience_preferred", 0.87);
  }

  // 6 & 7. 0–1 years experience / 0–2 years experience
  const minY = experience.min_years;
  const maxY = experience.max_years;
  const yearsSnippet = (combined.match(/.{0,35}\b\d{1,2}\s*(?:-|to|–|—|\+)?\s*\d{0,2}\s*(?:years?|yrs?)\b.{0,55}/i) || [])[0] || "";

  if (minY !== null && minY === 0 && (maxY === null || maxY <= 1)) {
    addMatch("0–1 years experience", yearsSnippet || "0–1 years experience indicated", "rule_0_1_years", 0.9);
  } else if (minY !== null && minY <= 1 && maxY !== null && maxY <= 2) {
    addMatch("0–2 years experience", yearsSnippet || "0–2 years experience indicated", "rule_0_2_years", 0.89);
  } else if (minY === 1 && maxY === null) {
    addMatch("0–1 years experience", yearsSnippet || "1 year experience indicated", "rule_up_to_1_year", 0.82);
  } else if (minY === 2 && (maxY === null || maxY <= 3)) {
    addMatch("0–2 years experience", yearsSnippet || "2 years experience indicated", "rule_up_to_2_years", 0.8);
  }

  // 8. Entry-level
  const entryMatch = combined.match(/.{0,40}\b(entry[- ]level|junior\s+(?:developer|engineer|analyst|designer)|associate\s+(?:software|engineer)).{0,60}/i);
  if (entryMatch) {
    addMatch("Entry-level", entryMatch[0], "rule_entry_level", 0.86);
  }

  // 9. Experienced candidates only (only when explicit >=3 years required or senior role with no fresher signals)
  const seniorOnly = (minY !== null && minY >= 3 && !experience.experience_preferred && !matched.has("Explicitly accepts freshers"))
    || (/\b(senior|staff|principal|architect|director|vp)\b/i.test(title) && matched.size === 0);

  if (seniorOnly || matched.size === 0) {
    const expOnlySnippet = yearsSnippet || title || "No early-career or fresher signal detected";
    if (minY !== null && minY >= 3) {
      addMatch("Experienced candidates only", expOnlySnippet, "rule_experienced_only", 0.85);
    } else if (matched.size === 0) {
      addMatch(
        /\b(senior|lead|staff|principal|manager)\b/i.test(title) ? "Experienced candidates only" : "Entry-level",
        expOnlySnippet,
        "rule_default_fallback",
        0.55
      );
    }
  }

  // Determine Primary Classification priority
  const priorityOrder = [
    "Explicitly accepts freshers",
    "Internship",
    "Graduate trainee",
    "Apprenticeship",
    "0–1 years experience",
    "0–2 years experience",
    "Entry-level",
    "Experience preferred, not mandatory",
    "Experienced candidates only",
  ];

  const primary = priorityOrder.find((label) => matched.has(label)) || CLASSIFICATIONS[3];
  const secondary = [...matched].filter((l) => l !== primary);
  const topConfidence = evidence.reduce((acc, e) => Math.max(acc, e.confidence), 0.5);

  return {
    primary,
    secondary,
    all: [primary, ...secondary],
    evidence,
    confidence: Number(topConfidence.toFixed(2)),
  };
}
