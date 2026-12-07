"""Invite gate: the app is public, but only people with a personal invite link get in.

An invite is a random token (``secrets.token_urlsafe(32)``, 256 bits). The server only knows
its SHA-256 hash, read from a file with one ``name:sha256hex`` line per person (a Kubernetes
Secret mounted as a volume, see tools/invite.py). Opening ``/?invite=<token>`` stores the token
in an HttpOnly cookie and redirects to the same page without it, so the token leaves the address
bar and the history. Every later request is checked against the file again, so deleting a line
locks that person out within seconds, without a restart.

Without INVITES_FILE the gate is off (local development, tests). With INVITES_FILE set but the
file missing or unreadable, nobody gets in (fail closed). Tokens are never logged; names are.
"""

from __future__ import annotations

import hashlib
import logging
import os
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path

COOKIE = "gd_invite"
COOKIE_MAX_AGE = 400 * 24 * 3600  # browsers cap cookie lifetimes at 400 days
_LOGGER = logging.getLogger(__name__)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.strip().encode()).hexdigest()


def parse(text: str) -> dict[str, str]:
    """hash -> name. Blank lines and # comments are skipped, malformed lines too (logged without content)."""
    invites: dict[str, str] = {}
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        name, sep, digest = line.rpartition(":")
        digest = digest.strip().lower()
        if not sep or not name.strip() or len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
            _LOGGER.warning("Invite file: line %d ignored (expected name:sha256hex)", number)
            continue
        invites[digest] = name.strip()
    return invites


class InviteStore:
    """Re-reads the file when it changes (checked at most every `ttl` seconds)."""

    def __init__(self, path: Path, *, ttl: float = 5.0, clock=time.monotonic) -> None:
        self._path = path
        self._ttl = ttl
        self._clock = clock
        self._lock = threading.Lock()
        self._checked = float("-inf")
        self._stamp: tuple[float, int] | None = None
        self._invites: dict[str, str] = {}

    def _refresh(self) -> None:
        now = self._clock()
        if now - self._checked < self._ttl:
            return
        self._checked = now
        try:
            stat = self._path.stat()
            stamp = (stat.st_mtime, stat.st_size)
            if stamp == self._stamp:
                return
            self._invites = parse(self._path.read_text(encoding="utf-8"))
            self._stamp = stamp
            _LOGGER.info("Invite file loaded: %d invites", len(self._invites))
        except OSError as exc:
            if self._stamp is not None or self._invites:
                _LOGGER.warning("Invite file not readable (%s): nobody gets in", type(exc).__name__)
            self._invites, self._stamp = {}, None

    def name(self, token: str | None) -> str | None:
        """The invited person's name, or None for an unknown, revoked or missing token."""
        if not token or len(token) > 200:
            return None
        with self._lock:
            self._refresh()
            return self._invites.get(token_hash(token))


@dataclass
class RateLimiter:
    """Sliding window per key, in memory (one replica)."""

    limit: int
    window: float
    clock: object = time.monotonic
    _hits: dict[str, deque] = field(default_factory=dict)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def _trim(self, key: str, now: float) -> deque:
        hits = self._hits.setdefault(key, deque())
        while hits and now - hits[0] >= self.window:
            hits.popleft()
        return hits

    def blocked(self, key: str) -> bool:
        with self._lock:
            hits = self._trim(key, self.clock())
            if not hits:
                self._hits.pop(key, None)
            return len(hits) >= self.limit

    def hit(self, key: str) -> bool:
        """Count one hit; True if the key is now over the limit."""
        with self._lock:
            now = self.clock()
            hits = self._trim(key, now)
            hits.append(now)
            if len(self._hits) > 10_000:  # keep memory bounded under a flood of addresses
                for stale in [k for k, v in self._hits.items() if not v or now - v[-1] >= self.window][:5_000]:
                    self._hits.pop(stale, None)
            return len(hits) > self.limit


def store_from_env() -> InviteStore | None:
    path = os.environ.get("INVITES_FILE", "").strip()
    return InviteStore(Path(path)) if path else None
