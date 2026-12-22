"""Phase 1 tests: SQLite persistence, Fernet encryption, key rotation, rate limiting, secret redaction."""

import os
import sqlite3
import tempfile
from cryptography.fernet import Fernet, InvalidToken
import pytest
from fastapi import HTTPException

from app import security, store
from scripts.rotate_key import rotate_database_key


@pytest.fixture
def isolated_db(monkeypatch):
    key = Fernet.generate_key().decode("utf-8")
    with tempfile.TemporaryDirectory() as tmp:
        db_path = os.path.join(tmp, "vritthi_test.db")
        monkeypatch.setenv("VRITTHI_DB", db_path)
        monkeypatch.setenv("ENCRYPTION_KEY", key)
        monkeypatch.setenv("VRITTHI_TOKEN", "secret-access-token-123")
        store.init_db()
        yield db_path, key


def test_encrypted_api_key_round_trip_never_stores_plaintext(isolated_db):
    db_path, _ = isolated_db
    secret_key = "nvapi-example-not-real-987654321"
    store.save_provider(
        base_url="https://integrate.api.nvidia.com/v1/chat/completions",
        chat_model="meta/llama-3.1-70b-instruct",
        api_key=secret_key,
        monthly_token_cap=100000,
        alert_email="user@example.com",
    )

    provider = store.get_provider()
    assert provider is not None
    assert provider["base_url"] == "https://integrate.api.nvidia.com/v1"
    assert secret_key.encode("utf-8") not in provider["api_key_enc"]
    assert store.get_api_key(provider) == secret_key

    # Raw DB file does not contain plaintext API key
    with open(db_path, "rb") as f:
        raw_bytes = f.read()
    assert secret_key.encode("utf-8") not in raw_bytes


def test_startup_refuses_on_encryption_key_mismatch_and_rotation_preserves_data(isolated_db, monkeypatch):
    db_path, old_key = isolated_db
    secret_key = "sk-test-key-must-survive-rotation"
    store.save_provider("https://api.openai.com/v1", "gpt-4o-mini", secret_key, 50000)

    wrong_key = Fernet.generate_key().decode("utf-8")
    monkeypatch.setenv("ENCRYPTION_KEY", wrong_key)
    with pytest.raises(store.EncryptionKeyMismatchError):
        store.init_db()

    # Wrong old key must abort cleanly without altering DB
    with pytest.raises(InvalidToken):
        rotate_database_key(db_path, wrong_key, Fernet.generate_key().decode("utf-8"))

    # Rotate cleanly from old_key -> new_key
    new_key = Fernet.generate_key().decode("utf-8")
    updated = rotate_database_key(db_path, old_key, new_key)
    assert updated == 1

    monkeypatch.setenv("ENCRYPTION_KEY", new_key)
    store.init_db()
    assert store.get_api_key(store.get_provider()) == secret_key


def test_secret_redaction_and_rate_limiter():
    masked = security.redact_secrets("Authorization: Bearer sk-abc1234567890 failed with nvapi-xyz987654321")
    assert "sk-abc1234567890" not in masked
    assert "nvapi-xyz987654321" not in masked

    limiter = security.SlidingWindowRateLimiter(max_per_minute=2)
    limiter.check("127.0.0.1")
    limiter.check("127.0.0.1")
    with pytest.raises(HTTPException) as exc:
        limiter.check("127.0.0.1")
    assert exc.value.status_code == 429
    assert "Retry-After" in exc.value.headers


def test_access_token_verification(monkeypatch):
    monkeypatch.setenv("VRITTHI_TOKEN", "correct-token")
    security.verify_access_token("correct-token")
    with pytest.raises(HTTPException) as exc:
        security.verify_access_token("wrong-token")
    assert exc.value.status_code == 401


def test_secret_scanner_detects_leaked_keys_and_env_in_zip(tmp_path):
    import sys
    import zipfile
    root_scripts = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "scripts"))
    sys.path.insert(0, root_scripts)
    import check_secrets

    # Should detect real-looking keys (constructed dynamically so source tree stays secret-free)
    fake_leaked_key = "sk-" + "live9876543210abcdefABCDEF123456"
    leaks = check_secrets.scan_text("bad.py", f'KEY = "{fake_leaked_key}"')
    assert len(leaks) >= 1

    # Should detect .env inside a zip
    zpath = tmp_path / "leak.zip"
    with zipfile.ZipFile(zpath, "w") as zf:
        zf.writestr("vritthi/.env", "VRITTHI_TOKEN=real_secret_token_value_1234567890")
    zip_leaks = check_secrets.scan_zip(str(zpath))
    assert any(".env" in item for item in zip_leaks)


