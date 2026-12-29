"""Stateless Garmin fetch for the browser.

The browser keeps the key, the runs and the settings. Each request brings the key;
the server exchanges it for a token, reads Garmin and returns the result without
storing anything. Keys, tokens and Garmin response bodies are never logged.
"""

from __future__ import annotations

import logging
from datetime import date, timedelta

from app.garmin import (
    MULTISPORT_TYPE, SPORTS, ZONE_TIME_FIELDS, GarminClient, GarminError, GarminRateLimited, activity_from_item,
    child_ids, device_fields, item_from_detail,
)

_LOGGER = logging.getLogger(__name__)
MAX_PAGES = 500


def fetch_runs(client: GarminClient, *, page_size: int, since: date | None, today: date | None = None) -> dict:
    """All run, bike and swim activities (since=None) or those from `since` on, plus HR zones per sport
    and the name of the watch that recorded the newest activity."""
    end = (today or date.today()) + timedelta(days=1) if since else None
    runs: list[dict] = []
    fetched = 0
    newest: tuple[str, object] | None = None  # (start, deviceId) of the newest activity seen
    newest_item: dict | None = None
    for sport, (activity_type, _) in SPORTS.items():
        for page in range(MAX_PAGES):
            batch = client.search_activities(
                start=page * page_size, limit=page_size, start_date=since, end_date=end, activity_type=activity_type
            )
            fetched += len(batch)
            for item in batch:
                start = item.get("startTimeLocal")
                if isinstance(start, str) and item.get("deviceId") is not None and (newest is None or start > newest[0]):
                    newest = (start, item.get("deviceId"))
                if isinstance(start, str) and (newest_item is None or start > str(newest_item.get("startTimeLocal"))):
                    newest_item = item
            runs.extend(run for run in (activity_from_item(item, sport) for item in batch) if run)
            if len(batch) < page_size:
                break
        else:
            raise GarminError("Abbruch: zu viele Seiten in der Aktivitätssuche")
    fetched += _multisport_parts(client, runs, page_size=page_size, since=since, end=end)
    try:
        zones = client.get_hr_zones()
    except GarminError as exc:  # zones are optional; the browser keeps the last ones
        _LOGGER.warning("Garmin HR zones not read: %s", exc)
        zones = None
    try:
        device = client.get_device_name(newest[1] if newest else None)
    except GarminError as exc:  # the name is only for the status pill
        _LOGGER.warning("Garmin device name not read: %s", exc)
        device = None
    if device is None and newest_item is not None:
        # Diagnosis without values: which device fields does an activity carry?
        _LOGGER.warning("Garmin activity device fields: %s", device_fields(newest_item))
    if runs and not any("zone_s" in r for r in runs):
        # Diagnosis without values: does the activity search carry zone times at all?
        _LOGGER.warning("Garmin activity search: no HR zone times (%s missing in %d activities)", ZONE_TIME_FIELDS[0], len(runs))
    runs.sort(key=lambda r: r["start"])
    return {"runs": runs, "hr_zones": zones, "device": device, "fetched": fetched, "full": since is None}


def _multisport_parts(client: GarminClient, runs: list[dict], *, page_size: int, since: date | None, end: date | None) -> int:
    """Races recorded as one multisport activity: their swim, bike and run parts join `runs` as
    activities of their own (transitions are left out). A part already in `runs` (Garmin may list
    parts in the sport searches too) is not added twice. Optional: a failure only logs (status and
    field names, never values) and the sync goes on without the races."""
    seen = {r["id"] for r in runs}
    fetched = 0
    try:
        parents: list[dict] = []
        for page in range(MAX_PAGES):
            batch = client.search_activities(
                start=page * page_size, limit=page_size, start_date=since, end_date=end, activity_type=MULTISPORT_TYPE
            )
            parents.extend(batch)
            if len(batch) < page_size:
                break
        fetched += len(parents)
        for parent in parents:
            ids = child_ids(parent)
            if not ids and parent.get("activityId") is not None:
                # The activity search usually leaves childIds out; the race's own details have them.
                fetched += 1
                try:
                    ids = child_ids(client.get_activity(parent["activityId"]) or {})
                except GarminRateLimited:
                    raise
                except GarminError as exc:  # the other races still count
                    _LOGGER.warning("Garmin multisport details not read: %s", exc)
            if not ids:
                _LOGGER.warning("Garmin multisport activity without childIds, fields: %s", sorted(parent))
                continue
            for child in ids:
                if str(child) in seen:
                    continue
                detail = client.get_activity(child)
                fetched += 1
                if not detail:
                    continue
                item, sport = item_from_detail(detail, parent)
                if sport is None:
                    continue  # transition
                part = activity_from_item(item, sport)
                if part is None:
                    _LOGGER.warning(
                        "Garmin multisport part not mapped, fields: %s / summaryDTO: %s",
                        sorted(detail), sorted(detail.get("summaryDTO") or {}) if isinstance(detail.get("summaryDTO"), dict) else "-",
                    )
                    continue
                part["multi"] = str(parent.get("activityId"))  # parts of one race belong together
                seen.add(part["id"])
                runs.append(part)
    except GarminRateLimited:
        raise
    except GarminError as exc:
        _LOGGER.warning("Garmin multisport activities not read: %s", exc)
    return fetched


PREDICTION_CHUNK_DAYS = 365
PREDICTION_MAX_YEARS = 6


def fetch_predictions(client: GarminClient, *, start: date | None, today: date | None = None) -> dict:
    """Garmin's race predictions (run, per day) from `start` (at most 6 years back) the cycling
    FTP and the resting HR. All optional: "available" is False when Garmin does not give this key the predictions."""
    today = today or date.today()
    earliest = today - timedelta(days=PREDICTION_MAX_YEARS * 365)
    start = max(start or today - timedelta(days=PREDICTION_CHUNK_DAYS), earliest)
    run: list[dict] = []
    available = False
    name = client.get_display_name()
    if name:
        try:
            end = today
            while end >= start:  # newest first: a failure later still leaves the recent part
                chunk_start = max(start, end - timedelta(days=PREDICTION_CHUNK_DAYS - 1))
                run = client.get_race_predictions(name, chunk_start, end) + run
                available = True
                end = chunk_start - timedelta(days=1)
        except GarminRateLimited:
            raise
        except GarminError as exc:
            _LOGGER.warning("Garmin race predictions not read: %s", exc)
    try:
        ftp = client.get_cycling_ftp()
    except GarminRateLimited:
        raise
    except GarminError as exc:
        _LOGGER.warning("Garmin cycling FTP not read: %s", exc)
        ftp = None
    # The resting HR in Garmin's zones can be years old; the measured one of the last four weeks isn't.
    rest = None
    if name:
        try:
            rest = client.get_resting_hr(name, today - timedelta(days=27), today)
        except GarminRateLimited:
            raise
        except GarminError as exc:
            _LOGGER.warning("Garmin resting heart rate not read: %s", exc)
    run.sort(key=lambda r: r["date"])
    return {"available": available, "run": run, "ftp_bike": ftp, "rest_hr": rest}
