# Directive: Verify and Package Vritthi Chrome Extension

## Goal
Verify all deterministic core modules, connector fixtures, multi-profile isolation, approval-gated outreach, 10-sheet OOXML `.xlsx` + companion exports, MV3 permissions, icon assets, and package a clean distributable archive.

## Steps
1. Run `python execution/generate_icons.py` to regenerate PNG icons (`16`, `32`, `48`, `128`) under `extension/icons/`.
2. Run `node --test tests/*.test.js` to validate all unit, fixture, security, multi-profile isolation, and exporter assertions.
3. Run `python execution/package_extension.py` to verify manifest structure, verify every icon asset exists, and produce `.tmp/vritthi-extension-mv3.zip`.
