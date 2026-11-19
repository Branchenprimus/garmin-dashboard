"""Garmin -> SQLite synchronisation.

First run pages through the full running history (newest first). Later runs
only re-read the last few days, which also picks up edits such as renamed runs.

Manual use:  python -m app.sync --once        sync now
             python -m app.sync --show-fields print field names of the latest run (no values)
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
from datetime import UTC, date, datetime, timedelta

from app.config import Settings, read_api_key
from app.db import Database
from app.garmin import GarminClient, GarminError, parse_activity

_LOGGER = logging.getLogger(__name__)
MAX_PAGES = 500
INCREMENTAL_OVERLAP_DAYS = 3


def _now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _fetch_pages(client: GarminClient, page_size: int, start_date: date | None, end_date: date | None) -> list[dict]:
    items: list[dict] = []
    for page in range(MAX_PAGES):
        batch = client.search_activities(start=page * page_size, limit=page_size, start_date=start_date, end_date=end_date)
        items.extend(batch)
        if len(batch) < page_size:
            return items
    raise GarminError("Abbruch: zu viele Seiten in der Aktivitätssuche")


def _sync_hr_zones(client: GarminClient, db: Database, state: dict) -> bool:
    """Store the running HR zones; failures keep the previous zones and never fail the sync."""
    try:
        zones = client.get_hr_zones()
    except GarminError as exc:
        _LOGGER.warning("Garmin HR zones not updated: %s", exc)
        return False
    if not zones:
        return False
    serialized = json.dumps(zones, sort_keys=True)
    if serialized == state.get("hr_zones"):
        return False
    db.set_state(hr_zones=serialized)
    return True


def sync_once(client: GarminClient, db: Database, *, page_size: int, today: date | None = None) -> dict:
    """Run one sync. Records success or a sanitised error in sync_state and returns a summary."""
    state = db.get_state()
    backfill = state.get("backfill_complete") != "1"
    db.set_state(last_attempt=_now_iso())
    try:
        if backfill:
            items = _fetch_pages(client, page_size, None, None)
        else:
            latest = db.latest_start_local()
            start = date.fromisoformat(latest[:10]) - timedelta(days=INCREMENTAL_OVERLAP_DAYS) if latest else None
            end = (today or date.today()) + timedelta(days=1)
            items = _fetch_pages(client, page_size, start, end)
    except GarminError as exc:
        db.set_state(last_error=str(exc))
        _LOGGER.warning("Garmin sync failed: %s", exc)
        return {"ok": False, "error": str(exc)}

    rows = [row for row in (parse_activity(item) for item in items) if row]
    zones_changed = _sync_hr_zones(client, db, state)
    changed = db.upsert_activities(rows)
    updates: dict[str, str | None] = {"last_success": _now_iso(), "last_error": None}
    if backfill:
        updates["backfill_complete"] = "1"
    if changed or zones_changed:
        updates["data_version"] = str(int(state.get("data_version", "0")) + 1)
    db.set_state(**updates)
    _LOGGER.info("Garmin sync ok: %d fetched, %d new or changed", len(rows), changed)
    return {"ok": True, "fetched": len(rows), "changed": changed, "backfill": backfill}


def run_sync(settings: Settings, db: Database, client_holder: dict) -> dict:
    """Blocking sync step with a long-lived client (keeps the 24h token in memory)."""
    api_key = read_api_key(settings)
    if not api_key:
        message = "Kein Garmin-API-Schlüssel konfiguriert"
        db.set_state(last_attempt=_now_iso(), last_error=message)
        return {"ok": False, "error": message}
    if client_holder.get("key") != api_key:
        if client_holder.get("client"):
            client_holder["client"].close()
        client_holder["client"] = GarminClient(api_key, base_url=settings.garmin_base_url)
        client_holder["key"] = api_key
    return sync_once(client_holder["client"], db, page_size=settings.sync_page_size)


async def sync_loop(settings: Settings, db: Database) -> None:
    holder: dict = {}
    try:
        while True:
            try:
                await asyncio.to_thread(run_sync, settings, db, holder)
            except Exception:  # keep the loop alive; details stay out of the logs on purpose
                _LOGGER.exception("Unexpected error in Garmin sync loop")
            await asyncio.sleep(settings.sync_interval_seconds)
    finally:
        if holder.get("client"):
            holder["client"].close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--once", action="store_true", help="einmal synchronisieren")
    group.add_argument("--show-fields", action="store_true", help="Feldnamen des neuesten Laufs anzeigen (ohne Werte)")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)

    settings = Settings.from_env()
    api_key = read_api_key(settings)
    if not api_key:
        raise SystemExit(f"Kein API-Schlüssel: GARMIN_PERSONAL_API_KEY setzen oder {settings.api_key_file} anlegen (chmod 600).")

    if args.show_fields:
        with GarminClient(api_key, base_url=settings.garmin_base_url) as client:
            items = client.search_activities(start=0, limit=1)
        if not items:
            raise SystemExit("Keine Laufaktivität gefunden.")
        for key, value in sorted(items[0].items()):
            print(f"{key}: {type(value).__name__}")
        return

    db = Database(settings.database_path)
    db.init()
    with GarminClient(api_key, base_url=settings.garmin_base_url) as client:
        result = sync_once(client, db, page_size=settings.sync_page_size)
    print(result)
    raise SystemExit(0 if result["ok"] else 1)


if __name__ == "__main__":
    main()
