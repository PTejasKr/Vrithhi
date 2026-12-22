"""Page extraction using extruct (JSON-LD JobPosting), trafilatura (main text), and rendered DOM fallback."""

from __future__ import annotations

import os
import re
from typing import Any
from urllib.parse import urlparse

import extruct
import trafilatura
from bs4 import BeautifulSoup

UNAVAILABLE = "unavailable"

HINTS = {
    "fresher_mentioned": r"\b(freshers?|fresh graduates?|recent graduates?|new grads?)\b",
    "entry_level_mentioned": r"\b(entry[- ]level|internships?|graduate trainee|apprenticeship)\b",
    "experience_required": r"\b\d+\+?\s*(years|yrs)\b",
}

ROLE_CATEGORIES: tuple[str, ...] = (
    "Backend",
    "Frontend",
    "Fullstack",
    "Data & AI",
    "DevOps & Cloud",
    "Mobile",
    "Design",
    "Product",
    "Marketing",
    "Sales",
    "QA & Security",
    "Other",
)

_CATEGORY_RULES: tuple[tuple[str, str], ...] = (
    ("Fullstack", r"\b(full[- ]?stack)\b"),
    ("Backend", r"\b(back[- ]?end|backend|api\s+engineer|server[- ]?side|microservices|fastapi|django|spring\s+boot|golang)\b"),
    ("Frontend", r"\b(front[- ]?end|frontend|react\.?js|vue\.?js|angular|next\.?js|ui\s+developer|web\s+ui)\b"),
    ("Mobile", r"\b(android|ios|swift|kotlin|flutter|react\s+native|mobile\s+(?:developer|engineer))\b"),
    ("Data & AI", r"\b(data\s+(?:scientist|analyst|engineer)|machine\s+learning|\bml\b|\bai\b\s+engineer|llm|nlp|analytics)\b"),
    ("DevOps & Cloud", r"\b(devops|sre|site\s+reliability|kubernetes|terraform|cloud\s+engineer|platform\s+engineer|infrastructure)\b"),
    ("QA & Security", r"\b(qa|quality\s+assurance|sdet|test\s+engineer|security\s+engineer|cybersecurity|appsec|pentest)\b"),
    ("Design", r"\b(ui/ux|ux\s+designer|ui\s+designer|product\s+designer|graphic\s+designer|figma)\b"),
    ("Product", r"\b(product\s+manager|product\s+owner|associate\s+pm|\bapm\b)\b"),
    ("Marketing", r"\b(marketing|seo|growth\s+marketer|content\s+(?:writer|strategist|marketing)|social\s+media|brand\s+manager|performance\s+marketing)\b"),
    ("Sales", r"\b(sales|business\s+development|\bbdr\b|\bsdr\b|account\s+executive|partnerships|lead\s+generation)\b"),
)


def classify_role_category(title: str | None = None, full_text: str | None = None) -> str:
    """Classifies a job posting into a role category, prioritizing title over body text."""
    clean_title = (title or "").strip()
    if clean_title and clean_title.lower() != "unknown":
        for cat, pattern in _CATEGORY_RULES:
            if re.search(pattern, clean_title, re.IGNORECASE):
                return cat
    body_slice = (full_text or "")[:2000]
    if body_slice:
        for cat, pattern in _CATEGORY_RULES:
            if re.search(pattern, body_slice, re.IGNORECASE):
                return cat
    return "Other"

EMAIL_RE = re.compile(r"\b[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}\b")
LINKEDIN_PROFILE_RE = re.compile(r"https?://(?:www\.)?linkedin\.com/in/[A-Za-z0-9\-_%]+/?", re.IGNORECASE)
POSTED_RE = re.compile(r"\b(?:posted\s+on|published\s+on|date\s+posted)[:\s]+([A-Za-z0-9,\-\/ \t]{4,30})", re.IGNORECASE)
DEADLINE_RE = re.compile(
    r"\b(?:apply\s+by|application\s+deadline|deadline|closing\s+date|last\s+date(?:\s+to\s+apply)?)[:\s]+([A-Za-z0-9,\-\/ \t]{4,35})",
    re.IGNORECASE,
)
HR_NAME_RE = re.compile(
    r"\b([A-Z][a-z]{1,20}\s+[A-Z][a-z]{1,20})\s*[-–,|:]\s*(HR\s+Manager|Technical\s+Recruiter|Recruiter|Talent\s+Acquisition|Head\s+of\s+Talent|Founder|Co-?Founder|Hiring\s+Manager)\b"
)


