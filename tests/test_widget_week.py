from datetime import date, datetime, timezone

from widget.garmin_week import expand_multisport, sport_of_type, weekly

NOW = datetime(2027, 1, 2, 12, tzinfo=timezone.utc)


def act(i, key, day, km, minutes):
    return {"activityId": i, "activityType": {"typeKey": key}, "startTimeLocal": f"{day} 08:00:00",
            "distance": km * 1000, "duration": minutes * 60}


def test_weeks_run_monday_to_sunday():
    items = [
        act(1, "road_biking", "2026-12-28", 40, 90),
        act(2, "virtual_ride", "2027-01-01", 20, 40),
        act(3, "trail_running", "2026-12-27", 10, 60),
        act(4, "lap_swimming", "2026-12-30", 2.05, 45),
        act(4, "lap_swimming", "2026-12-30", 2.05, 45),  # listed twice
        act(5, "strength_training", "2026-12-30", 0, 30),
        act(6, "running", "2026-11-08", 5, 30),  # older than eight weeks
    ]
    weeks = weekly(items, date(2027, 1, 2), NOW)["weeks"]
    assert len(weeks) == 8 and weeks[0]["start"] == "2026-11-09"
    last, this = weeks[-2:]
    assert (last["start"], this["start"]) == ("2026-12-21", "2026-12-28")
    assert last["run"] == {"min": 60, "km": 10.0, "count": 1}
    assert this["bike"] == {"min": 130, "km": 60.0, "count": 2}
    assert this["swim"] == {"min": 45, "km": 2.05, "count": 1}
    assert this["run"] == {"min": 0, "km": 0.0, "count": 0}


def test_race_counts_as_its_legs():
    legs = {
        9: {"metadataDTO": {"childIds": [10, 11]}},
        10: {"activityTypeDTO": {"typeKey": "open_water_swimming"}, "summaryDTO": {"distance": 1900, "duration": 2400}},
        11: {"activityTypeDTO": {"typeKey": "transition_v2"}, "summaryDTO": {"distance": 200, "duration": 300}},
    }
    items = expand_multisport([act(9, "multi_sport", "2026-12-29", 113, 330)], legs.get)
    this = weekly(items, date(2027, 1, 2), NOW)["weeks"][-1]
    assert this["swim"] == {"min": 40, "km": 1.9, "count": 1}
    assert this["run"]["count"] == this["bike"]["count"] == 0


def test_sport_of_type():
    assert sport_of_type("virtual_ride") == "bike"
    assert sport_of_type("transition_v2") is None
    assert sport_of_type(None) is None
