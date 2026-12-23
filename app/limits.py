"""In-memory rate limits (one replica)."""

from __future__ import annotations

import threading
import time
from collections import deque
from dataclasses import dataclass, field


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
