"""Air temperature of outdoor activities from historical weather data (Open-Meteo, CC BY 4.0).

Open-Meteo only ever gets a rounded place (about 10 km, see garmin.PLACE_DECIMALS) and a range of
days: no activity, name, exact start or time of day. Places are never logged.
"""

from __future__ import annotations

import logging
import math
from datetime import date, datetime, timedelta

import httpx

ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
RECENT_DAYS = 7  # the archive lags a few days; the forecast API also has the last weeks
MAX_GAP_DAYS = 31  # days further apart are asked for separately
STEP_MIN = 10
_LOGGER = logging.getLogger(__name__)


class WeatherError(Exception):
    """Sanitised error; the message is safe to show."""


def day_ranges(days: set[date]) -> list[tuple[date, date]]:
    """Sorted ranges covering `days`, split at gaps of more than MAX_GAP_DAYS."""
    out: list[tuple[date, date]] = []
    for day in sorted(days):
        if out and (day - out[-1][1]).days <= MAX_GAP_DAYS:
            out[-1] = (out[-1][0], day)
        else:
            out.append((day, day))
    return out


def mean_temperature(hours: dict[datetime, float], start: datetime, minutes: float) -> float | None:
    """Mean over the activity, linear between the full hours; None unless every hour is known."""
    steps = max(1, math.ceil(minutes / STEP_MIN))
    values = []
    for i in range(steps + 1):
        t = start + timedelta(minutes=minutes * i / steps)
        hour = t.replace(minute=0, second=0, microsecond=0)
        share = (t - hour).total_seconds() / 3600
        a = hours.get(hour)
        b = hours.get(hour + timedelta(hours=1)) if share else a
        if a is None or b is None:
            return None
        values.append(a + (b - a) * share)
    return round(sum(values) / len(values), 1)


def _hours(http: httpx.Client, url: str, lat: float, lon: float, first: date, last: date) -> dict[datetime, float]:
    try:
        res = http.get(url, params={
            "latitude": lat, "longitude": lon, "start_date": first.isoformat(), "end_date": last.isoformat(),
            "hourly": "temperature_2m", "timezone": "auto",  # local hours, like Garmin's startTimeLocal
        })
    except httpx.HTTPError as exc:
        raise WeatherError(f"Wetterdienst nicht erreichbar ({type(exc).__name__})") from None
    if not res.is_success:
        raise WeatherError(f"Wetterdienst-Abfrage fehlgeschlagen (HTTP {res.status_code})")
    try:
        hourly = res.json()["hourly"]
        return {
            datetime.fromisoformat(t): float(v)
            for t, v in zip(hourly["time"], hourly["temperature_2m"])
            if v is not None
        }
    except (ValueError, KeyError, TypeError):
        raise WeatherError("Wetterdienst lieferte keine gültige Antwort") from None


def temperatures(http: httpx.Client, items: list[dict], today: date | None = None) -> dict:
    """items: [{"id", "lat", "lon", "start" (local datetime), "minutes"}] -> {"values": {id: °C or None},
    "partial"}. Ids missing from values were not asked for successfully and may be tried again."""
    recent = (today or date.today()) - timedelta(days=RECENT_DAYS)
    groups: dict[tuple, list[dict]] = {}
    for item in items:
        url = FORECAST_URL if item["start"].date() > recent else ARCHIVE_URL
        groups.setdefault((url, item["lat"], item["lon"]), []).append(item)
    values: dict[str, float | None] = {}
    failed: WeatherError | None = None
    for (url, lat, lon), group in groups.items():
        days: set[date] = set()
        for item in group:
            end = item["start"] + timedelta(minutes=item["minutes"], hours=1)
            days |= {item["start"].date(), end.date()}
        for first, last in day_ranges(days):
            wanted = [i for i in group if first <= i["start"].date() <= last]
            try:
                hours = _hours(http, url, lat, lon, first, last)
            except WeatherError as exc:
                _LOGGER.warning("Weather request failed: %s", exc)
                failed = exc
                continue
            for item in wanted:
                values[item["id"]] = mean_temperature(hours, item["start"], item["minutes"])
    if failed and not values:
        raise failed
    return {"values": values, "partial": failed is not None}
