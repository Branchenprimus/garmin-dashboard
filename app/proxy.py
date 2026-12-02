"""Stateless Garmin fetch for the browser.

The browser keeps the key, the runs and the settings. Each request brings the key;
the server exchanges it for a token, reads Garmin and returns the result without
storing anything. Keys, tokens and Garmin response bodies are never logged.
"""

from __future__ import annotations

import logging
from datetime import date, timedelta

from app.garmin import SPORTS, GarminClient, GarminError, activity_from_item

_LOGGER = logging.getLogger(__name__)
MAX_PAGES = 500


def fetch_runs(client: GarminClient, *, page_size: int, since: date | None, today: date | None = None) -> dict:
    """All run, bike and swim activities (since=None) or those from `since` on, plus HR zones per sport."""
    end = (today or date.today()) + timedelta(days=1) if since else None
    runs: list[dict] = []
    fetched = 0
    for sport, (activity_type, _) in SPORTS.items():
        for page in range(MAX_PAGES):
            batch = client.search_activities(
                start=page * page_size, limit=page_size, start_date=since, end_date=end, activity_type=activity_type
            )
            fetched += len(batch)
            runs.extend(run for run in (activity_from_item(item, sport) for item in batch) if run)
            if len(batch) < page_size:
                break
        else:
            raise GarminError("Abbruch: zu viele Seiten in der Aktivitätssuche")
    try:
        zones = client.get_hr_zones()
    except GarminError as exc:  # zones are optional; the browser keeps the last ones
        _LOGGER.warning("Garmin HR zones not read: %s", exc)
        zones = None
    runs.sort(key=lambda r: r["start"])
    return {"runs": runs, "hr_zones": zones, "fetched": fetched, "full": since is None}