def get_model_input_limit() -> int:
    try:
        return max(500, int(os.environ.get("MODEL_INPUT_CHAR_LIMIT", "12000")))
    except ValueError:
        return 12000


def _find_postings(obj: Any, out: list[dict[str, Any]]) -> None:
    if isinstance(obj, dict):
        t = obj.get("@type")
        if t == "JobPosting" or (isinstance(t, list) and "JobPosting" in t):
            out.append(obj)
        for v in obj.values():
            _find_postings(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _find_postings(v, out)


def _posting_fields(posting: dict[str, Any]) -> dict[str, Any]:
    org = posting.get("hiringOrganization")
    loc = posting.get("jobLocation")
    raw_desc = posting.get("description") or ""
    clean_desc = " ".join(re.sub(r"<[^>]+>", " ", str(raw_desc)).split())
    return {
        "title": posting.get("title"),
        "company": org.get("name") if isinstance(org, dict) else org,
        "location": loc[0] if isinstance(loc, list) and loc else loc,
        "employment_type": posting.get("employmentType"),
        "date_posted": posting.get("datePosted"),
        "valid_through": posting.get("validThrough"),
        "salary": posting.get("baseSalary"),
        "url": posting.get("url"),
        "description_text": clean_desc,
    }


def extract_hr_and_dates(
    full_text: str,
    structured_postings: list[dict[str, Any]],
    source_url: str,
    *,
    published_at: str | None = None,
    apply_by: str | None = None,
    is_official_company_source: bool = False,
) -> dict[str, str]:
    """
    Extracts posting date, apply deadline, and strictly publicly listed HR details.
    Never fabricates emails or LinkedIn profiles; missing fields remain 'unavailable'.
    """
    primary = structured_postings[0] if structured_postings else {}

    date_posted = (published_at or primary.get("date_posted") or "").strip()
    if not date_posted and full_text:
        m_post = POSTED_RE.search(full_text)
        if m_post:
            date_posted = m_post.group(1).strip(" .,")
    if not date_posted:
        date_posted = UNAVAILABLE

    apply_by_date = (apply_by or primary.get("valid_through") or "").strip()
    if not apply_by_date and full_text:
        m_dl = DEADLINE_RE.search(full_text)
        if m_dl:
            apply_by_date = m_dl.group(1).strip(" .,")
    if not apply_by_date:
        apply_by_date = UNAVAILABLE

    hr_email = UNAVAILABLE
    if full_text:
        candidates = [
            e.lower()
            for e in EMAIL_RE.findall(full_text)
            if not e.lower().endswith((".png", ".jpg", ".jpeg", ".svg", ".webp"))
            and "example.com" not in e.lower()
            and "sentry.io" not in e.lower()
        ]
        if candidates:
            hr_pref = [e for e in candidates if re.match(r"^(hr|careers|jobs|talent|recruit|recruiting|people|hiring)@", e)]
            hr_email = hr_pref[0] if hr_pref else candidates[0]

    hr_linkedin_url = UNAVAILABLE
    if full_text:
        m_li = LINKEDIN_PROFILE_RE.search(full_text)
        if m_li:
            hr_linkedin_url = m_li.group(0)

    hr_contact_name = UNAVAILABLE
    if full_text:
        m_name = HR_NAME_RE.search(full_text)
        if m_name:
            hr_contact_name = f"{m_name.group(1)} ({m_name.group(2)})"

    # Strict verification status rule: VERIFIED only if published on official employer domain
    source_host = (urlparse(source_url).hostname or "").lower().removeprefix("www.")
    if hr_email != UNAVAILABLE:
        email_domain = hr_email.split("@", 1)[1]
        if is_official_company_source and source_host and (email_domain == source_host or source_host.endswith(f".{email_domain}")):
            hr_verification_status = "VERIFIED"
        else:
            hr_verification_status = "UNVERIFIED"
    elif hr_linkedin_url != UNAVAILABLE or hr_contact_name != UNAVAILABLE:
        hr_verification_status = "UNVERIFIED"
    else:
        hr_verification_status = "NOT_AVAILABLE"

    return {
        "date_posted": date_posted,
        "apply_by_date": apply_by_date,
        "hr_contact_name": hr_contact_name,
        "hr_email": hr_email,
        "hr_linkedin_url": hr_linkedin_url,
        "hr_verification_status": hr_verification_status,
    }


_JOB_SIGNAL_RE = re.compile(
    r"\b(hiring|job\s+description|responsibilities|qualifications|requirements|apply\s+(?:now|online|by)|"
    r"full[- ]?time|part[- ]?time|internship|intern|fresher|engineer|developer|designer|analyst|"
    r"manager|salary|stipend|remote|hybrid|careers)\b",
    re.IGNORECASE,
)

_COMMON_SKILLS = (
    "Python", "JavaScript", "TypeScript", "Java", "Go", "Golang", "Rust", "C++", "C#", "SQL",
    "FastAPI", "Django", "Flask", "React", "Next.js", "Vue", "Angular", "Node.js", "Express",
    "Docker", "Kubernetes", "Terraform", "AWS", "GCP", "Azure", "PostgreSQL", "MySQL", "MongoDB",
    "Redis", "GraphQL", "REST", "Git", "Linux", "PyTorch", "TensorFlow", "LLM", "Figma", "HTML", "CSS",
)


def extract_structured_deterministic(
    full_text: str,
    structured_postings: list[dict[str, Any]],
    source_url: str,
    hints: dict[str, Any],
    *,
    assume_job_listing: bool = False,
) -> dict[str, Any]:
    """
    Zero-key deterministic job parser matching JOB_EXTRACTION_SCHEMA.
    Allows /v1/capture and discovery to work out of the box without any external AI key.
    """
    primary = structured_postings[0] if structured_postings else {}
    lines = [ln.strip() for ln in (full_text or "").splitlines() if ln.strip()]
    first_line = lines[0][:140] if lines else ""

    looks_like_job = (
        assume_job_listing
        or bool(structured_postings)
        or len(_JOB_SIGNAL_RE.findall(full_text[:4000])) >= 2
    )
    if not looks_like_job:
        return {
            "title": "unknown",
            "company": "unknown",
            "location": "unknown",
            "remote": "unknown",
            "employment_type": "unknown",
            "experience_min_years": None,
            "fresher_accepted": "unknown",
            "required_skills": [],
            "application_instructions": None,
            "summary": (full_text[:240].strip() or "Page does not appear to be a job listing."),
        }

    title = str(primary.get("title") or "").strip() or first_line or "Job Opportunity"
    company = str(primary.get("company") or "").strip()
    if not company:
        at_match = re.search(r"\b(?:at|@)\s+([A-Z][A-Za-z0-9&.\- ]{1,50})", first_line)
        company = at_match.group(1).strip() if at_match else (urlparse(source_url).hostname or "unknown").removeprefix("www.")

    loc_raw = primary.get("location")
    if isinstance(loc_raw, dict):
        addr = loc_raw.get("address") if isinstance(loc_raw.get("address"), dict) else {}
        loc_str = ", ".join(str(x) for x in (addr.get("addressLocality"), addr.get("addressCountry")) if x) or "unknown"
    elif isinstance(loc_raw, str) and loc_raw.strip():
        loc_str = loc_raw.strip()
    elif re.search(r"\bremote\b", full_text[:2500], re.IGNORECASE):
        loc_str = "Remote"
    else:
        loc_str = "unknown"

    low = full_text[:4000].lower()
    if "hybrid" in low:
        remote = "hybrid"
    elif "remote" in low:
        remote = "yes"
    elif re.search(r"\b(on[- ]?site|onsite|in[- ]?office)\b", low):
        remote = "no"
    else:
        remote = "unknown"

    emp_type = str(primary.get("employment_type") or "").strip()
    if not emp_type:
        if re.search(r"\bintern(ship)?\b", low):
            emp_type = "Internship"
        elif re.search(r"\bpart[- ]?time\b", low):
            emp_type = "Part-time"
        elif re.search(r"\bcontract\b", low):
            emp_type = "Contract"
        elif re.search(r"\bfull[- ]?time\b", low):
            emp_type = "Full-time"
        else:
            emp_type = "unknown"

    exp_match = re.search(r"\b(\d{1,2})\s*\+?\s*(?:years|yrs)\b", low)
    exp_min = float(int(exp_match.group(1))) if exp_match else (0.0 if hints.get("fresher_mentioned") else None)
    fresher = "yes" if (hints.get("fresher_mentioned") or hints.get("entry_level_mentioned")) else "unknown"

    skills = [
        sk for sk in _COMMON_SKILLS
        if re.search(rf"(?:^|[^A-Za-z0-9_]){re.escape(sk)}(?:[^A-Za-z0-9_]|$)", full_text[:8000], re.IGNORECASE)
    ][:12]

    summary_text = " ".join(lines[:4])[:280].strip() or "Captured deterministically without external AI."
    return {
        "title": title[:160],
        "company": company[:120],
        "location": loc_str[:120],
        "remote": remote,
        "employment_type": emp_type[:60],
        "experience_min_years": exp_min,
        "fresher_accepted": fresher,
        "required_skills": skills,
        "application_instructions": None,
        "summary": summary_text,
    }


def extract(
    html: str | None,
    text: str | None,
    url: str,
    *,
    published_at: str | None = None,
    apply_by: str | None = None,
    is_official_company_source: bool = False,
) -> dict[str, Any]:
    """
    Extracts job content in required order:
    1. schema.org JobPosting JSON-LD (extruct)
    2. Main-content text (trafilatura)
    3. Plain text sent by the extension (rendered DOM fallback)
    Always preserves the complete original text; only model input is bounded and recorded.
    """
    postings: list[dict[str, Any]] = []
    trafilatura_text = ""
    extension_text = (text or "").strip()

    if html:
        try:
            metadata = extruct.extract(html, base_url=url, syntaxes=["json-ld"])
            _find_postings(metadata.get("json-ld", []), postings)
        except Exception:
            postings = []

        try:
            trafilatura_text = (
                trafilatura.extract(html, url=url, include_comments=False, favor_recall=True) or ""
            ).strip()
        except Exception:
            trafilatura_text = ""

    parsed_postings = [_posting_fields(p) for p in postings]
    jsonld_desc = "\n".join(p["description_text"] for p in parsed_postings if p.get("description_text")).strip()

    if trafilatura_text and (not extension_text or len(extension_text) <= len(trafilatura_text) * 2 + 200):
        full_text = trafilatura_text
        text_source = "trafilatura"
    elif extension_text:
        full_text = extension_text
        text_source = "extension-text"
    elif jsonld_desc:
        full_text = jsonld_desc
        text_source = "json-ld-description"
    elif html:
        # Fragment fallback via BeautifulSoup when trafilatura discards very short snippets
        full_text = BeautifulSoup(html, "html.parser").get_text("\n", strip=True)
        text_source = "html-fragment" if full_text else "empty"
    else:
        full_text = ""
        text_source = "empty"

    if parsed_postings:
        method = "json-ld"
    elif text_source == "trafilatura":
        method = "page-text"
    elif text_source == "extension-text":
        method = "rendered-text"
    elif text_source == "html-fragment":
        method = "page-text"
    else:
        method = "empty"

    limit = get_model_input_limit()
    model_slice = full_text[:limit]
    hints = {k: bool(re.search(v, full_text, re.I)) for k, v in HINTS.items()}
    hr_dates = extract_hr_and_dates(
        full_text,
        parsed_postings,
        url,
        published_at=published_at,
        apply_by=apply_by,
        is_official_company_source=is_official_company_source,
    )

    return {
        "source_url": url,
        "method": method,
        "text_source": text_source,
        "structured_postings": parsed_postings,
        "page_text": full_text,
        "full_text_chars": len(full_text),
        "model_input_limit": limit,
        "text_sent_to_model_chars": len(model_slice),
        "model_input_slice": model_slice,
        "hints": hints,
        **hr_dates,
    }
