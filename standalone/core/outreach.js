import { OUTREACH_TEMPLATE_TYPES, UNAVAILABLE } from "./constants.js";
import { makeId } from "./schema.js";

/**
 * Generates grounded, approval-gated outreach drafts (Section 8 FR-13).
 * Never fabricates qualifications, prior conversations, or achievements; uses explicit
 * [PLACEHOLDER: ...] markers whenever data is missing.
 */
export function generateOutreachDraft({
  job,
  description,
  contact = null,
  preferences = {},
  templateType = "job_application_email",
}) {
  const validType = OUTREACH_TEMPLATE_TYPES.some((t) => t.id === templateType)
    ? templateType
    : "job_application_email";

  const candidateName = preferences.candidateName?.trim() || "[PLACEHOLDER: Your Full Name]";
  const degree = preferences.degree?.trim() || "[PLACEHOLDER: Degree & Graduation Year]";
  const userSkills = Array.isArray(preferences.skills) && preferences.skills.length > 0
    ? preferences.skills
    : [];

  const roleTitle = job?.title && job.title !== UNAVAILABLE ? job.title : "[PLACEHOLDER: Role Title]";
  const companyName = job?.company?.name && job.company.name !== UNAVAILABLE
    ? job.company.name
    : "[PLACEHOLDER: Company Name]";

  const recipientName = contact?.full_name && contact.full_name !== UNAVAILABLE
    ? contact.full_name
    : "[PLACEHOLDER: Recipient Name]";
  const recipientEmail = (contact?.public_email && contact.public_email !== UNAVAILABLE && contact.public_email)
    || (contact?.recruitment_email && contact.recruitment_email !== UNAVAILABLE && contact.recruitment_email)
    || "";

  const tech = description?.technical_requirements || {};
  const jobSkills = [
    ...(tech.languages || []),
    ...(tech.frameworks || []),
    ...(tech.cloud || []),
    ...(tech.databases || []),
    ...(tech.tools || []),
  ];
  const overlappingSkills = jobSkills.filter((js) =>
    userSkills.some((us) => us.toLowerCase() === js.toLowerCase())
  );
  const skillsHighlight = overlappingSkills.length > 0
    ? `Specifically, my profile lists hands-on familiarity with ${overlappingSkills.slice(0, 5).join(", ")} mentioned in the role description.`
    : userSkills.length > 0
      ? `My listed technical skills include ${userSkills.slice(0, 5).join(", ")}; [PLACEHOLDER: add specific project linking these to the role].`
      : "[PLACEHOLDER: List your relevant skills and 1 verified project matching this job description]";

  const templates = {
    founder_outreach: {
      subject: `Interest in ${roleTitle} at ${companyName}`,
      body: `Hi ${recipientName},\n\nI came across ${companyName}'s opening for ${roleTitle} (${job?.source_url || "[PLACEHOLDER: Job Link]"}) and wanted to reach out directly.\n\nI am ${candidateName} (${degree}). ${skillsHighlight}\n\n[PLACEHOLDER: Add 1 sentence citing a verified project or reason why ${companyName}'s product resonates with you]\n\nI would appreciate a brief conversation or guidance on the hiring process if my background fits what your team needs.\n\nBest regards,\n${candidateName}\n[PLACEHOLDER: Portfolio / GitHub URL]`,
    },
    ceo_introduction: {
      subject: `Introduction: ${roleTitle} candidate — ${candidateName}`,
      body: `Hello ${recipientName},\n\nI saw the ${roleTitle} role at ${companyName} and wanted to share a concise introduction.\n\nBackground: ${degree}. ${skillsHighlight}\n\n[PLACEHOLDER: Share 1 concrete achievement or project outcome without exaggerating]\n\nThank you for your time and consideration.\n\nSincerely,\n${candidateName}`,
    },
    cto_technical_introduction: {
      subject: `Technical introduction for ${roleTitle} — ${candidateName}`,
      body: `Hi ${recipientName},\n\nI reviewed the technical requirements for ${roleTitle} at ${companyName}. ${skillsHighlight}\n\n[PLACEHOLDER: Link 1–2 technical repositories or architecture notes relevant to ${jobSkills.slice(0, 3).join(", ") || "this stack"}]\n\nI have also submitted/prepared my application via ${job?.application?.url || "[PLACEHOLDER: Application Link]"}. Happy to discuss how I can contribute.\n\nBest,\n${candidateName}`,
    },
    hr_internship_application: {
      subject: `Application for ${roleTitle} — ${candidateName}`,
      body: `Dear ${recipientName},\n\nI am writing to express my interest in the ${roleTitle} opportunity at ${companyName}.\n\nI am currently completing / have completed ${degree}. ${skillsHighlight}\n\n[PLACEHOLDER: Confirm your availability dates and attach your Resume / CV]\n\nThank you for reviewing my application.\n\nWarm regards,\n${candidateName}\n${preferences.candidateEmail || "[PLACEHOLDER: Your Email]"}`,
    },
    technical_recruiter_introduction: {
      subject: `${roleTitle} at ${companyName} — Candidate Profile (${candidateName})`,
      body: `Hi ${recipientName},\n\nI noticed the ${roleTitle} opening at ${companyName} and wanted to introduce myself.\n\n- Education: ${degree}\n- Alignment: ${skillsHighlight}\n- Job link: ${job?.source_url || "[PLACEHOLDER: Job Link]"}\n\nPlease let me know if there is any additional information needed alongside my resume.\n\nThanks,\n${candidateName}`,
    },
    job_application_email: {
      subject: `Application: ${roleTitle} — ${candidateName}`,
      body: `Hello ${recipientName},\n\nPlease find my application for ${roleTitle} at ${companyName}.\n\n${skillsHighlight}\n\n[PLACEHOLDER: Attach Resume / CV and summarize 1 relevant project]\n\nThank you for your consideration.\n\nRegards,\n${candidateName}\n${preferences.candidateEmail || "[PLACEHOLDER: Your Email]"}`,
    },
    linkedin_outreach: {
      subject: `LinkedIn Connection Note — ${roleTitle} at ${companyName}`,
      body: `Hi ${recipientName}, I saw the ${roleTitle} role at ${companyName}. With a background in ${degree} and ${overlappingSkills.slice(0, 3).join(", ") || "[PLACEHOLDER: key skills]"}, I'd love to connect and learn about the team.`,
    },
    follow_up: {
      subject: `Following up: ${roleTitle} application — ${candidateName}`,
      body: `Hi ${recipientName},\n\nI hope you are well. I wanted to follow up politely on my application for ${roleTitle} at ${companyName} submitted on [PLACEHOLDER: Application Date].\n\nI remain very interested in the role and am happy to share any additional work samples if helpful.\n\nBest regards,\n${candidateName}`,
    },
  };

  const chosen = templates[validType];
  const now = new Date().toISOString();

  return {
    id: makeId("drf"),
    job_id: job?.id || null,
    contact_id: contact?.id || null,
    template_type: validType,
    recipient_name: recipientName,
    recipient_email: recipientEmail,
    subject: chosen.subject,
    body: chosen.body,
    approved: false,
    approved_at: null,
    sent_via: null,
    sent_at: null,
    created_at: now,
    updated_at: now,
  };
}

/**
 * Enforces explicit human approval before allowing mailto/clipboard export of an outreach message.
 */
export function approveAndPrepareOutreach(draft, { subject, body, explicitApproval = false, action = "mailto" } = {}) {
  if (!explicitApproval) {
    throw new Error("Human approval gate: explicit user approval is required before preparing or sending outreach.");
  }
  const cleanSubject = String(subject ?? draft.subject ?? "").trim();
  const cleanBody = String(body ?? draft.body ?? "").trim();
  if (!cleanSubject || !cleanBody) {
    throw new Error("Draft subject and body cannot be empty.");
  }
  const now = new Date().toISOString();
  const updated = {
    ...draft,
    subject: cleanSubject,
    body: cleanBody,
    approved: true,
    approved_at: now,
    sent_via: action,
    sent_at: now,
    updated_at: now,
  };

  const to = updated.recipient_email || "";
  const mailtoUrl = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(cleanSubject)}&body=${encodeURIComponent(cleanBody)}`;

  return { draft: updated, mailtoUrl };
}
