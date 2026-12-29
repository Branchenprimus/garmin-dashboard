"""Minimal client for the Garmin Connect Personal API.

Endpoints and the token flow follow Garmin's official client
(github.com/garmin/connect-personal-api-python). Keys, tokens and response
bodies are never logged or put into exception messages.
"""

from __future__ import annotations

import base64
import json
import math
import logging
import re
import statistics
import time
from datetime import date

import httpx

TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token"
SEARCH_PATH = "/activitylist-service/activities/search/activities"
REFRESH_BEFORE_SECONDS = 3600
FALLBACK_TOKEN_SECONDS = 23 * 3600
_LOGGER = logging.getLogger(__name__)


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

    def get_activity(self, activity_id: object) -> dict | None:
        """One activity's details (used for the parts of a multisport race)."""
        data = self._get_json(f"{ACTIVITY_PATH}/{activity_id}", {})
        return data if isinstance(data, dict) else None

    def get_activity_details(self, activity_id: object) -> dict | None:
        """An activity's sampled streams (metricDescriptors + activityDetailMetrics)."""
        data = self._get_json(f"{ACTIVITY_PATH}/{activity_id}/details", {"maxChartSize": 400, "maxPolylineSize": 0})
        return data if isinstance(data, dict) else None

    def verify(self) -> None:
        """Exchange the key for a token; raises GarminAuthError for a bad key."""
        self._ensure_token(force=True)

    def get_display_name(self) -> str | None:
        """The profile's display name (needed in the race predictions path); None if no source has it."""
        for path in PROFILE_PATHS:
            try:
                data = self._get_json(path, {})
            except GarminRateLimited:
                raise
            except GarminError as exc:
                _LOGGER.warning("Garmin display name not read from %s: %s", path, exc)
                continue
            name = find_display_name(data)
            if name:
                return name
            _LOGGER.warning("Garmin display name missing in %s: %s", path, _shape(data))
        return None

    def get_race_predictions(self, display_name: str, start: date, end: date) -> list[dict]:
        """Garmin's predicted run times per day (5k, 10k, half, marathon) between start and end."""
        data = self._get_json(
            f"{RACE_PREDICTIONS_PATH}/{display_name}",
            {"fromCalendarDate": start.isoformat(), "toCalendarDate": end.isoformat()},
        )
        return parse_race_predictions(data)

    def get_resting_hr(self, display_name: str, start: date, end: date) -> int | None:
        """Median measured resting HR of the days between start and end."""
        data = self._get_json(
            f"{DAILY_STATS_PATH}/{display_name}",
            {"fromDate": start.isoformat(), "untilDate": end.isoformat(), "metricId": RESTING_HR_METRIC},
        )
        return parse_resting_hr(data)

    def get_cycling_ftp(self) -> dict | None:
        return parse_ftp(self._get_json(CYCLING_FTP_PATH, {}))

    def get_hr_zones(self) -> dict | None:
        return parse_hr_zones(self._get_json(HR_ZONES_PATH, {}))

    def get_device_name(self, device_id: object = None) -> str | None:
        """Watch name from the device list, else from "last used device". None if neither has one.

        Which source answered how is logged as HTTP status and field names only (no values, no key),
        so a missing name can be diagnosed from the server log.
        """
        sources = (
            (DEVICES_PATH, lambda d: device_name(d, device_id)),
            (LAST_USED_PATH, last_used_name),
            (PRIMARY_DEVICE_PATH, lambda d: nested_device_name(d, device_id)),
        )
        tried = []
        for path, parse in sources:
            try:
                data = self._get_json(path, {})
            except GarminRateLimited:
                raise
            except GarminError as exc:
                tried.append(f"{path}: {exc}")
                continue
            name = parse(data)
            if name:
                return name
            tried.append(f"{path}: {_shape(data)}, kein Name")
        _LOGGER.warning("Garmin device name not found: %s", "; ".join(tried))
        return None


