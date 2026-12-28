from datetime import date, datetime, timedelta

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.garmin import activity_from_item
from app.main import create_app
from app.weather import WeatherError, day_ranges, mean_temperature, temperatures

TODAY = date(2026, 12, 28)


class FakeWeather:
    """Temperature = hour of the day."""

    def __init__(self, status: int = 200):
        self.status = status
        self.requests: list[httpx.URL] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request.url)
        p = request.url.params
        first, last = date.fromisoformat(p["start_date"]), date.fromisoformat(p["end_date"])
        times = [datetime(first.year, first.month, first.day) + timedelta(hours=h) for h in range(((last - first).days + 1) * 24)]
        return httpx.Response(self.status, json={"hourly": {
            "time": [t.strftime("%Y-%m-%dT%H:%M") for t in times], "temperature_2m": [float(t.hour) for t in times]}})

    def client(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self.handler))


def item(i: str, start: str, minutes: float = 60, lat: float = 50.9, lon: float = 7.0) -> dict:
    return {"id": i, "lat": lat, "lon": lon, "start": datetime.fromisoformat(start), "minutes": minutes}


def test_mean_is_linear_between_hours_and_needs_every_hour():
    hours = {datetime(2026, 7, 1, 7): 10.0, datetime(2026, 7, 1, 8): 14.0}
    assert mean_temperature(hours, datetime(2026, 7, 1, 7), 60) == 12.0
    assert mean_temperature(hours, datetime(2026, 7, 1, 7, 30), 0) == 12.0
    assert mean_temperature(hours, datetime(2026, 7, 1, 7, 30), 60) is None


def test_day_ranges_split_at_long_gaps():
    assert day_ranges({date(2026, 1, 1), date(2026, 1, 20), date(2026, 6, 1)}) == [
        (date(2026, 1, 1), date(2026, 1, 20)), (date(2026, 6, 1), date(2026, 6, 1))]


def test_one_request_per_place_and_recent_days_from_the_forecast_api():
    fake = FakeWeather()
    with fake.client() as http:
        out = temperatures(http, [item("a", "2026-07-01T07:00"), item("b", "2026-07-10T18:00"),
                                  item("c", "2026-07-05T07:00", lat=48.1), item("d", "2026-12-27T09:00")], TODAY)
    assert out == {"values": {"a": 7.5, "b": 18.5, "c": 7.5, "d": 9.5}, "partial": False}
    assert [u.host for u in fake.requests] == ["archive-api.open-meteo.com"] * 2 + ["api.open-meteo.com"]


def test_run_over_midnight():
    with FakeWeather().client() as http:
        assert temperatures(http, [item("a", "2026-07-01T23:30", 60)], TODAY)["values"]["a"] is not None


def test_failure_is_sanitised():
    with FakeWeather(500).client() as http, pytest.raises(WeatherError, match="HTTP 500"):
        temperatures(http, [item("a", "2026-07-01T07:00")], TODAY)


def test_endpoint_never_sends_an_exact_place():
    fake = FakeWeather()
    client = TestClient(create_app(Settings(), transport=httpx.MockTransport(fake.handler)))
    body = {"items": [{"id": "1", "lat": 50.93847, "lon": 6.95999, "start": "2026-07-01T07:00:00", "minutes": 60}]}
    assert client.post("/api/weather", json=body).json()["values"] == {"1": 7.5}
    assert fake.requests[0].params["latitude"] == "50.9" and fake.requests[0].params["longitude"] == "7.0"
    assert client.post("/api/weather", json={"items": []}).status_code == 422


def test_only_outdoor_runs_and_rides_carry_a_rounded_place():
    raw = {"activityId": 1, "startTimeLocal": "2026-07-01 07:00:00", "averageHR": 140, "startLatitude": 50.93847, "startLongitude": 6.95999}
    assert activity_from_item(raw, "run")["place"] == [50.9, 7.0]
    assert "place" not in activity_from_item(raw, "swim")
    assert "place" not in activity_from_item(raw | {"activityType": {"typeKey": "treadmill_running"}}, "run")
    assert "place" not in activity_from_item(raw | {"startLatitude": None}, "run")
