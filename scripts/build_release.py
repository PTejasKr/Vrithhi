"""Reproducible release packager producing extension zip, release zip, and SHA256SUMS.txt."""

from __future__ import annotations

import hashlib
import json
import os
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
sys.path.insert(0, os.path.join(ROOT, "backend"))

from check_secrets import IGNORED_DIRS, RELEASE_PATHS, scan_workspace, scan_zip  # noqa: E402

FIXED_ZIP_TIMESTAMP = (2026, 12, 13, 0, 0, 0)
RELEASE_VERSION = "0.4.0"


def generate_openapi_spec() -> str:
    os.environ.setdefault("VRITTHI_TOKEN", "openapi-export-placeholder")
    os.environ.setdefault("ENCRYPTION_KEY", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
    from app.main import app  # noqa: E402

    os.makedirs(os.path.join(ROOT, "docs"), exist_ok=True)
    out_path = os.path.join(ROOT, "docs", "openapi.json")
    with open(out_path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(app.openapi(), f, indent=2, sort_keys=True)
        f.write("\n")
    return out_path


def _add_deterministic_file(zf: zipfile.ZipFile, full_path: str, arcname: str) -> None:
    info = zipfile.ZipInfo(arcname.replace("\\", "/"), date_time=FIXED_ZIP_TIMESTAMP)
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = 0o644 << 16
    with open(full_path, "rb") as f:
        zf.writestr(info, f.read())


def _collect_release_files() -> list[tuple[str, str]]:
    items: list[tuple[str, str]] = []
    for rel in sorted(RELEASE_PATHS):
        target = os.path.join(ROOT, rel)
        if not os.path.exists(target):
            continue
        if os.path.isfile(target):
            items.append((target, f"vritthi/{rel}"))
        else:
            for dirpath, dirnames, filenames in os.walk(target):
                dirnames[:] = sorted(d for d in dirnames if d not in IGNORED_DIRS)
                for fname in sorted(filenames):
                    if fname in {".env"} or fname.endswith((".pyc", ".db", ".sqlite")):
                        continue
                    full = os.path.join(dirpath, fname)
                    rel_item = os.path.relpath(full, ROOT).replace("\\", "/")
                    items.append((full, f"vritthi/{rel_item}"))
    return sorted(items, key=lambda pair: pair[1])


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def build_all() -> tuple[str, str, str]:
    generate_openapi_spec()

    findings = scan_workspace(ROOT)
    if findings:
        raise RuntimeError("Aborting release build due to secret scan findings:\n" + "\n".join(findings))

    tmp_dir = os.path.join(ROOT, ".tmp")
    os.makedirs(tmp_dir, exist_ok=True)

    # 1. Chrome extension standalone zip (loadable/distributable)
    ext_zip = os.path.join(tmp_dir, f"vritthi-extension-v{RELEASE_VERSION}.zip")
    ext_dir = os.path.join(ROOT, "extension")
    with zipfile.ZipFile(ext_zip, "w") as zf:
        for dirpath, dirnames, filenames in os.walk(ext_dir):
            dirnames[:] = sorted(d for d in dirnames if d not in IGNORED_DIRS)
            for fname in sorted(filenames):
                full = os.path.join(dirpath, fname)
                arc = os.path.relpath(full, ext_dir)
                _add_deterministic_file(zf, full, arc)

    # 2. Full reproducible release zip (backend, extension, docs, compose, fly.toml, checksums)
    release_files = _collect_release_files()
    checksum_lines = [f"{sha256_file(full)}  {arc}" for full, arc in release_files]
    checksum_file = os.path.join(tmp_dir, "SHA256SUMS.txt")
    with open(checksum_file, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(checksum_lines) + "\n")

    rel_zip = os.path.join(tmp_dir, f"vritthi-release-v{RELEASE_VERSION}.zip")
    with zipfile.ZipFile(rel_zip, "w") as zf:
        for full, arc in release_files:
            _add_deterministic_file(zf, full, arc)
        _add_deterministic_file(zf, checksum_file, "vritthi/SHA256SUMS.txt")

    # Re-scan both archives
    zip_findings = scan_zip(ext_zip) + scan_zip(rel_zip)
    if zip_findings:
        raise RuntimeError("Secret scan failed on archive:\n" + "\n".join(zip_findings))

    # Write final archive checksums into SHA256SUMS.txt as well
    with open(checksum_file, "a", encoding="utf-8", newline="\n") as f:
        f.write(f"{sha256_file(ext_zip)}  {os.path.basename(ext_zip)}\n")
        f.write(f"{sha256_file(rel_zip)}  {os.path.basename(rel_zip)}\n")

    print(f"Built extension zip: {ext_zip}")
    print(f"Built release zip:   {rel_zip}")
    print(f"Checksums file:      {checksum_file}")
    return ext_zip, rel_zip, checksum_file


if __name__ == "__main__":
    build_all()