HR_ZONES_PATH = "/biometric-service/heartRateZones/v2"
RACE_PREDICTIONS_PATH = "/metrics-service/metrics/racepredictions/daily"
DAILY_STATS_PATH = "/userstats-service/wellness/daily"
RESTING_HR_METRIC = 60
CYCLING_FTP_PATH = "/biometric-service/biometric/latestFunctionalThresholdPower/CYCLING"
# Where the display name (part of the race predictions path) may come from, best first.
PROFILE_PATHS = ("/userprofile-service/socialProfile", "/userprofile-service/userprofile/settings")
RACE_FIELDS = {"time5K": "5k", "time10K": "10k", "timeHalfMarathon": "hm", "timeMarathon": "m"}
ACTIVITY_PATH = "/activity-service/activity"
DEVICES_PATH = "/device-service/deviceregistration/devices"
LAST_USED_PATH = "/device-service/deviceservice/mylastused"
PRIMARY_DEVICE_PATH = "/web-gateway/device-info/primary-training-device"

# Name fields of a registered device, most personal first ("Jans Forerunner" before "Forerunner 265").
_DEVICE_NAME_FIELDS = ("displayName", "deviceName", "productDisplayName")


def _shape(data: object) -> str:
    """Type and field names of a response, for the log (never values)."""
    if isinstance(data, list):
        first = next((d for d in data if isinstance(d, dict)), None)
        return f"Liste mit {len(data)} Einträgen, Felder {sorted(first)[:20] if first else []}"
    if isinstance(data, dict):
        return f"Objekt, Felder {sorted(data)[:20]}"
    return type(data).__name__


def _clean(name: object) -> str | None:
    return name.strip()[:60] if isinstance(name, str) and name.strip() else None


def last_used_name(data: object) -> str | None:
    """Name from Garmin's "last used device" answer."""
    if not isinstance(data, dict):
        return None
    for field in ("lastUsedDeviceName", "displayName", "deviceName", "productDisplayName"):
        name = _clean(data.get(field))
        if name:
            return name
    return None


def device_name(data: object, device_id: object = None) -> str | None:
    """Name of the watch as the Garmin app shows it.

    The device that recorded the newest activity (device_id) if it is registered, else the
    primary activity tracker, else the first device. None without a usable name.
    """
    if isinstance(data, dict):  # some answers wrap the list
        data = next((v for v in data.values() if isinstance(v, list)), [])
    devices = [d for d in data if isinstance(d, dict)] if isinstance(data, list) else []
    if not devices:
        return None
    chosen = None
    if device_id not in (None, ""):
        chosen = next((d for d in devices if str(d.get("deviceId")) == str(device_id)), None)
    if chosen is None:
        chosen = next((d for d in devices if d.get("primaryActivityTrackerIndicator") is True), devices[0])
    for field in _DEVICE_NAME_FIELDS:
        name = _clean(chosen.get(field))
        if name:
            return name
    return None

def nested_device_name(data: object, device_id: object = None) -> str | None:
    """Name from an answer that nests devices somewhere (e.g. primary training device + list).

    Prefers the device with device_id, else the first device with a name.
    """
    found: list[dict] = []

    def walk(node: object, depth: int) -> None:
        if depth > 4:
            return
        if isinstance(node, dict):
            if any(_clean(node.get(f)) for f in _DEVICE_NAME_FIELDS):
                found.append(node)
            for value in node.values():
                walk(value, depth + 1)
        elif isinstance(node, list):
            for value in node:
                walk(value, depth + 1)

    walk(data, 0)
    if not found:
        return None
    return device_name(found, device_id)


# Field names of an activity that may name the device (for the log; values are never logged).
def device_fields(item: object) -> list[str]:
    if not isinstance(item, dict):
        return []
    return sorted(k for k in item if any(w in k.lower() for w in ("device", "product", "manufacturer")))


# Our sport key -> Garmin activity type (parent type: includes trail/treadmill, road/indoor, pool/open water)
# and Garmin's HR-zone sport.
SPORTS = {
    "run": ("running", "RUNNING"),
    "bike": ("cycling", "CYCLING"),
    "swim": ("swimming", "SWIMMING"),
}


# Multisport (triathlon races): the parent activity's type; its parts are activities of their own.
MULTISPORT_TYPE = "multi_sport"


def sport_of_type(type_key: object) -> str | None:
    """Our sport for a Garmin activity type key (trail_running -> run, road_biking -> bike,
    open_water_swimming -> swim); None for transitions and everything else."""
    if not isinstance(type_key, str):
        return None
    key = type_key.lower()
    if "transition" in key:
        return None
    if "run" in key:
        return "run"
    if "cycl" in key or "bik" in key:
        return "bike"
    if "swim" in key:
        return "swim"
    return None


