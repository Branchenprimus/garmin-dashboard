"""Deterministic synthetic run, ride and swim data shown until a Garmin key is set."""

from __future__ import annotations

import math
import random
from datetime import date, datetime, time, timedelta

# HR zone floors of the demo person per sport (Garmin's %HRmax zones); main.py serves them.
DEMO_HR_ZONES = {
    "run": {"method": "HR_MAX", "floors": [95, 114, 133, 152, 171], "max": 190},
    "bike": {"method": "HR_MAX", "floors": [92, 110, 128, 147, 165], "max": 183},
    "swim": {"method": "HR_MAX", "floors": [90, 108, 126, 144, 162], "max": 180},
}
# Spread of the heart rate within one activity: intervals and tempo swing far more than easy runs.
_HR_SPREAD = {"Intervalle": 13.0, "Tempolauf": 9.0, "Tempofahrt": 9.0}

RUN_TYPES = (
    # name, share, hr offset, distance range km, pace range min/km
    ("Lockerer Dauerlauf", 0.45, -8, (6.0, 12.0), (5.6, 6.4)),
    ("Langer Lauf", 0.15, -4, (16.0, 32.0), (5.7, 6.3)),
    ("Tempolauf", 0.15, 12, (8.0, 14.0), (4.4, 4.9)),
    ("Intervalle", 0.10, 16, (7.0, 11.0), (4.6, 5.2)),
    ("Regeneration", 0.15, -18, (4.0, 7.0), (6.3, 7.0)),
)


def generate_runs(*, seed: int = 27, years: float = 3.0, today: date | None = None) -> list[dict]:
    """Return runs sorted by start time, roughly four per week."""
    rng = random.Random(seed)
    end = today or date(2026, 11, 19)
    start = end - timedelta(days=round(365 * years))
    weights = [t[1] for t in RUN_TYPES]

    runs: list[dict] = []
    day = start
    while day <= end:
        if rng.random() < 0.57:
            name, _, hr_offset, dist_range, pace_range = rng.choices(RUN_TYPES, weights)[0]
            progress = (day - start).days / max(1, (end - start).days)
            # Fitness improves over time (lower HR), summer heat raises HR.
            season = 3.5 * math.sin(2 * math.pi * (day.timetuple().tm_yday - 100) / 365)
            avg_hr = 150 - 7 * progress + hr_offset + season + rng.gauss(0, 4)
            distance = rng.uniform(*dist_range)
            pace = rng.uniform(*pace_range) - 0.25 * progress
            started = datetime.combine(day, time(hour=rng.choice((6, 7, 12, 17, 18, 19)), minute=rng.randrange(60)))
            runs.append(
                {
                    "id": f"demo-{len(runs) + 1}",
                    "sport": "run",
                    "start": started.isoformat(),
                    "name": name,
                    "avg_hr": round(max(105.0, min(185.0, avg_hr)), 1),
                    "distance_km": round(distance, 2),
                    "duration_min": round(distance * pace, 1),
                    "pace_min_km": round(pace, 3),
                    "gap_min_km": round(pace - rng.uniform(0, 0.12) * (name == "Langer Lauf"), 3),
                }
            )
        day += timedelta(days=1)
    _add_garmin_extras(runs, start, end)
    return runs


def _add_garmin_extras(items: list[dict], start: date, end: date, vo2: tuple[float, float] | None = (47.0, 51.5)) -> None:
    """Garmin-like VO2max (rising), training effect, load and elevation; own RNG keeps the rest stable."""
    rng = random.Random(len(items) * 7 + 1)
    span = max(1, (end - start).days)
    for item in items:
        progress = (date.fromisoformat(item["start"][:10]) - start).days / span
        if vo2:
            item["vo2max"] = float(round(vo2[0] + (vo2[1] - vo2[0]) * progress + rng.gauss(0, 0.4)))
        intensity = max(0.0, (item["avg_hr"] - 120) / 50)
        item["te_aerobic"] = round(min(5.0, 1.8 + 2.4 * intensity + rng.gauss(0, 0.3)), 1)
        item["training_load"] = round(item["duration_min"] * (0.6 + 1.6 * intensity) + rng.gauss(0, 5), 0)
        item["zone_s"] = _zone_seconds(item)
        if item["sport"] != "swim":
            item["elevation_m"] = round(item["distance_km"] * rng.uniform(3, 14 if item["sport"] == "bike" else 9))
    _add_more_extras(items)
    _add_metric_extras(items)


