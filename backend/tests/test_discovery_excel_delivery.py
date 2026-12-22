"""Tests for Tier 1/2 discovery connectors, HR/date extraction, Excel generation, and Email/Webhook delivery."""

import base64
import io
import json
import os
import tempfile

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from app import alerts, connectors, excel_report, extract, main, security, store


def test_extract_hr_and_dates_extracts_public_details_and_never_fabricates():
    text_with_hr = (
        "Posted on 2026-12-10\n"
        "Apply by: 2026-12-31\n"
        "Contact Priya Sharma - Technical Recruiter at talent@acme.example.org\n"
        "Profile: https://www.linkedin.com/in/priya-sharma-recruiter/\n"
        "Python and FastAPI internship."
    )
    res = extract.extract(None, text_with_hr, "https://acme.example.org/careers/1", is_official_company_source=True)
    assert res["date_posted"] == "2026-12-10"
    assert res["apply_by_date"] == "2026-12-31"
    assert res["hr_contact_name"] == "Priya Sharma (Technical Recruiter)"
    assert res["hr_email"] == "talent@acme.example.org"
    assert res["hr_linkedin_url"] == "https://www.linkedin.com/in/priya-sharma-recruiter/"
    assert res["hr_verification_status"] == "VERIFIED"

    # When HR details are missing, record strictly 'unavailable' and NOT_AVAILABLE
    res_empty = extract.extract(None, "Junior Python Developer at Beta Corp.", "https://beta.example.org/job")
    assert res_empty["date_posted"] == "unavailable"
    assert res_empty["apply_by_date"] == "unavailable"
    assert res_empty["hr_email"] == "unavailable"
    assert res_empty["hr_linkedin_url"] == "unavailable"
    assert res_empty["hr_verification_status"] == "NOT_AVAILABLE"


def test_excel_report_contains_required_columns_hyperlinks_and_overflow_archive():
    long_desc = "Python FastAPI developer role. " + ("Requirement detail line. " * 1600)
    assert len(long_desc) > 32767

    sample_items = [
        {
            "id": 1,
            "title": "Junior Backend Engineer",
            "company": "Acme Corp",
            "date_posted": "2026-12-10",
            "apply_by_date": "2026-12-30",
            "hr_contact_name": "Priya Sharma (Technical Recruiter)",
            "hr_linkedin_url": "https://www.linkedin.com/in/priya-sharma-recruiter/",
            "hr_email": "talent@acme.example.org",
            "hr_verification_status": "VERIFIED",
            "source_id": "greenhouse",
            "apply_url": "https://boards.greenhouse.io/acme/jobs/1",
            "url": "https://boards.greenhouse.io/acme/jobs/1",
            "full_text": long_desc,
            "hints": {"fresher_mentioned": True},
            "structured": {
                "location": "Remote",
                "remote": "yes",
                "employment_type": "Full-time",
                "fresher_accepted": "yes",
                "summary": "Fresher backend role.",
            },
        }
    ]
    xlsx_bytes = excel_report.build_excel_workbook(sample_items)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    assert wb.sheetnames == ["Job Opportunities", "Job Description Archive", "Summary"]

    ws = wb["Job Opportunities"]
    headers = [ws.cell(row=1, column=c).value for c in range(1, ws.max_column + 1)]
    for expected in (
        "Date of Posting",
        "Date to Apply",
        "HR Contact Details",
        "HR LinkedIn Profile",
        "HR Email",
        "Full Job Description",
        "Role Category",
    ):
        assert expected in headers

    assert ws.cell(row=2, column=4).value == "2026-12-10"
    assert ws.cell(row=2, column=5).value == "2026-12-30"
    assert ws.cell(row=2, column=7).hyperlink.target == "https://www.linkedin.com/in/priya-sharma-recruiter/"
    assert ws.cell(row=2, column=8).value == "talent@acme.example.org"
    assert "TRUNCATED AT 32,767 CHAR EXCEL LIMIT" in ws.cell(row=2, column=16).value
    assert ws.cell(row=2, column=17).value in ("Backend", "Other")


