"""Deterministic synthetic running data used until the Garmin sync exists."""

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
