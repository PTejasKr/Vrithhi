"""Authentication, strict CORS, SSRF validation, rate limiting, and log redaction helpers."""

from __future__ import annotations

import hmac
import ipaddress
import os
import re
import socket
import time
from collections import defaultdict, deque
from urllib.parse import urlparse

from fastapi import Header, HTTPException, Request

PLACEHOLDER_TOKENS = {"replace-with-a-long-random-string"}

SECRET_PATTERNS = re.compile(
    r"("
    r"Bearer\s+[A-Za-z0-9._\-+/=]{8,}"
    r"|(?:sk|nvapi|gsk|re|sk-ant|sk-or|xox[baprs]|fo1)[-_][A-Za-z0-9._\-]{8,}"
    r"|AIza[0-9A-Za-z_\-]{30,}"
    r"|gh[psu]_[A-Za-z0-9]{20,}"
    r"|github_pat_[A-Za-z0-9_]{20,}"
    r"|AKIA[0-9A-Z]{16}"
    r"|-----BEGIN [A-Z ]*PRIVATE KEY-----"
    r")",
    re.IGNORECASE,
)

BLOCKED_METADATA_HOSTS = {
    "169.254.169.254",
    "metadata.google.internal",
    "metadata.goog",
    "100.100.100.200",
}

_MAX_RATE_LIMIT_KEYS = 4096
_EMAIL_RE = re.compile(r"^[^@\s\r\n]+@[^@\s\r\n]+\.[^@\s\r\n]+$")


def is_cloud_deployment() -> bool:
    return bool(
        os.environ.get("FLY_APP_NAME")
        or os.environ.get("RENDER")
        or os.environ.get("VRITTHI_BLOCK_LOCAL_OUTBOUND", "").lower() == "true"
    )


def is_valid_email(value: str) -> bool:
    clean = (value or "").strip()
    return bool(clean and len(clean) <= 254 and _EMAIL_RE.match(clean))


def sanitize_header_value(value: str | None, max_len: int = 256) -> str | None:
    if not value:
        return None
    clean = re.sub(r"[\r\n\x00]+", "", str(value)).strip()
    return clean[:max_len] if clean else None


def validate_report_destination(value: str | None) -> str | None:
    """Validates optional email address or safe outbound HTTP(S) webhook URL."""
    if value is None or not str(value).strip():
        return None
    clean = str(value).strip()
    if any(ch in clean for ch in ("\r", "\n", "\x00")):
        raise ValueError("Destination contains invalid control characters.")
    if "@" in clean and not clean.startswith(("http://", "https://")):
        if not is_valid_email(clean):
            raise ValueError("Destination email address is malformed.")
        return clean
    allow_local = (
        not is_cloud_deployment()
        and os.environ.get("VRITTHI_ALLOW_LOCAL_WEBHOOKS", "").lower() == "true"
    )
    return validate_outbound_url(clean, allow_private_loopback=allow_local, resolve_dns=False)


def redact_secrets(value: str) -> str:
    """Masks bearer tokens and common provider/cloud API key prefixes in logs or messages."""
    if not value:
        return ""
    return SECRET_PATTERNS.sub("[REDACTED_SECRET]", str(value))


def _is_forbidden_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address, *, allow_loopback: bool) -> bool:
    # Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1) so they cannot bypass v4 checks
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped

    # Always block Fly 6PN internal network (fdaa::/16) and CGNAT / link-local / multicast / reserved
    if isinstance(ip, ipaddress.IPv6Address) and ip in ipaddress.ip_network("fdaa::/16"):
        return True
    if ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
        return True
    if ip.is_loopback:
        return not allow_loopback
    if ip.is_private:
        return not allow_loopback
    return False


