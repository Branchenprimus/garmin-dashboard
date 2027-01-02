"""Weekly bike / run / swim totals for the iPhone widget (read-only Garmin access).

Runs on the Pi from a timer: reads the last eight calendar weeks (Monday to Sunday) from Garmin
and writes only the totals, no single activities, to a JSON file:
    python garmin_week.py --tokens ~/projects/garmin-connect/tokens --out ~/health-data/training-week.json
"""
from __future__ import annotations

import argparse
import json
import os
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

SPORTS = ("bike", "run", "swim")
WEEKS = 8


def sport_of_type(key: str | None) -> str | None:
    """Same mapping as app/garmin.py, plus virtual_ride (the app gets it from Garmin's search)."""
    key = (key or "").lower()
    if "transition" in key:
        return None
    if "run" in key:
        return "run"
    if "cycl" in key or "bik" in key or key.endswith("_ride"):
        return "bike"
    if "swim" in key:
        return "swim"
    return None


def type_key(item: dict) -> str:
    return ((item.get("activityType") or item.get("activityTypeDTO") or {}).get("typeKey")) or ""


def monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def expand_multisport(items: list[dict], details) -> list[dict]:
    """Replaces a multisport race by its legs; the search result has only the parent."""
    out = []
    for item in items:
        if "multi" not in type_key(item).lower():
            out.append(item)
            continue
        children = (details(item["activityId"]).get("metadataDTO") or {}).get("childIds") or []
        for child in children:
            leg = details(child)
            summary = leg.get("summaryDTO") or {}
            out.append({
                "activityId": child,
                "activityType": leg.get("activityTypeDTO") or {},
                "startTimeLocal": summary.get("startTimeLocal") or item.get("startTimeLocal"),
                "distance": summary.get("distance"),
                "duration": summary.get("duration"),
            })
    return out


def weekly(items: list[dict], today: date, now: datetime) -> dict:
    """Totals of the last WEEKS weeks including the current one, oldest first."""
    this = monday(today)
    weeks = {
        this - timedelta(weeks=back): {s: {"min": 0.0, "km": 0.0, "count": 0} for s in SPORTS}
        for back in reversed(range(WEEKS))
    }
    seen = set()
    for item in items:
        sport = sport_of_type(type_key(item))
        start = item.get("startTimeLocal")
        if sport is None or not start or item.get("activityId") in seen:
            continue
        seen.add(item.get("activityId"))
        week = weeks.get(monday(date.fromisoformat(start[:10])))
        if week is None:
            continue
        week[sport]["min"] += (item.get("duration") or 0) / 60
        week[sport]["km"] += (item.get("distance") or 0) / 1000
        week[sport]["count"] += 1
    return {
        "updated": now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "weeks": [
            {"start": start.isoformat(),
             **{s: {"min": round(v["min"]), "km": round(v["km"], 2), "count": v["count"]} for s, v in week.items()}}
            for start, week in weeks.items()
        ],
    }


def write_atomic(path: Path, data: dict) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".training-week-")
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(data, f)
        os.replace(tmp, path)
    except BaseException:
        os.unlink(tmp)
        raise


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tokens", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    from garminconnect import Garmin

    client = Garmin()
    client.login(str(args.tokens.expanduser()))
    today = date.today()
    items = client.get_activities_by_date((monday(today) - timedelta(weeks=WEEKS - 1)).isoformat(), today.isoformat())
    items = expand_multisport(items, client.get_activity)
    write_atomic(args.out.expanduser(), weekly(items, today, datetime.now(timezone.utc)))


if __name__ == "__main__":
    main()
