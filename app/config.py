from __future__ import annotations

import os
import re
from dataclasses import dataclass

# An origin the browser may fetch body data from (Körper tab): scheme, host, optional port.
_ORIGIN = re.compile(r"^https?://[a-z0-9.-]+(:\d{1,5})?$")


def parse_origins(raw: str) -> tuple[str, ...]:
    """BODY_SOURCE_ORIGINS ("https://a.example, https://b.example") -> valid origins only."""
    out = []
    for part in raw.replace(",", " ").split():
        origin = part.strip().rstrip("/").lower()
        if _ORIGIN.match(origin) and origin not in out:
            out.append(origin)
    return tuple(out)


@dataclass(frozen=True)
class Settings:
    """Server settings. The server keeps no data: the Garmin key comes with each request."""

    garmin_base_url: str = "https://personal.connectapi.garmin.com"
    page_size: int = 100
    # Health receivers the browser may read body data from (CSP connect-src); empty = none.
    body_origins: tuple[str, ...] = ()

    @classmethod
    def from_env(cls) -> Settings:
        env = os.environ
        return cls(
            garmin_base_url=env.get("GARMIN_PERSONAL_API_BASE_URL", cls.garmin_base_url).rstrip("/"),
            page_size=max(1, min(100, int(env.get("SYNC_PAGE_SIZE", "100")))),
            body_origins=parse_origins(env.get("BODY_SOURCE_ORIGINS", "")),
        )