def validate_outbound_url(
    raw_url: str,
    *,
    allow_private_loopback: bool = False,
    resolve_dns: bool = True,
) -> str:
    """
    Validates an outbound HTTP(S) URL against SSRF targets (cloud metadata, Fly 6PN,
    link-local, and private/loopback networks unless explicitly permitted for local dev).
    """
    clean = (raw_url or "").strip()
    if any(ch in clean for ch in ("\r", "\n", "\x00")):
        raise ValueError("URL contains invalid control characters.")

    parsed = urlparse(clean)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("URL must use http:// or https:// with a valid hostname.")
    if parsed.username or parsed.password:
        raise ValueError("URL must not embed userinfo credentials.")

    host = parsed.hostname.lower().rstrip(".")
    if host in BLOCKED_METADATA_HOSTS or host.endswith((".internal", ".flycast", ".local")):
        raise ValueError("Blocked internal or metadata hostname.")

    # Direct IP literal check (catches IPv4, IPv6, and integer/mapped forms accepted by ipaddress)
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        ip = None

    if ip is not None:
        if _is_forbidden_ip(ip, allow_loopback=allow_private_loopback):
            raise ValueError("Blocked private, loopback, or metadata IP address.")
        return clean

    if host == "localhost" and not allow_private_loopback:
        raise ValueError("Blocked localhost target.")

    if resolve_dns:
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        try:
            infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        except OSError as exc:
            raise ValueError(f"Could not resolve hostname: {host}") from exc
        if not infos:
            raise ValueError(f"Hostname resolved to no addresses: {host}")
        for info in infos:
            addr = info[4][0].split("%", 1)[0]
            try:
                resolved_ip = ipaddress.ip_address(addr)
            except ValueError:
                continue
            if _is_forbidden_ip(resolved_ip, allow_loopback=allow_private_loopback):
                raise ValueError("Blocked DNS resolution to private, loopback, or metadata IP.")

    return clean


def verify_access_token(x_vritthi_token: str = Header(default="")) -> None:
    expected = os.environ.get("VRITTHI_TOKEN", "").strip()
    if not expected or expected in PLACEHOLDER_TOKENS or not x_vritthi_token:
        raise HTTPException(status_code=401, detail="invalid access token")
    if not hmac.compare_digest(x_vritthi_token.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(status_code=401, detail="invalid access token")


def get_cors_config() -> dict[str, object]:
    """Builds strict CORS settings allowing configured origins + Chrome MV3 extensions."""
    raw = os.environ.get("CORS_ORIGINS", "http://localhost:8000,http://127.0.0.1:8000")
    origins = [o.strip() for o in raw.split(",") if o.strip()]
    allow_ext = os.environ.get("CORS_ALLOW_CHROME_EXTENSIONS", "true").lower() == "true"
    origin_regex = r"^chrome-extension://[a-p]{32}$" if allow_ext else None
    return {
        "allow_origins": origins,
        "allow_origin_regex": origin_regex,
        "allow_credentials": False,
        "allow_methods": ["GET", "POST", "OPTIONS"],
        "allow_headers": ["Content-Type", "X-Vritthi-Token"],
    }


class SlidingWindowRateLimiter:
    """Bounded in-memory per-IP sliding-window rate limiter for API routes."""

    def __init__(self, max_per_minute: int | None = None) -> None:
        self._override = max_per_minute
        self._buckets: dict[str, deque[float]] = defaultdict(deque)

    def limit_per_minute(self) -> int:
        if self._override is not None:
            return self._override
        try:
            return max(0, int(os.environ.get("RATE_LIMIT_PER_MIN", "60")))
        except ValueError:
            return 60

    def reset(self) -> None:
        self._buckets.clear()

    def _prune(self, cutoff: float) -> None:
        stale = [k for k, dq in self._buckets.items() if not dq or dq[-1] < cutoff]
        for k in stale:
            del self._buckets[k]
        while len(self._buckets) >= _MAX_RATE_LIMIT_KEYS:
            oldest_key = next(iter(self._buckets))
            del self._buckets[oldest_key]

    def check(self, key: str) -> None:
        limit = self.limit_per_minute()
        if limit <= 0:
            return
        now = time.monotonic()
        cutoff = now - 60.0
        if key not in self._buckets and len(self._buckets) >= _MAX_RATE_LIMIT_KEYS:
            self._prune(cutoff)
        bucket = self._buckets[key]
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= limit:
            retry_after = max(1, int(60 - (now - bucket[0])))
            raise HTTPException(
                status_code=429,
                detail=f"Rate limit exceeded ({limit} requests/min). Retry in {retry_after}s.",
                headers={"Retry-After": str(retry_after)},
            )
        bucket.append(now)


rate_limiter = SlidingWindowRateLimiter()


def enforce_rate_limit(request: Request) -> None:
    if os.environ.get("FLY_APP_NAME"):
        client_host = request.headers.get("fly-client-ip") or (request.client.host if request.client else "unknown")
    else:
        client_host = request.client.host if request.client else "unknown"
    rate_limiter.check(client_host)