def child_ids(item: dict) -> list:
    """Ids of a multisport activity's parts (Garmin: childIds, in the list or under metadataDTO)."""
    for source in (item, item.get("metadataDTO") if isinstance(item.get("metadataDTO"), dict) else {}):
        ids = source.get("childIds")
        if isinstance(ids, list):
            return [i for i in ids if isinstance(i, (int, str)) and not isinstance(i, bool)]
    return []


# Detail (activity-service) field -> activity-search field, so a race part maps like any activity.
_DETAIL_FIELDS = {
    "distance": "distance",
    "duration": "duration",
    "movingDuration": "movingDuration",
    "averageSpeed": "averageSpeed",
    "averageHR": "averageHR",
    "maxHR": "maxHR",
    "calories": "calories",
    "elevationGain": "elevationGain",
    "avgGradeAdjustedSpeed": "avgGradeAdjustedSpeed",
    "averageRunCadence": "averageRunningCadenceInStepsPerMinute",
    "strideLength": "avgStrideLength",
    "averageBikeCadence": "averageBikingCadenceInRevPerMinute",
    "averagePower": "avgPower",
    "averageSwolf": "averageSwolf",
    "averageSWOLF": "averageSwolf",  # Garmin's spelling in the details
    "trainingEffect": "aerobicTrainingEffect",
    "activityTrainingLoad": "activityTrainingLoad",
    "startLatitude": "startLatitude",
    "startLongitude": "startLongitude",
}


def item_from_detail(detail: dict, parent: dict | None = None) -> tuple[dict, str | None]:
    """A race part's details -> (activity-search shaped item, sport). Field names follow
    activity-service (summaryDTO, activityTypeDTO); the race's name is kept for the part."""
    summary = detail.get("summaryDTO") if isinstance(detail.get("summaryDTO"), dict) else {}
    type_dto = detail.get("activityTypeDTO") if isinstance(detail.get("activityTypeDTO"), dict) else {}
    act_type = detail.get("activityType") if isinstance(detail.get("activityType"), dict) else {}
    sport = sport_of_type(type_dto.get("typeKey") or act_type.get("typeKey"))
    item = {k: summary[src] for src, k in _DETAIL_FIELDS.items() if src in summary}
    type_key = type_dto.get("typeKey") or act_type.get("typeKey")
    if isinstance(type_key, str):
        item["activityType"] = {"typeKey": type_key}
    for k in ("averageHR", "maxHR", "distance", "duration", "averageSpeed", "calories", "elevationGain"):
        if k not in item and k in detail:
            item[k] = detail[k]  # some parts come in the flat list shape
    start = summary.get("startTimeLocal") or detail.get("startTimeLocal")
    if isinstance(start, str):
        item["startTimeLocal"] = start.replace("T", " ").split(".")[0]
    item["activityId"] = detail.get("activityId")
    # The parts are only called "Laufen" or "Radfahren"; the race's name tells them apart.
    name = (parent or {}).get("activityName") or detail.get("activityName")
    if isinstance(name, str):
        item["activityName"] = name
    return item, sport


# Our field -> Garmin activity-search field.
GARMIN_EXTRAS = {
    "vo2max": "vO2MaxValue",
    "te_aerobic": "aerobicTrainingEffect",
    "training_load": "activityTrainingLoad",
    "elevation_m": "elevationGain",
    "calories": "calories",
    "max_hr": "maxHR",
    "power_w": "avgPower",  # bikes with a power meter, runs with running power
}

# Sport-specific extras: output key -> (Garmin field, factor).
SPORT_EXTRAS = {
    "run": {
        "cadence": ("averageRunningCadenceInStepsPerMinute", 1),
        "stride_m": ("avgStrideLength", 0.01),  # stride in cm
        "gct_ms": ("avgGroundContactTime", 1),
    },
    "bike": {"cadence": ("averageBikingCadenceInRevPerMinute", 1)},
    "swim": {"swolf": ("averageSwolf", 1)},
}


def stream(details: object, key: str) -> list[float]:
    """The finite values of one stream (e.g. "directPerformanceCondition") in time order."""
    if not isinstance(details, dict):
        return []
    index = None
    for desc in details.get("metricDescriptors") or []:
        if isinstance(desc, dict) and desc.get("key") == key and isinstance(desc.get("metricsIndex"), int):
            index = desc["metricsIndex"]
            break
    if index is None:
        return []
    out = []
    for row in details.get("activityDetailMetrics") or []:
        metrics = row.get("metrics") if isinstance(row, dict) else None
        if not isinstance(metrics, list) or index >= len(metrics):
            continue
        value = metrics[index]
        if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
            out.append(float(value))
    return out


