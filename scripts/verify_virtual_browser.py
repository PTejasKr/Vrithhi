"""End-to-end virtual browser verification using Playwright Chromium + live local FastAPI server."""

from __future__ import annotations

import base64
import http.server
import io
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from cryptography.fernet import Fernet
import httpx
from openpyxl import load_workbook
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT / "extension"


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


class MockSiteHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/job-jsonld.html":
            body = """<!doctype html><html><head><title>Junior Backend Engineer</title>
            <script type="application/ld+json">{
              "@context": "https://schema.org/",
              "@type": "JobPosting",
              "title": "Junior Backend Engineer",
              "datePosted": "2026-12-10",
              "validThrough": "2026-12-30",
              "hiringOrganization": {"@type": "Organization", "name": "Veridian Cloud"},
              "employmentType": "FULL_TIME",
              "description": "<p>Freshers welcome! 0-1 years experience in Python, FastAPI, and SQL. Contact talent@veridian.example.org or https://www.linkedin.com/in/veridian-hr/</p>"
            }</script></head><body><main><h1>Junior Backend Engineer</h1>
            <p>Posted on 2026-12-10. Apply by 2026-12-30.</p>
            <p>Freshers welcome! 0-1 years experience in Python, FastAPI, and SQL. Contact talent@veridian.example.org or https://www.linkedin.com/in/veridian-hr/</p>
            </main></body></html>"""
        elif self.path == "/job-spa.html":
            body = """<!doctype html><html><head><title>SPA Listing</title></head><body>
            <div id="root"></div>
            <script>
              document.getElementById("root").innerHTML =
                "<h1>Frontend Engineering Intern</h1><p>Orbit Labs - Remote</p>" +
                "<p>Internship for final-year students. Skills: JavaScript, React, HTML, CSS.</p>";
            </script></body></html>"""
        elif self.path == "/job-marketing.html":
            body = """<!doctype html><html><head><title>Growth Marketing Associate</title></head><body>
            <main><h1>Growth Marketing Associate</h1><p>Peak Brand - Remote</p>
            <p>Full-time growth marketing role managing SEO, content marketing, and lifecycle email campaigns.</p>
            </main></body></html>"""
        elif self.path == "/job-sales.html":
            body = """<!doctype html><html><head><title>Sales Development Representative</title></head><body>
            <main><h1>Sales Development Representative</h1><p>Apex Revenue - Bengaluru</p>
            <p>Outbound B2B enterprise sales, account executive pipeline prospecting, and quota attainment.</p>
            </main></body></html>"""
        else:
            body = """<!doctype html><html><head><title>Cooking Notes</title></head><body>
            <article><h1>Weekend Sourdough Guide</h1>
            <p>Mix flour, water, salt, and starter. Rest overnight and bake at 230C.</p>
            </article></body></html>"""
        data = body.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class MockOpenAIAndWebhookHandler(http.server.BaseHTTPRequestHandler):
    webhook_payloads: list[dict] = []

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length", "0"))
        req = json.loads(self.rfile.read(length).decode("utf-8"))
        if self.path == "/webhook":
            MockOpenAIAndWebhookHandler.webhook_payloads.append(req)
            data = json.dumps({"received": True}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        max_tokens = req.get("max_tokens", 500)
        user_msg = (req.get("messages") or [{}])[-1].get("content", "")

        if max_tokens == 1:
            payload = {
                "choices": [{"message": {"content": "OK"}}],
                "usage": {"prompt_tokens": 5, "completion_tokens": 1, "total_tokens": 6},
            }
        elif "Veridian Cloud" in user_msg or "Junior Backend Engineer" in user_msg:
            structured = {
                "title": "Junior Backend Engineer",
                "company": "Veridian Cloud",
                "location": "India",
                "remote": "yes",
                "employment_type": "Full-time",
                "experience_min_years": 0,
                "fresher_accepted": "yes",
                "required_skills": ["Python", "FastAPI", "SQL"],
                "application_instructions": None,
                "summary": "Entry-level backend engineering role in Python and FastAPI open to freshers.",
            }
            payload = {
                "choices": [{"message": {"content": json.dumps(structured)}}],
                "usage": {"prompt_tokens": 5000, "completion_tokens": 3100, "total_tokens": 8100},
            }
        elif "Frontend Engineering Intern" in user_msg:
            structured = {
                "title": "Frontend Engineering Intern",
                "company": "Orbit Labs",
                "location": "Remote",
                "remote": "yes",
                "employment_type": "Internship",
                "experience_min_years": 0,
                "fresher_accepted": "yes",
                "required_skills": ["JavaScript", "React"],
                "application_instructions": None,
                "summary": "Remote frontend internship for students working with React.",
            }
            payload = {
                "choices": [{"message": {"content": json.dumps(structured)}}],
                "usage": {"prompt_tokens": 900, "completion_tokens": 550, "total_tokens": 1450},
            }
        elif "Growth Marketing Associate" in user_msg:
            structured = {
                "title": "Growth Marketing Associate",
                "company": "Peak Brand",
                "location": "Remote",
                "remote": "yes",
                "employment_type": "Full-time",
                "experience_min_years": 0,
                "fresher_accepted": "yes",
                "required_skills": ["SEO", "Email Campaigns"],
                "application_instructions": None,
                "summary": "Growth marketing associate managing SEO and lifecycle campaigns.",
            }
            payload = {
                "choices": [{"message": {"content": json.dumps(structured)}}],
                "usage": {"prompt_tokens": 400, "completion_tokens": 200, "total_tokens": 600},
            }
        elif "Sales Development Representative" in user_msg:
            structured = {
                "title": "Sales Development Representative",
                "company": "Apex Revenue",
                "location": "Bengaluru",
                "remote": "no",
                "employment_type": "Full-time",
                "experience_min_years": 0,
                "fresher_accepted": "yes",
                "required_skills": ["B2B Sales", "Outbound"],
                "application_instructions": None,
                "summary": "Outbound B2B enterprise sales representative role.",
            }
            payload = {
                "choices": [{"message": {"content": json.dumps(structured)}}],
                "usage": {"prompt_tokens": 400, "completion_tokens": 200, "total_tokens": 600},
            }
        else:
            structured = {
                "title": "unknown",
                "company": "unknown",
                "location": "unknown",
                "remote": "unknown",
                "employment_type": "unknown",
                "experience_min_years": None,
                "fresher_accepted": "unknown",
                "required_skills": [],
                "application_instructions": None,
                "summary": "This page appears to be a personal baking article, not a job listing.",
            }
            payload = {
                "choices": [{"message": {"content": json.dumps(structured)}}],
                "usage": {"prompt_tokens": 80, "completion_tokens": 50, "total_tokens": 130},
            }

        data = json.dumps(payload).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def wait_for_health(url: str, timeout: float = 15.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            r = httpx.get(url, timeout=2.0)
            if r.status_code == 200:
                return
        except Exception:
            pass
        time.sleep(0.3)
    raise RuntimeError(f"Backend did not become healthy at {url}")


def main() -> int:
    MockOpenAIAndWebhookHandler.webhook_payloads = []
    site_port = free_port()
    llm_port = free_port()
    api_port = free_port()

    site_srv = http.server.ThreadingHTTPServer(("127.0.0.1", site_port), MockSiteHandler)
    llm_srv = http.server.ThreadingHTTPServer(("127.0.0.1", llm_port), MockOpenAIAndWebhookHandler)
    threading.Thread(target=site_srv.serve_forever, daemon=True).start()
    threading.Thread(target=llm_srv.serve_forever, daemon=True).start()

    with tempfile.TemporaryDirectory() as tmp:
        db_path = os.path.join(tmp, "e2e.db")
        user_data_dir = os.path.join(tmp, "chrome_profile")
        screenshot_dir = ROOT / ".tmp"
        screenshot_dir.mkdir(exist_ok=True)

        env = os.environ.copy()
        env["PYTHONPATH"] = str(ROOT / "backend")
        env["VRITTHI_DB"] = db_path
        env["VRITTHI_TOKEN"] = "virtual-browser-test-token"
        env["ENCRYPTION_KEY"] = Fernet.generate_key().decode("utf-8")
        env["VRITTHI_ALLOW_LOCAL_WEBHOOKS"] = "true"

        api_proc = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(api_port)],
            cwd=str(ROOT),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
        )

        try:
            wait_for_health(f"http://127.0.0.1:{api_port}/v1/health")
            print(f"[E2E] FastAPI running on 127.0.0.1:{api_port}")

            with sync_playwright() as p:
                ctx = p.chromium.launch_persistent_context(
                    user_data_dir,
                    channel="chromium",
                    headless=True,
                    args=[
                        f"--disable-extensions-except={EXT_DIR}",
                        f"--load-extension={EXT_DIR}",
                    ],
                )

                ext_mgr = ctx.new_page()
                ext_mgr.goto("chrome://extensions", wait_until="domcontentloaded")
                ext_mgr.wait_for_timeout(800)
                ext_id = ext_mgr.evaluate(
                    """() => {
                        const mgr = document.querySelector('extensions-manager');
                        const list = mgr?.shadowRoot?.querySelector('extensions-item-list');
                        const item = list?.shadowRoot?.querySelector('extensions-item');
                        return item?.getAttribute('id') || '';
                    }"""
                )
                assert ext_id, "Extension failed to load into virtual Chromium!"
                print(f"[E2E] Loaded extension ID: {ext_id}")

                job_tab = ctx.new_page()
                job_tab.goto(f"http://127.0.0.1:{site_port}/job-jsonld.html", wait_until="load")

                popup = ctx.new_page()
                popup.goto(f"chrome-extension://{ext_id}/popup.html", wait_until="load")

                # Verify ultra-minimal UI: no 'Vritthi' naming in body, no #result card, gear+book capsule present
                body_text = popup.locator("body").inner_text()
                assert "Vritthi" not in body_text, "Popup body must not display Vritthi naming text"
                assert popup.locator("#result").count() == 0, "Popup must not show inline job cards"
                assert popup.locator("#settingsToggleBtn.gear-capsule svg").count() == 1
                assert popup.locator("#settingsDrawer").is_hidden()

                # 1. Open settings via Book+Gear capsule at bottom end, configure server/AI/email-link
                popup.click("#settingsToggleBtn")
                assert not popup.locator("#settingsDrawer").is_hidden()

                popup.fill("#server", f"http://127.0.0.1:{api_port}")
                popup.fill("#token", "virtual-browser-test-token")
                popup.fill("#reportDestination", f"http://127.0.0.1:{llm_port}/webhook")
                popup.uncheck("#srcRemotive")
                popup.uncheck("#srcHimalayas")
                popup.uncheck("#srcArbeitnow")
                popup.uncheck("#srcJobicy")
                popup.uncheck("#srcHackernews")
                popup.fill("#base", f"http://127.0.0.1:{llm_port}/v1")
                popup.fill("#model", "virtual-test-model")
                popup.fill("#apikey", "sk-virtual-placeholder-0000")
                popup.fill("#cap", "10000")
                popup.click("#save")

                popup.wait_for_function("() => document.getElementById('statusText').textContent === 'Connected'")
                assert popup.input_value("#apikey") == "", "API key input must clear immediately"
                stored = popup.evaluate("() => chrome.storage.local.get(null)")
                assert "apikey" not in stored and "api_key" not in stored

                # Collapse settings back to show clean ultra-minimal main view
                popup.click("#settingsToggleBtn")
                assert popup.locator("#settingsDrawer").is_hidden()
                print("[E2E] Setup & Book+Gear capsule toggle passed (API key not stored locally)")

                # Route chrome.tabs.query in test harness to target job_tab cleanly
                popup.evaluate(
                    """(targetPrefix) => {
                        const origQuery = chrome.tabs.query.bind(chrome.tabs);
                        chrome.tabs.query = async () => {
                            const tabs = await origQuery({});
                            const match = tabs.find((t) => (t.url || "").startsWith(targetPrefix));
                            return match ? [match] : tabs;
                        };
                    }""",
                    f"http://127.0.0.1:{site_port}/",
                )

                # 2. Capture JSON-LD Job page -> goes straight to Excel backend, popup shows only confirmation + 80% bar
                popup.click("#capture")
                popup.wait_for_function("() => document.getElementById('statusText').textContent === 'Usage high'")
                assert popup.locator("#barWrap.warn").count() == 1, "Usage bar must show amber warn at >=80%"
                assert "Saved listing, dates & HR details to Excel report" in popup.locator("#autoPill").inner_text()
                popup.screenshot(path=str(screenshot_dir / "virtual_popup_job_warn80.png"))
                print("[E2E] Captured JSON-LD job (stored for Excel) & verified 80% ultra-minimal Neo-Candy UI")

                # 3. Capture JS-rendered SPA page -> crosses 95% critical bar
                job_tab.goto(f"http://127.0.0.1:{site_port}/job-spa.html", wait_until="load")
                popup.click("#capture")
                popup.wait_for_function("() => document.getElementById('statusText').textContent === 'Almost exhausted'")
                assert popup.locator("#barWrap.bad").count() == 1
                print("[E2E] Captured JS-rendered SPA job & verified 95% critical bar")

                # 4. Non-listing page -> hits 100% cap -> HTTP 402 visible error
                job_tab.goto(f"http://127.0.0.1:{site_port}/blog.html", wait_until="load")
                popup.click("#capture")
                popup.wait_for_function("() => !document.getElementById('error').hidden")
                err_text = popup.locator("#error").inner_text()
                assert "cap" in err_text.lower() or "402" in err_text.lower()
                popup.screenshot(path=str(screenshot_dir / "virtual_popup_budget_402.png"))
                print("[E2E] Verified HTTP 402 budget hard stop visible")

                # 5. Raise cap, capture Marketing & Sales postings, and test Recents 24h + Category Filter
                popup.click("#settingsToggleBtn")
                popup.fill("#cap", "30000")
                popup.click("#save")
                popup.wait_for_function("() => document.getElementById('statusText').textContent === 'Connected'")
                popup.click("#settingsToggleBtn")

                for extra_path in ("/job-marketing.html", "/job-sales.html"):
                    job_tab.goto(f"http://127.0.0.1:{site_port}{extra_path}", wait_until="load")
                    popup.click("#capture")
                    popup.wait_for_function(
                        "() => !document.getElementById('capture').disabled && document.getElementById('autoPill').textContent.includes('Saved listing')"
                    )

                popup.click("#tabRecents")
                popup.wait_for_function("() => document.querySelectorAll('#recentsList .recent-item').length >= 4")
                recents_all_text = popup.locator("#recentsList").inner_text()
                for expected_title in (
                    "Junior Backend Engineer",
                    "Frontend Engineering Intern",
                    "Growth Marketing Associate",
                    "Sales Development Representative",
                ):
                    assert expected_title in recents_all_text, f"Missing recent job: {expected_title}"
                popup.screenshot(path=str(screenshot_dir / "virtual_popup_recents_light.png"))

                # Test category filtering across Backend, Frontend, Marketing (via select), and Sales (via chip)
                popup.click(".filter-chip[data-category='Backend']")
                popup.wait_for_function(
                    "() => document.querySelectorAll('#recentsList .recent-item').length === 1 && document.getElementById('recentsList').textContent.includes('Junior Backend Engineer')"
                )
                popup.click(".filter-chip[data-category='Frontend']")
                popup.wait_for_function(
                    "() => document.querySelectorAll('#recentsList .recent-item').length === 1 && document.getElementById('recentsList').textContent.includes('Frontend Engineering Intern')"
                )
                popup.select_option("#recentCategory", "Marketing")
                popup.wait_for_function(
                    "() => document.querySelectorAll('#recentsList .recent-item').length === 1 && document.getElementById('recentsList').textContent.includes('Growth Marketing Associate')"
                )
                popup.click(".filter-chip[data-category='Sales']")
                popup.wait_for_function(
                    "() => document.querySelectorAll('#recentsList .recent-item').length === 1 && document.getElementById('recentsList').textContent.includes('Sales Development Representative')"
                )
                print("[E2E] Verified Recents 24h tab + Backend/Frontend/Marketing/Sales category filters")

                # Return to Main tab and mail Excel report to webhook link
                popup.click("#tabMain")
                popup.click("#settingsToggleBtn")
                popup.click("#deliverNow")
                popup.wait_for_function("() => document.getElementById('autoPill').textContent.includes('webhook: sent')")
                popup.click("#settingsToggleBtn")

                # Verify the Excel file mailed in the webhook payload ACTUALLY contains Posted Date, Apply Date, HR Email, HR LinkedIn, Full Description!
                assert len(MockOpenAIAndWebhookHandler.webhook_payloads) >= 1
                mailed_xlsx = base64.b64decode(MockOpenAIAndWebhookHandler.webhook_payloads[-1]["excel_base64"])
                wb = load_workbook(io.BytesIO(mailed_xlsx))
                ws = wb["Job Opportunities"]
                rows = list(ws.iter_rows(values_only=True))
                headers = rows[0]
                assert "Date of Posting" in headers and "HR LinkedIn Profile" in headers and "HR Email" in headers
                job_row = next(r for r in rows[1:] if r[1] == "Junior Backend Engineer")
                assert job_row[3] == "2026-12-10"
                assert job_row[4] == "2026-12-30"
                assert job_row[6] == "https://www.linkedin.com/in/veridian-hr/"
                assert job_row[7] == "talent@veridian.example.org"
                assert "Python, FastAPI, and SQL" in job_row[15]
                print("[E2E] Verified mailed .xlsx contains Date of Posting, Apply by, HR Email, HR LinkedIn & Full Description")

                # 6. Test background.js Check Jobs & Mail + Excel (.xlsx) download + Dark Mode
                popup.click("#checkJobs")
                popup.wait_for_function("() => document.getElementById('autoPill').textContent.includes('Checked 0 job(s)')")
                popup.click("#downloadXlsx")
                popup.wait_for_function("() => document.getElementById('autoPill').textContent.includes('Downloaded vritthi_jobs_')")
                popup.emulate_media(color_scheme="dark")
                popup.screenshot(path=str(screenshot_dir / "virtual_popup_dark_candy.png"))
                print("[E2E] Verified MV3 background.js + Excel download + Dark Neo-Candy screenshot")

                ctx.close()
            print("[E2E] ALL VIRTUAL BROWSER CHECKS PASSED!")
            return 0
        finally:
            api_proc.terminate()
            api_proc.wait(timeout=5)
            site_srv.shutdown()
            llm_srv.shutdown()


if __name__ == "__main__":
    raise SystemExit(main())