@pytest.mark.anyio
async def test_smart_delivery_auto_detects_email_vs_webhook(monkeypatch):
    monkeypatch.setenv("RESEND_API_KEY", "re_test_placeholder_000")
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((str(request.url), json.loads(request.content.decode("utf-8"))))
        return httpx.Response(200, json={"id": "msg_123"})

    xlsx = excel_report.build_excel_workbook([])
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        email_res = await alerts.deliver_report_to_destination(
            destination="candidate@example.com",
            workbook_bytes=xlsx,
            jobs=[],
            idempotency_key="run-1",
            client=client,
        )
        assert email_res["delivery_mode"] == "email"
        assert email_res["sent"] is True
        assert calls[0][0] == "https://api.resend.com/emails"
        assert calls[0][1]["attachments"][0]["filename"].endswith(".xlsx")
        assert base64.b64decode(calls[0][1]["attachments"][0]["content"])[:2] == b"PK"

        hook_res = await alerts.deliver_report_to_destination(
            destination="https://hooks.example.com/vritthi",
            workbook_bytes=xlsx,
            jobs=[],
            client=client,
        )
        assert hook_res["delivery_mode"] == "webhook"
        assert hook_res["sent"] is True
        assert calls[1][0] == "https://hooks.example.com/vritthi"
        assert calls[1][1]["excel_filename"].endswith(".xlsx")


def test_discover_run_deduplicates_and_generates_excel_and_delivers(monkeypatch):
    key = Fernet.generate_key().decode("utf-8")
    with tempfile.TemporaryDirectory() as tmp:
        monkeypatch.setenv("VRITTHI_DB", os.path.join(tmp, "disc.db"))
        monkeypatch.setenv("ENCRYPTION_KEY", key)
        monkeypatch.setenv("VRITTHI_TOKEN", "disc-token")
        security.rate_limiter.reset()

        async def mock_discover(_cfg, **_kw):
            return (
                [
                    {
                        "source_id": "remotive",
                        "external_id": "rem-101",
                        "url": "https://remotive.com/jobs/101",
                        "apply_url": "https://remotive.com/jobs/101",
                        "title": "Graduate Python Developer",
                        "company": "Skyline Tech",
                        "location": "Worldwide",
                        "employment_type": "full-time",
                        "date_posted": "2026-12-12",
                        "apply_by_date": "2026-12-28",
                        "html": "<p>Freshers welcome! Contact hr@skyline.example.org or https://www.linkedin.com/in/sky-hr/</p>",
                        "is_official_company_source": False,
                    }
                ],
                [{"source": "remotive", "ok": True, "count": 1, "error": None}],
            )

        delivered_calls = []

        async def mock_deliver(**kwargs):
            delivered_calls.append(kwargs["destination"])
            return {"sent": True, "delivery_mode": "webhook", "status": "sent"}

        monkeypatch.setattr(connectors, "discover_from_config", mock_discover)
        monkeypatch.setattr(alerts, "deliver_report_to_destination", mock_deliver)

        with TestClient(main.app) as client:
            headers = {"X-Vritthi-Token": "disc-token"}
            client.post(
                "/v1/settings/delivery",
                headers=headers,
                json={"report_destination": "https://hooks.example.com/jobs", "discovery_config": {"query": "python"}},
            )
            r1 = client.post("/v1/discover/run", headers=headers, json={"query": "python", "enrich_with_ai": False})
            assert r1.status_code == 200
            assert r1.json()["new_count"] == 1
            assert delivered_calls == ["https://hooks.example.com/jobs"]

            # Second identical run deduplicates cleanly and does not re-send
            r2 = client.post("/v1/discover/run", headers=headers, json={"query": "python", "enrich_with_ai": False})
            assert r2.status_code == 200
            assert r2.json()["new_count"] == 0
            assert r2.json()["duplicate_count"] == 1

            # Download genuine .xlsx workbook
            dl = client.get("/v1/report/xlsx", headers=headers)
            assert dl.status_code == 200
            assert dl.content[:2] == b"PK"
            wb = load_workbook(io.BytesIO(dl.content))
            assert wb["Job Opportunities"].cell(row=2, column=2).value == "Graduate Python Developer"
            assert wb["Job Opportunities"].cell(row=2, column=8).value == "hr@skyline.example.org"


