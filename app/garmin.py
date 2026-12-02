"""Minimal client for the Garmin Connect Personal API.

Endpoints and the token flow follow Garmin's official client
(github.com/garmin/connect-personal-api-python). Keys, tokens and response
bodies are never logged or put into exception messages.
"""

from __future__ import annotations

import base64
import json
import time
from datetime import date

import httpx

TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token"
SEARCH_PATH = "/activitylist-service/activities/search/activities"
REFRESH_BEFORE_SECONDS = 3600
FALLBACK_TOKEN_SECONDS = 23 * 3600


class GarminError(Exception):
    """Sanitised error; the message is safe to store and show."""


class GarminAuthError(GarminError):
    pass


class GarminRateLimited(GarminError):
    pass


def _token_expiry(token: str, now: float) -> float:
    try:
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        return float(json.loads(base64.urlsafe_b64decode(payload))["exp"])
    except (IndexError, ValueError, KeyError, TypeError):
        return now + FALLBACK_TOKEN_SECONDS


class GarminClient:
    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = "https://personal.connectapi.garmin.com",
        transport: httpx.BaseTransport | None = None,
        clock=time.time,
        timeout: float = 30.0,
    ) -> None:
        self._api_key = api_key
        self._clock = clock
        self._token: str | None = None
        self._token_expires = 0.0
        self._http = httpx.Client(base_url=base_url, timeout=timeout, transport=transport)

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> GarminClient:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def _ensure_token(self, force: bool = False) -> str:
        now = self._clock()
        if not force and self._token and self._token_expires - now > REFRESH_BEFORE_SECONDS:
            return self._token
        try:
            res = self._http.post(TOKEN_PATH, headers={"Accept": "*/*", "Authorization": f"ApiKey {self._api_key}"})
        except httpx.HTTPError as exc:
            raise GarminError(f"Garmin nicht erreichbar ({type(exc).__name__})") from None
        if res.status_code in (401, 403):
            raise GarminAuthError("Garmin-API-Schlüssel ungültig oder abgelaufen")
        if res.status_code == 429:
            raise GarminRateLimited("Garmin-Rate-Limit beim Token-Abruf")
        if not res.is_success or not res.text.strip():
            raise GarminError(f"Token-Abruf fehlgeschlagen (HTTP {res.status_code})")
        self._token = res.text.strip()
        self._token_expires = _token_expiry(self._token, now)
        return self._token

    def _get_json(self, path: str, params: dict) -> object:
        for attempt in (0, 1):
            token = self._ensure_token(force=attempt == 1)
            try:
                res = self._http.get(
                    path, params=params, headers={"Accept": "application/json", "Authorization": f"Bearer {token}"}
                )
            except httpx.HTTPError as exc:
                raise GarminError(f"Garmin nicht erreichbar ({type(exc).__name__})") from None
            if res.status_code == 401 and attempt == 0:
                continue  # token revoked early: fetch a fresh one once
            if res.status_code in (401, 403):
                raise GarminAuthError(f"Garmin verweigert den Zugriff (HTTP {res.status_code})")
            if res.status_code == 429:
                raise GarminRateLimited("Garmin-Rate-Limit erreicht")
            if not res.is_success:
                raise GarminError(f"Garmin-Abfrage fehlgeschlagen (HTTP {res.status_code})")
            if not res.content:
                return None
            try:
                return res.json()
            except ValueError:
                raise GarminError("Garmin lieferte keine gültige JSON-Antwort") from None
        raise AssertionError("unreachable")

    def search_activities(
        self,
        *,
        start: int,
        limit: int,
        start_date: date | None = None,
        end_date: date | None = None,
        activity_type: str = "running",
    ) -> list[dict]:
        params: dict[str, str | int] = {"start": start, "limit": limit, "activityType": activity_type}
        if start_date:
            params["startDate"] = start_date.isoformat()
        if end_date:
            params["endDate"] = end_date.isoformat()
        data = self._get_json(SEARCH_PATH, params)
        if data is None:
            return []
        if not isinstance(data, list):
            raise GarminError("Unerwartetes Antwortformat der Aktivitätssuche")
        return [item for item in data if isinstance(item, dict)]

    def verify(self) -> None:
        """Exchange the key for a token; raises GarminAuthError for a bad key."""
        self._ensure_token(force=True)

    def get_hr_zones(self) -> dict | None:
        return parse_hr_zones(self._get_json(HR_ZONES_PATH, {}))


HR_ZONES_PATH = "/biometric-service/heartRateZones/v2"


def parse_hr_zones(data: object) -> dict | None:
    """Pick the running zones (fallback: default) as {"method", "floors": [z1..z5], "max"}."""
    if not isinstance(data, list):
        return None
    by_sport = {d.get("sport"): d for d in data if isinstance(d, dict)}
    entry = by_sport.get("RUNNING") or by_sport.get("DEFAULT")
    if not entry:
        return None
    floors = [entry.get(f"zone{i}Floor") for i in range(1, 6)]
    if not all(isinstance(f, int) and f > 0 for f in floors) or floors != sorted(floors):
        return None
    max_hr = entry.get("maxHeartRateUsed")
    return {
        "method": entry.get("trainingMethod") if isinstance(entry.get("trainingMethod"), str) else None,
        "floors": floors,
        "max": max_hr if isinstance(max_hr, int) and max_hr > floors[-1] else None,
    }


def _number(value: object) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _pace(speed_m_s: object) -> float | None:
    speed = _number(speed_m_s)
    return round(1000 / speed / 60, 3) if speed else None


def run_from_activity(item: dict) -> dict | None:
    """Map one activity-search item to the run shape the browser stores.

    None if it lacks an id, a start time or an average heart rate (the chart needs all three).
    """
    activity_id = item.get("activityId")
    start_local = item.get("startTimeLocal")
    if activity_id in (None, "") or not isinstance(start_local, str) or not start_local:
        return None
    avg_hr = _number(item.get("averageHR", item.get("averageHeartRate")))
    if avg_hr is None:
        return None
    distance_m = _number(item.get("distance"))
    duration_s = _number(item.get("duration", item.get("movingDuration")))
    fallback = round(duration_s / 60 / (distance_m / 1000), 3) if distance_m and duration_s else None
    real = _pace(item.get("averageSpeed")) or fallback
    name = item.get("activityName")
    return {
        "id": str(activity_id),
        "start": start_local.replace(" ", "T"),
        "name": name if isinstance(name, str) and name else "Lauf",
        "avg_hr": avg_hr,
        "distance_km": round((distance_m or 0) / 1000, 2),
        "duration_min": round((duration_s or 0) / 60, 1),
        "pace_min_km": real,
        # Grade adjusted pace makes hilly and flat runs comparable; fall back to real pace.
        "gap_min_km": _pace(item.get("avgGradeAdjustedSpeed")) or real,
    }