def _add_metric_extras(items: list[dict]) -> None:
    """Temperature (seasonal, outdoors only), running power and ground contact; own RNG."""
    rng = random.Random(len(items) * 17 + 3)
    for item in items:
        sport = item["sport"]
        intensity = max(0.0, (item["avg_hr"] - 120) / 50)
        day = date.fromisoformat(item["start"][:10]).timetuple().tm_yday
        season = 11 - 10 * math.cos(2 * math.pi * (day - 15) / 365)  # ~1 °C in January, ~21 °C in July
        if sport != "swim" or rng.random() < 0.25:  # pool swims have no temperature
            low = season + rng.gauss(0, 3) + (6 if sport == "swim" else 0)
            item["temp_min"] = round(low, 1)
            item["temp_max"] = round(low + rng.uniform(4, 11), 1)
            if sport != "swim" and item["name"] != "Rolle locker":
                item["air"] = round(low, 1)  # the watch reads a few degrees above the air
        if sport == "run":
            item["power_w"] = round(250 + 70 * intensity + rng.gauss(0, 10))
            item["gct_ms"] = round(265 - 30 * intensity + rng.gauss(0, 6))
            item["pc"] = round(max(-20.0, min(20.0, rng.gauss(1.0, 3.0))), 1)
            item["pc_end"] = round(item["pc"] - rng.uniform(0, 4), 1)


def _add_more_extras(items: list[dict]) -> None:
    """Calories, max HR, cadence, stride, power, SWOLF; own RNG so the values above stay as they were."""
    rng = random.Random(len(items) * 13 + 5)
    for item in items:
        sport = item["sport"]
        intensity = max(0.0, (item["avg_hr"] - 120) / 50)
        kcal_min = {"run": 11.0, "bike": 9.0, "swim": 9.5}[sport]
        item["calories"] = round(item["duration_min"] * kcal_min * (0.85 + 0.4 * intensity) + rng.gauss(0, 15))
        item["max_hr"] = round(item["avg_hr"] + rng.uniform(8, 22))
        if sport == "run":
            item["cadence"] = round(162 + 12 * intensity + rng.gauss(0, 2.5), 1)
            item["stride_m"] = round(1.0 + 0.25 * intensity + rng.gauss(0, 0.04), 2)
        elif sport == "bike":
            item["cadence"] = round(82 + 8 * intensity + rng.gauss(0, 3), 1)
            item["power_w"] = round(150 + 90 * intensity + rng.gauss(0, 12))
        else:
            item["swolf"] = round(44 - 4 * intensity + rng.gauss(0, 1.5))


def _zone_seconds(item: dict) -> list[float]:
    """Seconds per HR zone like Garmin's hrTimeInZone_1..5: heart rate ~ normal around the average.
    Time below zone 1 counts nowhere (as at Garmin). Deterministic, no RNG (keeps the other values)."""
    floors = DEMO_HR_ZONES[item["sport"]]["floors"] + [10_000]
    mean = item["avg_hr"]
    sd = _HR_SPREAD.get(item["name"], 6.0)
    cdf = lambda x: 0.5 * (1 + math.erf((x - mean) / (sd * math.sqrt(2))))  # noqa: E731
    total = item["duration_min"] * 60
    return [round(total * (cdf(floors[i + 1]) - cdf(floors[i])), 1) for i in range(5)]


RIDE_TYPES = (
    # name, share, hr offset, distance range km, speed range km/h
    ("Grundlagenfahrt", 0.55, -6, (40.0, 80.0), (25.0, 28.5)),
    ("Lange Ausfahrt", 0.15, -2, (90.0, 140.0), (24.5, 27.5)),
    ("Tempofahrt", 0.15, 10, (30.0, 50.0), (30.0, 34.0)),
    ("Rolle locker", 0.15, -14, (20.0, 35.0), (22.0, 25.0)),
)

SWIM_TYPES = (
    # name, share, hr offset, distance range km, pace range min/100 m
    ("Becken locker", 0.55, -6, (1.5, 2.5), (2.05, 2.35)),
    ("Intervalle", 0.30, 10, (2.0, 3.2), (1.80, 2.05)),
    ("Freiwasser", 0.15, 0, (1.5, 3.8), (1.95, 2.25)),
)


def _generate(kind: str, types: tuple, chance: float, base_hr: float, seed: int, years: float, today: date | None) -> list:
    rng = random.Random(seed)
    end = today or date(2026, 11, 19)
    start = end - timedelta(days=round(365 * years))
    weights = [t[1] for t in types]
    out: list[dict] = []
    day = start
    while day <= end:
        summer = math.sin(2 * math.pi * (day.timetuple().tm_yday - 100) / 365)  # 1 in July, -1 in January
        p = chance * (1 + 0.6 * summer) if kind == "bike" else chance
        if rng.random() < p:
            name, _, hr_offset, dist_range, metric_range = rng.choices(types, weights)[0]
            progress = (day - start).days / max(1, (end - start).days)
            avg_hr = base_hr - 5 * progress + hr_offset + 2.5 * summer + rng.gauss(0, 4)
            distance = rng.uniform(*dist_range)
            started = datetime.combine(day, time(hour=rng.choice((6, 7, 17, 18)), minute=rng.randrange(60)))
            item = {
                "id": f"demo-{kind}-{len(out) + 1}",
                "sport": kind,
                "start": started.isoformat(),
                "name": name,
                "avg_hr": round(max(100.0, min(180.0, avg_hr)), 1),
                "distance_km": round(distance, 2),
            }
            if kind == "bike":
                speed = rng.uniform(*metric_range) + 1.5 * progress
                item["duration_min"] = round(distance / speed * 60, 1)
                item["speed_kmh"] = round(speed, 2)
            else:
                pace = rng.uniform(*metric_range) - 0.12 * progress
                item["duration_min"] = round(distance * 10 * pace, 1)
                item["pace_min_100m"] = round(pace, 3)
            out.append(item)
        day += timedelta(days=1)
    _add_garmin_extras(out, start, end, (52.0, 55.0) if kind == "bike" else None)
    return out


