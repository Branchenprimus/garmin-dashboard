"""Who is signed in: verifies the token Cloudflare Access adds to every request.

Cloudflare decides who gets in (Google login plus the email list of the app's own Access policy).
The app still checks the token's signature, issuer, audience and expiry itself, because inside the
home network it is reachable without going through Cloudflare. Anything unclear means: nobody.
"""

from __future__ import annotations

import logging
import os
import re
import threading
import time

import httpx
import jwt

HEADER = "Cf-Access-Jwt-Assertion"
_LOGGER = logging.getLogger(__name__)
_TEAM = re.compile(r"^https://[a-z0-9-]+\.cloudflareaccess\.com$")


class AccessVerifier:
    """`email(token)` -> the signed-in person's address in lower case, or None."""

    REFRESH = 3600.0  # Cloudflare rotates the keys every few weeks, the old one stays valid for days
    RETRY = 30.0  # unknown key id or failed download: ask again at most this often

    def __init__(self, team: str, audience: str, *, transport: httpx.BaseTransport | None = None, clock=time.monotonic) -> None:
        team = team.strip().rstrip("/")
        if not _TEAM.match(team) or not audience.strip():
            raise RuntimeError("ACCESS_TEAM_DOMAIN must be https://<team>.cloudflareaccess.com and ACCESS_AUD must be set")
        self._issuer = team
        self._audience = audience.strip()
        self._transport = transport
        self._clock = clock
        self._lock = threading.Lock()
        self._keys: dict[str, object] = {}
        self._loaded = float("-inf")
        self._tried = float("-inf")

    def _load(self) -> None:
        self._tried = self._clock()
        try:
            with httpx.Client(transport=self._transport, timeout=10) as client:
                response = client.get(f"{self._issuer}/cdn-cgi/access/certs")
                response.raise_for_status()
                keys = {k["kid"]: jwt.PyJWK(k, algorithm="RS256").key for k in response.json()["keys"]}
        except (httpx.HTTPError, ValueError, KeyError, TypeError, jwt.PyJWTError) as exc:
            _LOGGER.warning("Access keys not loaded: %s", type(exc).__name__)  # the known keys stay in use
            return
        self._keys = keys
        self._loaded = self._tried

    def _key(self, kid: str):
        with self._lock:
            now = self._clock()
            stale = now - self._loaded >= self.REFRESH
            if (stale or kid not in self._keys) and now - self._tried >= self.RETRY:
                self._load()
            return self._keys.get(kid)

    def email(self, token: str | None) -> str | None:
        if not token or len(token) > 8192:
            return None
        try:
            key = self._key(str(jwt.get_unverified_header(token).get("kid")))
            if key is None:
                return None
            claims = jwt.decode(
                token, key, algorithms=["RS256"], audience=self._audience, issuer=self._issuer,
                leeway=30, options={"require": ["exp", "iat", "aud", "iss"]},
            )
        except jwt.PyJWTError as exc:
            _LOGGER.info("Access token rejected: %s", type(exc).__name__)
            return None
        email = claims.get("email")
        email = email.strip().lower() if isinstance(email, str) else ""
        return email if "@" in email else None


def verifier_from_env() -> AccessVerifier | None:
    """None without any configuration (local development); half a configuration stops the start."""
    team, audience = os.environ.get("ACCESS_TEAM_DOMAIN", "").strip(), os.environ.get("ACCESS_AUD", "").strip()
    return AccessVerifier(team, audience) if team or audience else None