def test_ssrf_url_validation_and_placeholder_token_rejection(monkeypatch):
    # Placeholder VRITTHI_TOKEN must always be rejected
    monkeypatch.setenv("VRITTHI_TOKEN", "replace-with-a-long-random-string")
    with pytest.raises(HTTPException) as exc:
        security.verify_access_token("replace-with-a-long-random-string")
    assert exc.value.status_code == 401

    # SSRF targets must be blocked
    blocked = [
        "http://169.254.169.254/latest/meta-data/",
        "http://metadata.google.internal/computeMetadata/v1/",
        "http://127.0.0.1:8000/v1/usage",
        "http://[::1]:8000/v1/usage",
        "http://[::ffff:127.0.0.1]/secret",
        "http://[fdaa:0:1::1]/internal",
        "http://10.0.0.5/admin",
        "http://app.internal/metrics",
        "https://user:pass@example.com/hook",
        "javascript:alert(1)",
    ]
    for bad_url in blocked:
        with pytest.raises(ValueError):
            security.validate_outbound_url(bad_url, allow_private_loopback=False, resolve_dns=False)

    # Public HTTPS passes static validation
    assert (
        security.validate_outbound_url("https://hooks.example.com/vritthi", allow_private_loopback=False, resolve_dns=False)
        == "https://hooks.example.com/vritthi"
    )


def test_excel_formula_injection_and_connector_slug_sanitization():
    import io
    from openpyxl import load_workbook
    from app import connectors, excel_report

    xlsx = excel_report.build_excel_workbook([
        {
            "id": 1,
            "title": "=CMD|' /C calc'!A0",
            "company": "@SUM(1+1)",
            "full_text": "+HYPERLINK(\"http://evil.example\")",
            "url": "https://example.org/job/1",
            "apply_url": "https://example.org/job/1",
        }
    ])
    wb = load_workbook(io.BytesIO(xlsx))
    ws = wb["Job Opportunities"]
    assert ws.cell(row=2, column=2).value == "'=CMD|' /C calc'!A0"
    assert ws.cell(row=2, column=3).value == "'@SUM(1+1)"
    assert ws.cell(row=2, column=16).value.startswith("'+HYPERLINK")

    with pytest.raises(ValueError):
        connectors._safe_board_slug("../../admin")
    with pytest.raises(ValueError):
        connectors._safe_board_slug("acme?foo=bar")
    assert connectors._safe_board_slug("acme-corp") == "acme-corp"
    assert connectors._safe_http_url("javascript:alert(1)", "https://fallback.example") == "https://fallback.example"


def test_rate_limit_applies_before_auth_failure_and_sets_security_headers(monkeypatch):
    from fastapi.testclient import TestClient
    from app import main

    key = Fernet.generate_key().decode("utf-8")
    with tempfile.TemporaryDirectory() as tmp:
        monkeypatch.setenv("VRITTHI_DB", os.path.join(tmp, "rl_test.db"))
        monkeypatch.setenv("ENCRYPTION_KEY", key)
        monkeypatch.setenv("VRITTHI_TOKEN", "strong-random-token-value")
        monkeypatch.setenv("RATE_LIMIT_PER_MIN", "2")
        security.rate_limiter.reset()
        with TestClient(main.app) as client:
            r1 = client.get("/v1/usage", headers={"X-Vritthi-Token": "wrong-1"})
            assert r1.status_code == 401
            assert r1.headers.get("x-content-type-options") == "nosniff"
            assert r1.headers.get("x-frame-options") == "DENY"
            r2 = client.get("/v1/usage", headers={"X-Vritthi-Token": "wrong-2"})
            assert r2.status_code == 401
            r3 = client.get("/v1/usage", headers={"X-Vritthi-Token": "wrong-3"})
            assert r3.status_code == 429


def test_save_provider_preserves_existing_key_on_blank_update_and_validates_destination(isolated_db):
    from fastapi.testclient import TestClient
    from app import main

    secret_key = "sk-test-preserved-key-999999"
    store.save_provider("https://api.openai.com/v1", "gpt-4o-mini", secret_key, monthly_token_cap=1000)
    assert store.has_saved_api_key(store.get_provider()) is True

    # Updating cap on same base_url with blank api_key preserves the encrypted key
    store.save_provider("https://api.openai.com/v1", "gpt-4o", "", monthly_token_cap=5000)
    prov = store.get_provider()
    assert prov["monthly_token_cap"] == 5000
    assert store.get_api_key(prov) == secret_key

    # Switching base_url with blank api_key clears it (e.g. local Ollama)
    store.save_provider("http://localhost:11434/v1", "llama3.2", "", monthly_token_cap=0)
    assert store.has_saved_api_key(store.get_provider()) is False

    security.rate_limiter.reset()
    with TestClient(main.app) as client:
        headers = {"X-Vritthi-Token": "secret-access-token-123"}
        bad_dest = client.post(
            "/v1/settings/delivery",
            headers=headers,
            json={"report_destination": "not-an-email-or-url", "discovery_config": {}},
        )
        assert bad_dest.status_code == 422


