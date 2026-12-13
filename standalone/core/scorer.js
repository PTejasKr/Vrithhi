import { DEFAULT_WEIGHTS, UNAVAILABLE, VERIFICATION_STATUS } from "./constants.js";
import { validateWeights } from "./schema.js";

/**
 * Calculates all five Vritthi scores (0–100) with plain-language explanations.
 * Per FR-5: Scores are never presented as probabilities of receiving an offer,
 * and missing public recruiter contacts do not penalize beyond the contact weight.
 */
export function scoreJob({
  job,
  description,
  classification,
  contactsForJob = [],
  preferences = {},
  nowIso = new Date().toISOString(),
}) {
  const weights = preferences.weights || DEFAULT_WEIGHTS;
  const weightCheck = validateWeights(weights);
  const activeWeights = weightCheck.valid ? weights : DEFAULT_WEIGHTS;

  // 1. Technical Skills Match
  const userSkills = (preferences.skills || []).map((s) => s.toLowerCase().trim()).filter(Boolean);
  const tech = description?.technical_requirements || {};
  const jobSkills = [
    ...(tech.languages || []),
    ...(tech.frameworks || []),
    ...(tech.libraries || []),
    ...(tech.cloud || []),
    ...(tech.databases || []),
    ...(tech.tools || []),
  ];
  const jobSkillsLower = [...new Set(jobSkills.map((s) => s.toLowerCase()))];

  let technical_skills_match = 50;
  let skillsExplanation = "No explicit technical skills listed in job text (neutral 50 baseline).";
  if (jobSkillsLower.length > 0 && userSkills.length > 0) {
    const matched = jobSkillsLower.filter((js) =>
      userSkills.some((us) => js === us || js.includes(us) || us.includes(js))
    );
    const ratio = matched.length / Math.min(jobSkillsLower.length, Math.max(userSkills.length, 4));
    technical_skills_match = Math.min(100, Math.round(ratio * 100));
    skillsExplanation = matched.length > 0
      ? `Matched ${matched.length} skill(s) (${matched.slice(0, 5).join(", ")}) out of ${jobSkillsLower.length} extracted requirements.`
      : `0 of your ${userSkills.length} listed skills matched the ${jobSkillsLower.length} extracted requirements.`;
  } else if (userSkills.length === 0) {
    technical_skills_match = 40;
    skillsExplanation = "Add skills in Settings to evaluate technical alignment.";
  }

  // 2. Fresher Compatibility
  const primaryClass = classification?.primary || "Entry-level";
  const allClasses = new Set(classification?.all || [primaryClass]);
  let fresher_compatibility = 50;
  if (allClasses.has("Explicitly accepts freshers")) fresher_compatibility = 96;
  else if (allClasses.has("Internship") || allClasses.has("Graduate trainee") || allClasses.has("Apprenticeship")) fresher_compatibility = 92;
  else if (allClasses.has("0–1 years experience")) fresher_compatibility = 88;
  else if (allClasses.has("0–2 years experience")) fresher_compatibility = 80;
  else if (allClasses.has("Entry-level")) fresher_compatibility = 76;
  else if (allClasses.has("Experience preferred, not mandatory")) fresher_compatibility = 72;
  else if (allClasses.has("Experienced candidates only")) fresher_compatibility = 20;

  if (description?.degree_requirements && description.degree_requirements !== UNAVAILABLE) {
    fresher_compatibility = Math.min(100, fresher_compatibility + 3);
  }
  const fresherExplanation = `Classified primarily as "${primaryClass}" based on extracted eligibility signals.`;

  // 3. Remote Compatibility
  const remoteStatus = job.location?.remote_status || UNAVAILABLE;
  const prefRemote = preferences.remotePreference || "remote_or_hybrid";
  const prefLocs = (preferences.preferredLocations || []).map((l) => l.toLowerCase());
  const eligibleCountries = (job.location?.eligible_countries || []).map((c) => c.toLowerCase());

  let remote_compatibility = 55;
  if (remoteStatus === "remote") {
    const worldwide = eligibleCountries.includes("worldwide") || eligibleCountries.includes("global") || eligibleCountries.includes("anywhere") || eligibleCountries.length === 0;
    const countryFit = worldwide || prefLocs.some((pl) => eligibleCountries.some((ec) => ec.includes(pl) || pl.includes(ec)));
    remote_compatibility = countryFit ? 95 : 60;
  } else if (remoteStatus === "hybrid") {
    remote_compatibility = prefRemote === "remote_only" ? 45 : 75;
  } else if (remoteStatus === "onsite") {
    const locMatch = prefLocs.some((pl) =>
      `${job.location?.city || ""} ${job.location?.country || ""}`.toLowerCase().includes(pl)
    );
    remote_compatibility = prefRemote === "remote_only" ? 20 : locMatch ? 70 : 35;
  }
  const remoteExplanation = `Work mode is "${remoteStatus}"${eligibleCountries.length ? `; eligible regions: ${job.location.eligible_countries.join(", ")}` : ""}.`;

  // 4. Experience Compatibility
  const userExp = Number(preferences.experienceYears ?? 0);
  const minY = job.experience?.min_years;
  const maxY = job.experience?.max_years;
  let experience_compatibility = 65;
  let expExplanation = "Explicit minimum years not stated; scored using classification.";

  if (minY !== null && minY !== undefined) {
    if (userExp >= minY && (maxY === null || userExp <= maxY + 1)) {
      experience_compatibility = 95;
      expExplanation = `Your ${userExp} yr experience fits the stated ${minY}${maxY !== null ? `–${maxY}` : "+"} yr requirement.`;
    } else if (userExp < minY) {
      const gap = minY - userExp;
      experience_compatibility = Math.max(15, Math.round(90 - gap * 25));
      if (job.experience?.experience_preferred) {
        experience_compatibility = Math.max(experience_compatibility, 70);
        expExplanation = `States ${minY}+ yrs as preferred rather than strictly mandatory.`;
      } else {
        expExplanation = `Requires ${minY}+ yrs compared to your ${userExp} yr profile (${gap} yr gap).`;
      }
    } else {
      experience_compatibility = 82;
      expExplanation = `Your ${userExp} yr experience exceeds the ${minY}–${maxY ?? minY} yr target.`;
    }
  } else {
    experience_compatibility = fresher_compatibility >= 75 ? 85 : 40;
  }

  // 5. Supporting components for Overall Relevance (Company Credibility, Recency, Contact Availability)
  let companyCredibility = 55;
  if (job.company?.name && job.company.name !== UNAVAILABLE) companyCredibility += 15;
  if (job.company?.website && job.company.website !== UNAVAILABLE) companyCredibility += 15;
  if (job.provenance?.source_tier === "Tier 1" || job.provenance?.source_tier === "Tier 2") companyCredibility += 10;
  companyCredibility = Math.min(100, companyCredibility);

  let recencyScore = 65;
  const refDateStr = job.published_at !== UNAVAILABLE ? job.published_at : job.discovered_at;
  const parsedDate = Date.parse(refDateStr);
  if (!Number.isNaN(parsedDate)) {
    const daysOld = Math.max(0, (Date.parse(nowIso) - parsedDate) / (1000 * 60 * 60 * 24));
    if (daysOld <= 3) recencyScore = 100;
    else if (daysOld <= 7) recencyScore = 90;
    else if (daysOld <= 14) recencyScore = 78;
    else if (daysOld <= 30) recencyScore = 60;
    else recencyScore = 35;
  }

  let contactScore = 0;
  let contactNote = "No public recruiter contact discovered (only affects the contact weight component).";
  if (contactsForJob.some((c) => c.verification_status === VERIFICATION_STATUS.VERIFIED)) {
    contactScore = 100;
    contactNote = "Includes verified public company recruitment contact.";
  } else if (contactsForJob.length > 0) {
    contactScore = 65;
    contactNote = "Includes unverified publicly extracted contact reference.";
  }

  const overall_relevance = Math.round(
    (technical_skills_match * activeWeights.technical_skills +
      fresher_compatibility * activeWeights.fresher_compatibility +
      remote_compatibility * activeWeights.remote_eligibility +
      experience_compatibility * activeWeights.experience_compatibility +
      companyCredibility * activeWeights.company_credibility +
      recencyScore * activeWeights.job_recency +
      contactScore * activeWeights.contact_availability) / 100
  );

  return {
    job_id: job.id,
    overall_relevance,
    fresher_compatibility,
    technical_skills_match,
    remote_compatibility,
    experience_compatibility,
    weights_used: { ...activeWeights },
    explanations: {
      overall_relevance: `Weighted composite (${activeWeights.technical_skills}% skills, ${activeWeights.fresher_compatibility}% fresher, ${activeWeights.remote_eligibility}% remote, ${activeWeights.experience_compatibility}% experience, ${activeWeights.company_credibility}% credibility, ${activeWeights.job_recency}% recency, ${activeWeights.contact_availability}% contact). Indicative alignment score, not an offer probability.`,
      fresher_compatibility: fresherExplanation,
      technical_skills_match: skillsExplanation,
      remote_compatibility: remoteExplanation,
      experience_compatibility: expExplanation,
      contact_availability: contactNote,
    },
    computed_at: nowIso,
  };
}

/**
 * Recalculates all stored job scores when user preferences or weights change without re-fetching.
 */
export function recalculateAllScores(data, nowIso = new Date().toISOString()) {
  const newScores = {};
  const jobs = Object.values(data.jobs || {});
  const links = data.jobRecruiterLinks || [];
  const contacts = data.contacts || {};

  for (const job of jobs) {
    const linkedContacts = links
      .filter((l) => l.jobId === job.id)
      .map((l) => contacts[l.contactId])
      .filter(Boolean);

    newScores[job.id] = scoreJob({
      job,
      description: data.descriptions?.[job.id],
      classification: data.classifications?.[job.id],
      contactsForJob: linkedContacts,
      preferences: data.preferences,
      nowIso,
    });
  }
  return newScores;
}