def test_classify_role_category_covers_core_disciplines():
    assert extract.classify_role_category("Junior Backend Engineer", "FastAPI PostgreSQL REST APIs") == "Backend"
    assert extract.classify_role_category("React Frontend Developer", "TypeScript Next.js CSS") == "Frontend"
    assert extract.classify_role_category("Full Stack Engineer", "React + Node.js + Postgres") == "Fullstack"
    assert extract.classify_role_category("Growth Marketing Associate", "SEO lifecycle campaigns content") == "Marketing"
    assert extract.classify_role_category("Business Development Representative", "Enterprise B2B sales pipeline SDR") == "Sales"
    assert extract.classify_role_category("Machine Learning Intern", "PyTorch LLM NLP") == "Data & AI"
    assert extract.classify_role_category("Site Reliability Engineer", "Kubernetes Terraform AWS CI/CD") == "DevOps & Cloud"
    assert extract.classify_role_category("Product Designer", "Figma UI/UX wireframes") == "Design"
    assert extract.classify_role_category("Office Coordinator", "General administrative office logistics") == "Other"


def test_recent_captures_24h_filter_and_api_endpoint(monkeypatch):
    key = Fernet.generate_key().decode("utf-8")
    with tempfile.TemporaryDirectory() as tmp:
        db_path = os.path.join(tmp, "recents.db")
        monkeypatch.setenv("VRITTHI_DB", db_path)
        monkeypatch.setenv("ENCRYPTION_KEY", key)
        monkeypatch.setenv("VRITTHI_TOKEN", "recents-token")
        security.rate_limiter.reset()
        store.init_db()

        now = 1_760_000_000.0
        # Insert 3 recent jobs + 1 older (>24h) job + 1 non-listing
        id_backend = store.save_capture(
            url="https://example.org/jobs/1",
            method="trafilatura",
            full_text="Python FastAPI backend APIs",
            model_input_limit=6000,
            text_sent_to_model_chars=27,
            structured_postings=[],
            hints={},
            structured={"title": "Backend Intern", "company": "Alpha", "is_job_listing": True},
            structured_status="ok",
            structured_error=None,
            title="Backend Intern",
            company="Alpha",
            role_category="Backend",
            source_id="remotive",
            external_id="r-1",
        )
        id_marketing = store.save_capture(
            url="https://example.org/jobs/2",
            method="trafilatura",
            full_text="SEO social growth campaigns",
            model_input_limit=6000,
            text_sent_to_model_chars=27,
            structured_postings=[],
            hints={},
            structured={"title": "Growth Marketing Lead", "company": "Beta", "is_job_listing": True},
            structured_status="ok",
            structured_error=None,
            title="Growth Marketing Lead",
            company="Beta",
            role_category="Marketing",
            source_id="himalayas",
            external_id="h-2",
        )
        id_stale = store.save_capture(
            url="https://example.org/jobs/3",
            method="trafilatura",
            full_text="React UI components",
            model_input_limit=6000,
            text_sent_to_model_chars=19,
            structured_postings=[],
            hints={},
            structured={"title": "Old Frontend Role", "company": "Gamma", "is_job_listing": True},
            structured_status="ok",
            structured_error=None,
            title="Old Frontend Role",
            company="Gamma",
            role_category="Frontend",
            source_id="greenhouse",
            external_id="g-3",
        )
        store.save_capture(
            url="https://example.org/blog/1",
            method="trafilatura",
            full_text="Not a job article",
            model_input_limit=6000,
            text_sent_to_model_chars=17,
            structured_postings=[],
            hints={},
            structured={"title": "Blog Article", "is_job_listing": False},
            structured_status="ok",
            structured_error=None,
            title="Blog Article",
            role_category="Other",
            source_id="user_capture",
        )

        # Backdate stale item to 25 hours ago
        with store.conn() as c:
            c.execute("UPDATE captures SET created_at = ? WHERE id IN (?, ?)", (now - 3600, id_backend, id_marketing))
            c.execute("UPDATE captures SET created_at = ? WHERE id = ?", (now - 25 * 3600, id_stale))

        all_24h = store.list_recent_captures(hours=24, now_ts=now)
        assert [item["id"] for item in all_24h] == [id_marketing, id_backend]
        marketing_24h = store.list_recent_captures(hours=24, category="Marketing", now_ts=now)
        assert [item["id"] for item in marketing_24h] == [id_marketing]

        # Endpoint verification with real recent records saved at current time
        id_live_fe = store.save_capture(
            url="https://example.org/jobs/live-fe",
            method="trafilatura",
            full_text="React TypeScript UI",
            model_input_limit=6000,
            text_sent_to_model_chars=19,
            structured_postings=[],
            hints={},
            structured={"title": "Frontend Engineer", "company": "Delta", "is_job_listing": True},
            structured_status="ok",
            structured_error=None,
            title="Frontend Engineer",
            company="Delta",
            role_category="Frontend",
            source_id="lever",
            external_id="l-4",
        )
        with TestClient(main.app) as client:
            headers = {"X-Vritthi-Token": "recents-token"}
            resp_all = client.get("/v1/captures/recent?hours=24", headers=headers)
            assert resp_all.status_code == 200
            data_all = resp_all.json()
            assert "Marketing" in data_all["available_categories"]
            assert any(i["id"] == id_live_fe for i in data_all["items"])

            resp_fe = client.get("/v1/captures/recent?hours=24&category=Frontend", headers=headers)
            assert resp_fe.status_code == 200
            fe_items = resp_fe.json()["items"]
            assert len(fe_items) == 1
            assert fe_items[0]["title"] == "Frontend Engineer"
            assert fe_items[0]["role_category"] == "Frontend"


