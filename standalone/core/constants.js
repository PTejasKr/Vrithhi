/**
 * Canonical constants, enumerations, and taxonomy tables for Vritthi.
 */

export const UNAVAILABLE = "unavailable";

export const EXCEL_CELL_CHAR_LIMIT = 32767;
export const EXCEL_SAFE_PREVIEW_LIMIT = 28000;

export const CLASSIFICATIONS = Object.freeze([
  "Explicitly accepts freshers",
  "0–1 years experience",
  "0–2 years experience",
  "Entry-level",
  "Internship",
  "Graduate trainee",
  "Apprenticeship",
  "Experience preferred, not mandatory",
  "Experienced candidates only",
]);

export const DEFAULT_WEIGHTS = Object.freeze({
  technical_skills: 25,
  fresher_compatibility: 20,
  remote_eligibility: 15,
  experience_compatibility: 10,
  company_credibility: 10,
  job_recency: 10,
  contact_availability: 10,
});

export const WEIGHT_LABELS = Object.freeze({
  technical_skills: "Technical skills match",
  fresher_compatibility: "Fresher compatibility",
  remote_eligibility: "Remote eligibility",
  experience_compatibility: "Experience compatibility",
  company_credibility: "Company credibility",
  job_recency: "Job recency",
  contact_availability: "Recruiter or contact availability",
});

export const PRIORITY_CONTACT_ROLES = Object.freeze([
  "founder",
  "co-founder",
  "CEO",
  "CTO",
  "head of engineering",
  "engineering manager",
  "head of talent acquisition",
  "technical recruiter",
  "HR manager",
  "recruitment team",
]);

export const VERIFICATION_STATUS = Object.freeze({
  VERIFIED: "VERIFIED",
  UNVERIFIED: "UNVERIFIED",
  NOT_AVAILABLE: "NOT_AVAILABLE",
});

export const APPLICATION_STATUSES = Object.freeze([
  "Draft",
  "Applied",
  "Assessment",
  "Interview",
  "Offer",
  "Rejected",
  "Withdrawn",
  "No Response",
]);

export const OUTREACH_TEMPLATE_TYPES = Object.freeze([
  { id: "founder_outreach", label: "Founder Outreach" },
  { id: "ceo_introduction", label: "CEO Introduction" },
  { id: "cto_technical_introduction", label: "CTO Technical Introduction" },
  { id: "hr_internship_application", label: "HR / Internship Application" },
  { id: "technical_recruiter_introduction", label: "Technical Recruiter Introduction" },
  { id: "job_application_email", label: "Job Application Email" },
  { id: "linkedin_outreach", label: "LinkedIn Outreach Note" },
  { id: "follow_up", label: "Follow-up Message" },
]);

export const REPORT_SHEETS = Object.freeze([
  "All Jobs",
  "Fresher Opportunities",
  "Remote Opportunities",
  "Experienced and Other Jobs",
  "Recruiter Contacts",
  "Founders and Leadership",
  "Social Opportunities",
  "Application Tracker",
  "Search Summary",
  "Job Description Archive",
]);

export const RESTRICTED_DOMAINS = Object.freeze([
  "linkedin.com",
  "indeed.com",
  "glassdoor.com",
  "glassdoor.co.in",
  "glassdoor.co.uk",
  "naukri.com",
  "foundit.in",
  "foundit.com",
  "internshala.com",
  "instagram.com",
]);

export const TECH_TAXONOMY = Object.freeze({
  languages: [
    "Python", "JavaScript", "TypeScript", "Java", "C++", "C#", "C", "Go", "Golang",
    "Rust", "Ruby", "PHP", "Swift", "Kotlin", "Scala", "SQL", "R", "Dart", "HTML", "CSS",
  ],
  frameworks: [
    "React", "Next.js", "Vue", "Nuxt", "Angular", "Svelte", "Node.js", "Express",
    "FastAPI", "Django", "Flask", "Spring Boot", "ASP.NET", ".NET", "Ruby on Rails",
    "Laravel", "Flutter", "React Native", "Tailwind CSS", "GraphQL",
  ],
  libraries: [
    "Redux", "Zustand", "Pandas", "NumPy", "PyTorch", "TensorFlow", "Scikit-learn",
    "LangChain", "SQLAlchemy", "Prisma", "Drizzle", "Jest", "Pytest", "Playwright",
  ],
  cloud: [
    "AWS", "Azure", "GCP", "Google Cloud", "Cloudflare", "Vercel", "Netlify",
    "Heroku", "DigitalOcean", "Docker", "Kubernetes", "Terraform", "GitHub Actions",
  ],
  databases: [
    "PostgreSQL", "Postgres", "MySQL", "SQLite", "MongoDB", "Redis",
    "DynamoDB", "Elasticsearch", "Supabase", "Firebase", "Snowflake", "ClickHouse",
  ],
  tools: [
    "Git", "GitHub", "GitLab", "Linux", "Bash", "Jira", "Figma", "Postman",
    "CI/CD", "REST API", "gRPC", "Kafka", "RabbitMQ",
  ],
  soft_skills: [
    "Communication", "Problem Solving", "Collaboration", "Teamwork", "Ownership",
    "Analytical Thinking", "Time Management", "Documentation", "Adaptability",
  ],
});