_TYPE_OF_NAME = {"Rolle locker": "virtual_ride", "Freiwasser": "open_water_swimming"}
_SPORT_TYPE = {"run": "running", "bike": "road_biking", "swim": "lap_swimming"}


def _races(end: date) -> list[dict]:
    """A few races for the prediction: 10 km and half marathons, an Olympic and a 70.3 triathlon
    (parts with a common race id, like Garmin's multisport activities). Own RNG."""
    rng = random.Random(77)
    out: list[dict] = []

    def add(day: date, sport: str, name: str, km: float, minutes: float, hr: float, multi: str | None = None, hour: int = 9) -> None:
        item = {
            "id": f"demo-race-{len(out) + 1}", "sport": sport, "start": datetime.combine(day, time(hour=hour)).isoformat(),
            "name": name, "avg_hr": hr, "distance_km": km, "duration_min": round(minutes, 1), "race": True,
            "type": {"run": "running", "bike": "road_biking", "swim": "open_water_swimming"}[sport],
        }
        if sport == "run":
            item["pace_min_km"] = item["gap_min_km"] = round(minutes / km, 3)
        elif sport == "bike":
            item["speed_kmh"] = round(km / minutes * 60, 2)
        else:
            item["pace_min_100m"] = round(minutes / km / 10, 3)
        if multi:
            item["multi"] = multi
        out.append(item)

    def progress(day: date) -> float:
        return max(0.0, min(1.0, 1 - (end - day).days / (3 * 365)))

    for back in (900, 720, 560, 380, 200, 40):
        day = end - timedelta(days=back)
        p = progress(day)
        add(day, "run", "Stadtlauf 10 km", 10.0, 10 * (5.25 - 0.3 * p + rng.gauss(0, 0.06)), round(172 + rng.gauss(0, 2), 1))
    for back in (800, 450, 90):
        day = end - timedelta(days=back)
        p = progress(day)
        add(day, "run", "Halbmarathon", 21.1, 21.1 * (5.6 - 0.3 * p + rng.gauss(0, 0.06)), round(168 + rng.gauss(0, 2), 1))
    for back, name, legs in ((530, "Triathlon Olympisch", (1.5, 40.0, 10.0)), (170, "Triathlon 70.3", (1.9, 90.0, 21.1))):
        day = end - timedelta(days=back)
        multi = f"demo-multi-{back}"
        swim, bike, run = legs
        long = run > 15
        add(day, "swim", name, swim, swim * 10 * (2.15 if long else 2.05), 150.0, multi, 8)
        add(day, "bike", name, bike, bike / (29.0 if long else 31.0) * 60, 152.0 if long else 160.0, multi, 9)
        add(day, "run", name, run, run * (6.0 if long else 5.35), 158.0 if long else 168.0, multi, 12 if long else 10)
    return out


def generate_activities(*, today: date | None = None) -> list[dict]:
    """Runs (about four a week), rides (more in summer) and swims for the last few years, sorted by start."""
    items = (
        generate_runs(today=today)
        + _generate("bike", RIDE_TYPES, 0.22, 138, 41, 2.5, today)
        + _generate("swim", SWIM_TYPES, 0.16, 136, 53, 2.0, today)
    )
    for item in items:
        item["type"] = _TYPE_OF_NAME.get(item["name"], _SPORT_TYPE[item["sport"]])
    items += _races(today or date(2026, 11, 19))
    return sorted(items, key=lambda r: r["start"])


def generate_predictions(*, today: date | None = None) -> dict:
    """Garmin-like run predictions for the demo (weekly, 2 years) and a cycling FTP."""
    rng = random.Random(91)
    end = today or date(2026, 11, 19)
    run = []
    for week in range(104, -1, -1):
        day = end - timedelta(days=7 * week)
        p = 1 - week / 104
        season = math.sin(2 * math.pi * (day.timetuple().tm_yday - 100) / 365)
        t5 = 25.5 * 60 - 90 * p - 25 * season + rng.gauss(0, 6)
        run.append({"date": day.isoformat(), "5k": round(t5), "10k": round(t5 * 2.1), "hm": round(t5 * 4.75), "m": round(t5 * 10.4)})
    return {"available": True, "run": run, "ftp_bike": {"watts": 215, "date": (end - timedelta(days=20)).isoformat()}, "rest_hr": 50}
