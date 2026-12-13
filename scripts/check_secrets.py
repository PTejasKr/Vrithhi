"""Security gate: fails the build if .env files or real secret key strings appear in source or release zip."""

from __future__ import annotations

import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Patterns matching real API credentials (excluding test/example/placeholder tokens)
SECRET_REGEXES = [
    ("OpenAI / Anthropic / OpenRouter key", re.compile(r"\b(sk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_-]{20,})\b")),
    ("NVIDIA NIM key", re.compile(r"\b(nvapi-[A-Za-z0-9_-]{20,})\b")),
    ("Groq key", re.compile(r"\b(gsk_[A-Za-z0-9_-]{20,})\b")),
    ("Resend key", re.compile(r"\b(re_[A-Za-z0-9_-]{20,})\b")),
    ("Google / Gemini API key", re.compile(r"\b(AIza[0-9A-Za-z_\-]{30,})\b")),
    ("GitHub token", re.compile(r"\b((?:gh[psu]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}))\b")),
    ("AWS / Slack / Fly token", re.compile(r"\b((?:AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9\-]{15,}|fo1_[A-Za-z0-9_\-]{20,}))\b")),
    ("Private key block", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("Assigned Fernet / token secret", re.compile(r"(?m)^(?:ENCRYPTION_KEY|VRITTHI_TOKEN|RESEND_API_KEY)\s*=\s*(?!replace-with|[<\s]|$)[A-Za-z0-9_+/=-]{24,}")),
]

PLACEHOLDER_MARKERS = ("placeholder", "example", "test", "your-key", "replace-with", "dummy", "not-real", "0000")

RELEASE_PATHS = (
    "backend",
    "extension",
    "docs",
    "scripts",
    "README.md",
    "INSTALL.md",
    "TEST_REPORT.md",
    "docker-compose.yml",
    "fly.toml",
    "render.yaml",
    ".env.example",
    ".dockerignore",
    "Makefile",
)

REPO_EXTRA_PATHS = (
    "standalone",
    "tests",
    "workers",
    "execution",
    "directives",
    "task_list.md",
    ".gitignore",
)

IGNORED_DIRS = {".venv", ".tmp", ".git", "__pycache__", ".pytest_cache", "node_modules", "data", "standalone"}


def _is_placeholder(match_str: str) -> bool:
    low = match_str.lower()
    return any(marker in low for marker in PLACEHOLDER_MARKERS)


def scan_text(name: str, text: str) -> list[str]:
    findings: list[str] = []
    for label, pattern in SECRET_REGEXES:
        for m in pattern.finditer(text):
            token = m.group(0)
            if _is_placeholder(token):
                continue
            findings.append(f"{name}: potential {label} matched ({token[:12]}...)")
    return findings


def scan_workspace(root: str = ROOT, *, include_repo_extras: bool = False) -> list[str]:
    findings: list[str] = []
    paths = RELEASE_PATHS + (REPO_EXTRA_PATHS if include_repo_extras else ())
    ignored = IGNORED_DIRS - ({"standalone"} if include_repo_extras else set())
    for rel in paths:
        target = os.path.join(root, rel)
        if not os.path.exists(target):
            continue
        if os.path.isfile(target):
            if os.path.basename(target) == ".env":
                findings.append(f"{rel}: forbidden .env file in release path")
                continue
            with open(target, "r", encoding="utf-8", errors="ignore") as f:
                findings.extend(scan_text(rel, f.read()))
        else:
            for dirpath, dirnames, filenames in os.walk(target):
                dirnames[:] = [d for d in dirnames if d not in ignored]
                for fname in filenames:
                    full = os.path.join(dirpath, fname)
                    rel_path = os.path.relpath(full, root).replace("\\", "/")
                    if fname == ".env" or fname.startswith(".env.") and fname != ".env.example":
                        findings.append(f"{rel_path}: forbidden env file in workspace")
                        continue
                    if fname.endswith((".db", ".sqlite", ".pem", ".key")):
                        findings.append(f"{rel_path}: forbidden runtime/key file in release path")
                        continue
                    if fname.endswith((".png", ".jpg", ".ico", ".pyc", ".zip")):
                        continue
                    with open(full, "r", encoding="utf-8", errors="ignore") as f:
                        findings.extend(scan_text(rel_path, f.read()))
    return findings


def scan_zip(zip_path: str) -> list[str]:
    findings: list[str] = []
    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            base = os.path.basename(info.filename)
            if base == ".env" or base.endswith((".db", ".sqlite")):
                findings.append(f"{zip_path}!{info.filename}: forbidden runtime file inside archive")
                continue
            if base.endswith((".png", ".jpg", ".ico", ".pyc", ".zip")):
                continue
            text = zf.read(info.filename).decode("utf-8", errors="ignore")
            findings.extend(scan_text(f"{zip_path}!{info.filename}", text))
    return findings


def main() -> int:
    include_extras = "--all" in sys.argv[1:]
    findings = scan_workspace(include_repo_extras=include_extras)
    for arg in sys.argv[1:]:
        if arg != "--all" and os.path.isfile(arg) and arg.endswith(".zip"):
            findings.extend(scan_zip(arg))
    if findings:
        print("SECRET SCAN FAILED:", file=sys.stderr)
        for item in findings:
            print(f"  - {item}", file=sys.stderr)
        return 1
    print("Secret scan passed (0 leaks found).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