@pytest.mark.anyio
async def test_open_source_public_workers_arbeitnow_jobicy_and_hn_jobs():
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "arbeitnow.com" in url:
            return httpx.Response(
                200,
                json={
                    "data": [
                        {
                            "slug": "python-intern-1",
                            "company_name": "OpenTech GmbH",
                            "title": "Python Backend Intern",
                            "description": "<p>FastAPI and SQL internship for freshers.</p>",
                            "remote": True,
                            "url": "https://www.arbeitnow.com/jobs/companies/opentech/python-intern-1",
                            "tags": ["Python"],
                            "job_types": ["Internship"],
                            "location": "Berlin",
                            "created_at": 1760000000,
                        }
                    ]
                },
            )
        if "jobicy.com" in url:
            return httpx.Response(
                200,
                json={
                    "jobs": [
                        {
                            "id": 42,
                            "url": "https://jobicy.com/jobs/42-python-dev",
                            "jobTitle": "Junior Python Developer",
                            "companyName": "RemoteCo",
                            "jobIndustry": "Engineering",
                            "jobType": ["full-time"],
                            "jobGeo": "Anywhere",
                            "jobDescription": "<p>Python and Docker remote engineer.</p>",
                            "pubDate": "2026-12-10 10:00:00",
                        }
                    ]
                },
            )
        if "jobstories.json" in url:
            return httpx.Response(200, json=[9001])
        if "item/9001.json" in url:
            return httpx.Response(
                200,
                json={
                    "id": 9001,
                    "by": "acme",
                    "time": 1760000000,
                    "title": "Acme (YC S25) is hiring a Python Engineer",
                    "url": "https://acme.example.com/jobs/python",
                },
            )
        return httpx.Response(404)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        arb = await connectors.fetch_arbeitnow(query="python", limit=5, client=client)
        jobicy = await connectors.fetch_jobicy(query="python", limit=5, client=client)
        hn = await connectors.fetch_hackernews_jobs(query="python", limit=5, client=client)

    assert len(arb) == 1 and arb[0]["source_id"] == "arbeitnow" and "Remote" in arb[0]["location"]
    assert len(jobicy) == 1 and jobicy[0]["source_id"] == "jobicy"
    assert len(hn) == 1 and hn[0]["source_id"] == "hackernews" and hn[0]["company"] == "Acme"


