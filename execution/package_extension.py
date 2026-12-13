"""Validates extension manifest/assets and packages extension/ into .tmp/vritthi-extension-mv3.zip."""

import json
import os
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXT_DIR = os.path.join(ROOT, "extension")
TMP_DIR = os.path.join(ROOT, ".tmp")


def validate_manifest() -> dict:
    manifest_path = os.path.join(EXT_DIR, "manifest.json")
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    assert manifest.get("manifest_version") == 3, "Must use Manifest V3"
    perms = set(manifest.get("permissions", []))
    assert "cookies" not in perms, "Prohibited permission: cookies"
    assert "<all_urls>" not in manifest.get("host_permissions", []), "Prohibited broad permanent host_permissions"

    for sz, rel in manifest.get("icons", {}).items():
        full = os.path.join(EXT_DIR, rel)
        assert os.path.isfile(full), f"Missing icon for {sz}: {full}"

    sw = manifest.get("background", {}).get("service_worker")
    assert sw and os.path.isfile(os.path.join(EXT_DIR, sw)), f"Missing service worker: {sw}"
    return manifest


def package_zip() -> str:
    os.makedirs(TMP_DIR, exist_ok=True)
    zip_path = os.path.join(TMP_DIR, "vritthi-extension-mv3.zip")
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for dirpath, _, filenames in os.walk(EXT_DIR):
            for name in sorted(filenames):
                full = os.path.join(dirpath, name)
                arc = os.path.relpath(full, EXT_DIR)
                zf.write(full, arc)
    print(f"Packaged valid MV3 extension -> {zip_path}")
    return zip_path


if __name__ == "__main__":
    validate_manifest()
    package_zip()
