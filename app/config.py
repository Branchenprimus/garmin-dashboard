from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    """Server settings. The server keeps no data: the Garmin key comes with each request."""

    garmin_base_url: str = "https://personal.connectapi.garmin.com"
    page_size: int = 100

    @classmethod
    def from_env(cls) -> Settings:
        env = os.environ
        return cls(
            garmin_base_url=env.get("GARMIN_PERSONAL_API_BASE_URL", cls.garmin_base_url).rstrip("/"),
            page_size=max(1, min(100, int(env.get("SYNC_PAGE_SIZE", "100")))),
        )