def test_capture_works_deterministically_without_llm_key(monkeypatch):
    key = Fernet.generate_key().decode("utf-8")
    with tempfile.TemporaryDirectory() as tmp:
        monkeypatch.setenv("VRITTHI_DB", os.path.join(tmp, "nokey.db"))
        monkeypatch.setenv("ENCRYPTION_KEY", key)
        monkeypatch.setenv("VRITTHI_TOKEN", "nokey-token")
        security.rate_limiter.reset()

        with TestClient(main.app) as client:
            headers = {"X-Vritthi-Token": "nokey-token"}
            job_res = client.post(
                "/v1/capture",
                headers=headers,
                json={
                    "url": "https://acme.example.org/careers/intern",
                    "text": "Junior Python Engineer at Acme Corp\nRemote, Full-time\nResponsibilities: Build FastAPI and SQL APIs. Freshers welcome.",
                },
            )
            assert job_res.status_code == 200
            body = job_res.json()
            assert body["is_listing"] is True
            assert body["structured_status"] == "deterministic_only"
            assert "Python" in body["structured"]["required_skills"]
            assert body["structured"]["fresher_accepted"] == "yes"

            blog_res = client.post(
                "/v1/capture",
                headers=headers,
                json={
                    "url": "https://blog.example.org/sourdough",
                    "text": "Weekend Sourdough Notes\nMix flour, water, and salt. Bake for 40 minutes.",
                },
            )
            assert blog_res.status_code == 200
            assert blog_res.json()["is_listing"] is False
            assert blog_res.json()["structured_status"] == "deterministic_only"

            # Re-capturing the exact same URL (even with #fragment) deduplicates in place
            dup_res = client.post(
                "/v1/capture",
                headers=headers,
                json={
                    "url": "https://acme.example.org/careers/intern#apply",
                    "text": "Junior Python Engineer at Acme Corp\nRemote, Full-time\nResponsibilities: Build FastAPI, Docker, and SQL APIs. Freshers welcome.",
                },
            )
            assert dup_res.status_code == 200
            assert dup_res.json()["capture_id"] == body["capture_id"]
            assert dup_res.json()["deduplicated"] is True


def test_discover_run_caps_ai_enrichment_batch_without_dropping_jobs(monkeypatch):
    key = Fernet.generate_key().decode("utf-8")
    with tempfile.TemporaryDirectory() as tmp:
        monkeypatch.setenv("VRITTHI_DB", os.path.join(tmp, "cap_ai.db"))
        monkeypatch.setenv("ENCRYPTION_KEY", key)
        monkeypatch.setenv("VRITTHI_TOKEN", "cap-ai-token")
        monkeypatch.setenv("MAX_AI_ENRICH_PER_DISCOVER", "1")
        security.rate_limiter.reset()

        async def mock_discover(_cfg, **_kw):
            return (
                [
                    {
                        "source_id": "arbeitnow",
                        "external_id": f"job-{i}",
                        "url": f"https://www.arbeitnow.com/jobs/{i}",
                        "apply_url": f"https://www.arbeitnow.com/jobs/{i}",
                        "title": f"Python Developer {i}",
                        "company": "OpenCorp",
                        "location": "Remote",
                        "employment_type": "Full-time",
                        "date_posted": "2026-12-12",
                        "apply_by_date": None,
                        "html": "<p>Build FastAPI and PostgreSQL services. Freshers welcome.</p>",
                        "is_official_company_source": False,
                    }
                    for i in (1, 2, 3)
                ],
                [{"source": "arbeitnow", "ok": True, "count": 3, "error": None}],
            )

        ai_calls = 0

        async def mock_extract_ai(_slice):
            nonlocal ai_calls
            ai_calls += 1
            return {
                "structured": {
                    "title": "Python Developer 1",
                    "company": "OpenCorp",
                    "location": "Remote",
                    "remote": "yes",
                    "employment_type": "Full-time",
                    "experience_min_years": 0,
                    "fresher_accepted": "yes",
                    "required_skills": ["Python"],
                    "application_instructions": None,
                    "summary": "AI enriched summary.",
                },
                "structured_status": "ok",
                "structured_error": None,
                "raw_model_output": None,
            }

        monkeypatch.setattr(connectors, "discover_from_config", mock_discover)
        monkeypatch.setattr(main.llm, "extract_structured_with_retry", mock_extract_ai)

        with TestClient(main.app) as client:
            headers = {"X-Vritthi-Token": "cap-ai-token"}
            client.post(
                "/v1/setup",
                headers=headers,
                json={"base_url": "https://api.openai.com/v1", "chat_model": "gpt-4o-mini", "api_key": "sk-test-placeholder-123456"},
            )
            res = client.post("/v1/discover/run", headers=headers, json={"enrich_with_ai": True, "auto_deliver": False})
            assert res.status_code == 200
            data = res.json()
            assert data["new_count"] == 3
            assert ai_calls == 1
            saved_rows = client.get("/v1/captures?limit=10", headers=headers).json()["items"]
            assert len(saved_rows) == 3
            assert any("FastAPI" in (r["structured"] or {}).get("required_skills", []) for r in saved_rows if r["structured_status"] == "deterministic_only")
