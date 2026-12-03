"""Golden values for the server-side unit conversions (Garmin -> browser) and the demo data."""

import pytest

from app.demo_data import generate_runs
from app.garmin import _number, _pace, activity_from_item, zone_seconds


@pytest.mark.parametrize(
    ("speed", "metres", "expected"),
    [
        (1000 / 300, 1000, 5.0),  # 3.33 m/s = 5:00 min/km
        (2.5, 1000, 6.667),  # 6:40 min/km, rounded to 3 places
        (100 / 105, 100, 1.75),  # swim: 1:45 min/100 m
        (0, 1000, None),
        (None, 1000, None),
        ("x", 1000, None),
        (True, 1000, None),  # a bool is no number
        (-3, 1000, None),
    ],
)
def test_pace_from_speed(speed, metres, expected):
    assert _pace(speed, metres) == expected


def test_numbers_are_positive_floats_only():
    assert _number("12.5") == 12.5
    assert _number(0) is None and _number(-1) is None and _number(False) is None and _number([]) is None


def test_zone_seconds_round_and_fill_missing_zones():
    item = {"hrTimeInZone_1": 10.04, "hrTimeInZone_2": 600, "hrTimeInZone_3": -5, "hrTimeInZone_4": True}
    assert zone_seconds(item) == [10.0, 600.0, 0.0, 0.0, 0.0]
    assert zone_seconds({}) is None
    assert zone_seconds({f"hrTimeInZone_{i}": 0 for i in range(1, 6)}) is None  # all zero: no data


def base(**extra):
    return {"activityId": 1, "startTimeLocal": "2026-11-10 07:00:00", "averageHR": 140, **extra}


def test_speed_falls_back_to_distance_over_duration_per_sport():
    # 21.0975 km in 1:45:00 -> 4:58.6 min/km
    run = activity_from_item(base(distance=21097.5, duration=6300.0))
    assert run["pace_min_km"] == round(6300 / 60 / 21.0975, 3) == 4.977
    assert run["gap_min_km"] == run["pace_min_km"]  # no grade adjusted speed: real pace
    assert run["distance_km"] == 21.1 and run["duration_min"] == 105.0
    bike = activity_from_item(base(distance=45000.0, duration=5400.0), "bike")
    assert bike["speed_kmh"] == 30.0
    swim = activity_from_item(base(distance=1500.0, duration=1800.0), "swim")
    assert swim["pace_min_100m"] == 2.0
    # averageSpeed wins over distance / duration (Garmin's moving speed)
    assert activity_from_item(base(distance=10000.0, duration=3600.0, averageSpeed=1000 / 300))["pace_min_km"] == 5.0
    # no distance at all: no y value, the browser drops it
    assert activity_from_item(base(duration=3600.0))["pace_min_km"] is None
    assert activity_from_item(base(duration=3600.0), "bike")["speed_kmh"] is None


def test_extras_are_rounded_and_scaled():
    out = activity_from_item(base(distance=10000.0, duration=3000.0, avgStrideLength=118.456, averageRunningCadenceInStepsPerMinute=171.236, calories=601.499))
    assert out["stride_m"] == 1.18  # cm -> m
    assert out["cadence"] == 171.24 and out["calories"] == 601.5


def test_demo_data_is_internally_consistent():
    """The demo shows the app's calculations; its activities must not contradict themselves."""
    runs = generate_runs()
    assert runs
    for r in runs:
        assert r["pace_min_km"] == pytest.approx(r["duration_min"] / r["distance_km"], rel=0.02), r["id"]
        assert r["gap_min_km"] <= r["pace_min_km"] + 1e-9  # grade adjusted is never slower here
        if "zone_s" in r:
            assert sum(r["zone_s"]) / 60 == pytest.approx(r["duration_min"], abs=1)
        if "max_hr" in r:
            assert r["max_hr"] > r["avg_hr"]