def performance_condition(details: object) -> dict | None:
    """Garmin's Leistungszustand (performance condition, -20..+20) of a run: mean over the run
    and its value at the end. The watch reports it after the first minutes; None without it."""
    values = [v for v in stream(details, "directPerformanceCondition") if -30 <= v <= 30]
    if not values:
        return None
    return {"pc": round(sum(values) / len(values), 1), "pc_end": round(values[-1], 1)}


def find_display_name(data: object) -> str | None:
    """displayName of a profile response (top level or one level down), only safe path characters."""
    if not isinstance(data, dict):
        return None
    for source in [data] + [v for v in data.values() if isinstance(v, dict)]:
        name = source.get("displayName")
        if isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9._@+-]{1,80}", name):
            return name
    return None


def parse_race_predictions(data: object) -> list[dict]:
    """[{"date", "5k", "10k", "hm", "m"} in seconds], one per day, sorted; days without times dropped."""
    items = data if isinstance(data, list) else [data] if isinstance(data, dict) else []
    out: dict[str, dict] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        day = item.get("calendarDate") or item.get("toCalendarDate")
        if not isinstance(day, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day[:10]):
            continue
        row = {"date": day[:10]}
        for field, key in RACE_FIELDS.items():
            value = _number(item.get(field))
            if value is not None and 300 <= value <= 12 * 3600:
                row[key] = round(value)
        if len(row) > 1:
            out[row["date"]] = row
    return [out[k] for k in sorted(out)]


def parse_resting_hr(data: object) -> int | None:
    """Median of {"allMetrics": {"metricsMap": {"WELLNESS_RESTING_HEART_RATE": [{"value"}, ...]}}}."""
    for field in ("allMetrics", "metricsMap", "WELLNESS_RESTING_HEART_RATE"):
        data = data.get(field) if isinstance(data, dict) else None
    values = [_number(d.get("value")) for d in data if isinstance(d, dict)] if isinstance(data, list) else []
    values = [v for v in values if v is not None and 30 <= v <= 100]
    return round(statistics.median(values)) if values else None


def parse_ftp(data: object) -> dict | None:
    """Garmin's cycling FTP: {"watts", "date"}; None without a plausible value."""
    if isinstance(data, list):
        data = next((d for d in data if isinstance(d, dict)), None)
    if not isinstance(data, dict):
        return None
    watts = _number(data.get("functionalThresholdPower"))
    if watts is None or not 50 <= watts <= 600:
        return None
    day = data.get("calendarDate")
    return {"watts": round(watts), "date": day[:10] if isinstance(day, str) else None}


def _zone_entry(entry: dict | None) -> dict | None:
    if not entry:
        return None
    floors = [entry.get(f"zone{i}Floor") for i in range(1, 6)]
    if not all(isinstance(f, int) and f > 0 for f in floors) or floors != sorted(floors):
        return None
    max_hr = entry.get("maxHeartRateUsed")
    rest = entry.get("restingHeartRateUsed")
    out = {
        "method": entry.get("trainingMethod") if isinstance(entry.get("trainingMethod"), str) else None,
        "floors": floors,
        "max": max_hr if isinstance(max_hr, int) and max_hr > floors[-1] else None,
    }
    if isinstance(rest, int) and 30 <= rest < floors[0]:
        out["rest"] = rest  # resting HR Garmin used (HR reserve zones); the race prediction uses it
    return out


def parse_hr_zones(data: object) -> dict | None:
    """Per sport {"run"|"bike"|"swim": {"method", "floors": [z1..z5], "max"}}; each falls back to DEFAULT."""
    if not isinstance(data, list):
        return None
    by_sport = {d.get("sport"): d for d in data if isinstance(d, dict)}
    default = _zone_entry(by_sport.get("DEFAULT"))
    zones = {key: _zone_entry(by_sport.get(garmin)) or default for key, (_, garmin) in SPORTS.items()}
    return zones if any(zones.values()) else None


def _number(value: object) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _pace(speed_m_s: object, metres: float = 1000) -> float | None:
    """Minutes per `metres` (1000: min/km, 100: min/100 m)."""
    speed = _number(speed_m_s)
    return round(metres / speed / 60, 3) if speed else None


