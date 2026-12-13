"""JSON Schema definition and strict validation for structured job extraction."""

from __future__ import annotations

import json
from typing import Any

import jsonschema

JOB_EXTRACTION_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "title",
        "company",
        "location",
        "remote",
        "employment_type",
        "experience_min_years",
        "fresher_accepted",
        "required_skills",
        "application_instructions",
        "summary",
    ],
    "properties": {
        "title": {"type": "string", "minLength": 1},
        "company": {"type": "string", "minLength": 1},
        "location": {"type": "string", "minLength": 1},
        "remote": {"type": "string", "enum": ["yes", "no", "hybrid", "unknown"]},
        "employment_type": {"type": "string", "minLength": 1},
        "experience_min_years": {"type": ["number", "null"]},
        "fresher_accepted": {"type": "string", "enum": ["yes", "no", "unknown"]},
        "required_skills": {"type": "array", "items": {"type": "string"}},
        "application_instructions": {"type": ["string", "null"]},
        "summary": {"type": "string", "minLength": 1},
    },
}


class InvalidStructuredOutput(ValueError):
    """Raised when LLM output is not valid JSON or fails JOB_EXTRACTION_SCHEMA."""


def parse_and_validate_job_json(raw_text: str) -> dict[str, Any]:
    if not raw_text or not isinstance(raw_text, str):
        raise InvalidStructuredOutput("Model returned an empty response.")
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()

    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start == -1 or end <= start:
        raise InvalidStructuredOutput("No JSON object found in model output.")

    try:
        parsed = json.loads(cleaned[start : end + 1])
    except json.JSONDecodeError as exc:
        raise InvalidStructuredOutput(f"Invalid JSON syntax: {exc}") from exc

    if not isinstance(parsed, dict):
        raise InvalidStructuredOutput("Model output must be a JSON object.")

    try:
        jsonschema.validate(instance=parsed, schema=JOB_EXTRACTION_SCHEMA)
    except jsonschema.ValidationError as exc:
        raise InvalidStructuredOutput(f"JSON schema validation failed: {exc.message}") from exc

    return parsed
