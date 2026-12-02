"""Deterministic synthetic run, ride and swim data shown until a Garmin key is set."""

from __future__ import annotations

import math
import random
from datetime import date, datetime, time, timedelta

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
    return runs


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
    return out


def generate_activities(*, today: date | None = None) -> list[dict]:
    """Runs (about four a week), rides (more in summer) and swims for the last few years, sorted by start."""
    items = (
        generate_runs(today=today)
        + _generate("bike", RIDE_TYPES, 0.22, 138, 41, 2.5, today)
        + _generate("swim", SWIM_TYPES, 0.16, 136, 53, 2.0, today)
    )
    return sorted(items, key=lambda r: r["start"])
