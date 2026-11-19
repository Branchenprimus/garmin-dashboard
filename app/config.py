from __future__ import annotations

import logging
import os
import stat
from dataclasses import dataclass
from pathlib import Path

_LOGGER = logging.getLogger(__name__)

DEFAULT_KEY_FILE = "~/.config/garmin/connect-personal-api-key"


@dataclass(frozen=True)
class Settings:
    data_source: str = "demo"  # demo | garmin
    database_path: Path = Path("data/garmin.sqlite3")
    sync_enabled: bool = True
    sync_interval_seconds: int = 900
    sync_page_size: int = 100
    garmin_base_url: str = "https://personal.connectapi.garmin.com"
    api_key_file: Path = Path(DEFAULT_KEY_FILE)

    @classmethod
    def from_env(cls) -> Settings:
        env = os.environ
        return cls(
            data_source=env.get("DATA_SOURCE", "demo"),
            database_path=Path(env.get("DATABASE_PATH", "data/garmin.sqlite3")),
            sync_enabled=env.get("SYNC_ENABLED", "true").lower() not in {"0", "false", "no"},
            sync_interval_seconds=max(60, int(env.get("SYNC_INTERVAL_SECONDS", "900"))),
            sync_page_size=max(1, min(100, int(env.get("SYNC_PAGE_SIZE", "100")))),
            garmin_base_url=env.get("GARMIN_PERSONAL_API_BASE_URL", cls.garmin_base_url).rstrip("/"),
            api_key_file=Path(env.get("GARMIN_PERSONAL_API_KEY_FILE", DEFAULT_KEY_FILE)),
        )


def read_api_key(settings: Settings) -> str | None:
    """Return the Personal API key from the environment or the key file, never logging it."""
    key = os.environ.get("GARMIN_PERSONAL_API_KEY", "").strip()
    if key:
        return key
    path = settings.api_key_file.expanduser()
    try:
        mode = path.stat().st_mode
        key = path.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return None
    except OSError as exc:
        _LOGGER.warning("Garmin API key file is not readable (%s)", type(exc).__name__)
        return None
    # Only files the app user owns are actionable; mounted k8s secrets belong to root (mode 0444).
    if os.name == "posix" and stat.S_IMODE(mode) & 0o077 and path.stat().st_uid == os.getuid():
        _LOGGER.warning("Garmin API key file is readable by other users; use chmod 600")
    return key or None