ZONE_TIME_FIELDS = tuple(f"hrTimeInZone_{i}" for i in range(1, 6))


def zone_seconds(item: dict) -> list[float] | None:
    """Seconds in HR zones 1-5 as Garmin measured them (its own zones); None without the fields."""
    values = []
    for field in ZONE_TIME_FIELDS:
        value = item.get(field)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0:
            values.append(None)
        else:
            values.append(float(value))
    if all(v is None for v in values):
        return None
    secs = [round(v or 0.0, 1) for v in values]
    return secs if sum(secs) > 0 else None


# Start places leave the server only rounded (0.1 degrees, about 10 km): enough for the weather,
# which is no finer itself, and no hint to the person's address.
PLACE_DECIMALS = 1
_INDOOR = ("indoor", "treadmill", "virtual", "lap_swimming")


def rough_place(item: dict) -> list[float] | None:
    """[lat, lon] of an outdoor activity's start, rounded; None indoors and without GPS."""
    act_type = item.get("activityType")
    type_key = act_type.get("typeKey") if isinstance(act_type, dict) else None
    if isinstance(type_key, str) and any(word in type_key.lower() for word in _INDOOR):
        return None
    place = []
    for field, limit in (("startLatitude", 90), ("startLongitude", 180)):
        value = item.get(field)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not -limit <= value <= limit:
            return None
        place.append(round(float(value), PLACE_DECIMALS))
    return place if any(place) else None  # 0/0: no GPS fix


def activity_from_item(item: dict, sport: str = "run") -> dict | None:
    """Map one activity-search item to the shape the browser stores.

    None if it lacks an id, a start time or an average heart rate (the chart needs all three).
    The y metric depends on the sport: run pace (and grade adjusted pace), bike km/h, swim min/100 m.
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
    speed = _number(item.get("averageSpeed")) or (distance_m / duration_s if distance_m and duration_s else None)
    name = item.get("activityName")
    out = {
        "id": str(activity_id),
        "sport": sport,
        "start": start_local.replace(" ", "T"),
        "name": name if isinstance(name, str) and name else {"run": "Lauf", "bike": "Radfahrt", "swim": "Schwimmen"}[sport],
        "avg_hr": avg_hr,
        "distance_km": round((distance_m or 0) / 1000, 2),
        "duration_min": round((duration_s or 0) / 60, 1),
    }
    # Optional Garmin values, only when Garmin has them (older devices, indoor, no power meter ...).
    for key, field in GARMIN_EXTRAS.items():
        value = _number(item.get(field))
        if value is not None:
            out[key] = round(value, 2)
    for key, (field, factor) in SPORT_EXTRAS[sport].items():
        value = _number(item.get(field))
        if value is not None:
            out[key] = round(value * factor, 2)
    # Temperature from the watch's sensor (missing indoors); may be zero or below.
    for key, field in (("temp_min", "minTemperature"), ("temp_max", "maxTemperature")):
        value = item.get(field)
        if isinstance(value, (int, float)) and not isinstance(value, bool) and -40 <= value <= 60:
            out[key] = round(float(value), 1)
    # Runs and rides get the air temperature from weather data (weather.py); in open water the
    # watch measures the water, which matters more there.
    place = rough_place(item) if sport != "swim" else None
    if place:
        out["place"] = place
    zones = zone_seconds(item)
    if zones:
        out["zone_s"] = zones
    # Activity type (virtual_ride, open_water_swimming, treadmill_running ...) and Garmin's event
    # type "race": the race prediction tells indoor from outdoor and finds the person's own races.
    type_key = (item.get("activityType") or {}).get("typeKey") if isinstance(item.get("activityType"), dict) else None
    if isinstance(type_key, str) and type_key:
        out["type"] = type_key[:40]
    event = (item.get("eventType") or {}).get("typeKey") if isinstance(item.get("eventType"), dict) else None
    if event == "race":
        out["race"] = True
    if sport == "bike":
        out["speed_kmh"] = round(speed * 3.6, 2) if speed else None
    elif sport == "swim":
        out["pace_min_100m"] = _pace(speed, 100)
    else:
        real = _pace(speed)
        out["pace_min_km"] = real
        # Grade adjusted pace makes hilly and flat runs comparable; fall back to real pace.
        out["gap_min_km"] = _pace(item.get("avgGradeAdjustedSpeed")) or real
    return out


def run_from_activity(item: dict) -> dict | None:
    return activity_from_item(item, "run")
