import base64
import json
from datetime import date

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import Database
from app.garmin import HR_ZONES_PATH, TOKEN_PATH, GarminAuthError, GarminClient, parse_activity, parse_hr_zones
from app.main import create_app
from app.sync import sync_once

API_KEY = "test-key-not-real"


def jwt(exp: int) -> str:
    payload = base64.urlsafe_b64encode(json.dumps({"exp": exp}).encode()).decode().rstrip("=")
    return f"header.{payload}.sig"


def activity(i: int, day: str, hr: float | None = 140.0, name: str = "Lauf") -> dict:
    item = {
        "activityId": 1000 + i,
        "activityName": name,
        "startTimeLocal": f"{day} 07:00:00",
        "startTimeGMT": f"{day} 06:00:00",
        "activityType": {"typeKey": "running"},
        "distance": 10000.0,
        "duration": 3000.0,
    }
    if hr is not None:
        item["averageHR"] = hr
    return item


class FakeGarmin:
    """Serves the token endpoint and the activity search (newest first)."""

    def __init__(self, activities: list[dict]):
        self.activities = sorted(activities, key=lambda a: a["startTimeLocal"], reverse=True)
        self.token_requests = 0
        self.search_params: list[dict] = []
        self.revoke_next = False
        self.token_status = 200
        self.zones_status = 200
        self.zones = [
            {"sport": "DEFAULT", "trainingMethod": "HR_MAX", "zone1Floor": 90, "zone2Floor": 110, "zone3Floor": 130,
             "zone4Floor": 150, "zone5Floor": 170, "maxHeartRateUsed": 190},
            {"sport": "RUNNING", "trainingMethod": "HR_MAX", "zone1Floor": 95, "zone2Floor": 114, "zone3Floor": 133,
             "zone4Floor": 152, "zone5Floor": 171, "maxHeartRateUsed": 190},
        ]

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            assert request.method == "POST"
            assert request.headers["authorization"] == f"ApiKey {API_KEY}"
            self.token_requests += 1
            if self.token_status != 200:
                return httpx.Response(self.token_status, text="nope")
            return httpx.Response(200, text=jwt(2_000_000_000 + self.token_requests))
        assert request.headers["authorization"].startswith("Bearer header.")
        if self.revoke_next:
            self.revoke_next = False
            return httpx.Response(401)
        if request.url.path == HR_ZONES_PATH:
            return httpx.Response(self.zones_status, json=self.zones if self.zones_status == 200 else {})
        params = dict(request.url.params)
        self.search_params.append(params)
        assert params["activityType"] == "running"
        items = self.activities
        if "startDate" in params:
            items = [a for a in items if params["startDate"] <= a["startTimeLocal"][:10] <= params["endDate"]]
        start, limit = int(params["start"]), int(params["limit"])
        return httpx.Response(200, json=items[start : start + limit])

    def client(self) -> GarminClient:
        return GarminClient(API_KEY, transport=httpx.MockTransport(self.handler), clock=lambda: 1_900_000_000)


@pytest.fixture
def db(tmp_path):
    database = Database(tmp_path / "garmin.sqlite3")
    database.init()
    return database


def test_parse_activity_maps_fields_and_rejects_incomplete_items():
    row = parse_activity(activity(1, "2026-11-01"))
    assert row["activity_id"] == "1001"
    assert row["avg_hr"] == 140.0
    assert row["distance_m"] == 10000.0
    assert row["type_key"] == "running"
    assert parse_activity({"activityName": "ohne id"}) is None
    assert parse_activity(activity(2, "2026-11-01", hr=None))["avg_hr"] is None


def test_first_sync_backfills_all_pages_then_switches_to_incremental(db):
    fake = FakeGarmin([activity(i, f"2026-{1 + i // 28:02d}-{1 + i % 28:02d}") for i in range(7)])
    with fake.client() as client:
        result = sync_once(client, db, page_size=3, today=date(2026, 11, 19))
    assert result == {"ok": True, "fetched": 7, "changed": 7, "backfill": True}
    assert [p["start"] for p in fake.search_params] == ["0", "3", "6"]
    assert all("startDate" not in p for p in fake.search_params)
    state = db.get_state()
    assert state["backfill_complete"] == "1"
    assert state["data_version"] == "1"
    assert fake.token_requests == 1

    fake.search_params.clear()
    fake.activities.insert(0, activity(99, "2026-11-18", hr=150.0))
    with fake.client() as client:
        result = sync_once(client, db, page_size=3, today=date(2026, 11, 19))
    assert result["changed"] == 1
    assert fake.search_params[0]["startDate"] == "2026-01-04"  # latest stored run minus overlap
    assert fake.search_params[0]["endDate"] == "2026-11-20"
    assert db.get_state()["data_version"] == "2"


def test_unchanged_resync_keeps_data_version(db):
    fake = FakeGarmin([activity(1, "2026-11-10")])
    with fake.client() as client:
        sync_once(client, db, page_size=10)
        result = sync_once(client, db, page_size=10)
    assert result["changed"] == 0
    assert db.get_state()["data_version"] == "1"
    assert fake.token_requests == 1  # token reused within its lifetime


def test_edited_activity_is_updated(db):
    fake = FakeGarmin([activity(1, "2026-11-10", name="Alt")])
    with fake.client() as client:
        sync_once(client, db, page_size=10)
        fake.activities[0]["activityName"] = "Neu"
        assert sync_once(client, db, page_size=10)["changed"] == 1
    assert db.runs()[0]["name"] == "Neu"


def test_revoked_token_is_replaced_once(db):
    fake = FakeGarmin([activity(1, "2026-11-10")])
    fake.revoke_next = True
    with fake.client() as client:
        assert sync_once(client, db, page_size=10)["ok"] is True
    assert fake.token_requests == 2


def test_invalid_key_is_recorded_without_leaking_secrets(db):
    fake = FakeGarmin([activity(1, "2026-11-10")])
    fake.token_status = 401
    with fake.client() as client:
        result = sync_once(client, db, page_size=10)
        with pytest.raises(GarminAuthError):
            client.search_activities(start=0, limit=1)
    assert result["ok"] is False
    error = db.get_state()["last_error"]
    assert "abgelaufen" in error
    assert API_KEY not in error and "nope" not in error
    assert db.get_state().get("backfill_complete") is None


def test_runs_api_prefers_grade_adjusted_pace(tmp_path):
    database = Database(tmp_path / "g.sqlite3")
    database.init()
    item = activity(1, "2026-11-10")
    item["averageSpeed"] = 1000 / 360  # 6:00 min/km
    item["avgGradeAdjustedSpeed"] = 1000 / 330  # 5:30 min/km
    database.upsert_activities([parse_activity(item)])
    run = database.runs()[0]
    assert run["pace_min_km"] == 6.0
    assert run["gap_min_km"] == 5.5


def test_runs_api_serves_synced_runs_with_hr_only(tmp_path):
    settings = Settings(data_source="garmin", database_path=tmp_path / "g.sqlite3", sync_enabled=False)
    database = Database(settings.database_path)
    database.init()
    rows = [parse_activity(activity(1, "2026-11-10")), parse_activity(activity(2, "2026-11-11", hr=None))]
    database.upsert_activities(rows)
    database.set_state(data_version="1", last_success="2026-11-19T20:00:00Z")

    with TestClient(create_app(settings)) as client:
        body = client.get("/api/runs").json()
        status = client.get("/api/status").json()
    assert body["source"] == "garmin"
    assert body["version"] == "1"
    assert body["runs"] == [
        {
            "id": "1001",
            "start": "2026-11-10T07:00:00",
            "name": "Lauf",
            "avg_hr": 140.0,
            "distance_km": 10.0,
            "duration_min": 50.0,
            "pace_min_km": 5.0,  # from distance/duration: no averageSpeed in the fixture
            "gap_min_km": 5.0,
        }
    ]
    assert status == {"source": "garmin", "version": "1", "last_success": "2026-11-19T20:00:00Z", "error": None}


def test_parse_hr_zones_prefers_running_and_validates():
    zones = parse_hr_zones(FakeGarmin([]).zones)
    assert zones == {"method": "HR_MAX", "floors": [95, 114, 133, 152, 171], "max": 190}
    assert parse_hr_zones([{"sport": "DEFAULT", "zone1Floor": 90}]) is None
    assert parse_hr_zones({"not": "a list"}) is None


def test_sync_stores_hr_zones_and_bumps_version_when_they_change(db):
    fake = FakeGarmin([activity(1, "2026-11-10")])
    with fake.client() as client:
        sync_once(client, db, page_size=10)
        assert json.loads(db.get_state()["hr_zones"])["floors"] == [95, 114, 133, 152, 171]
        assert db.get_state()["data_version"] == "1"
        fake.zones[1]["zone3Floor"] = 135
        sync_once(client, db, page_size=10)
    assert json.loads(db.get_state()["hr_zones"])["floors"][2] == 135
    assert db.get_state()["data_version"] == "2"


def test_hr_zone_failure_keeps_old_zones_and_sync_succeeds(db):
    fake = FakeGarmin([activity(1, "2026-11-10")])
    with fake.client() as client:
        sync_once(client, db, page_size=10)
        fake.zones_status = 500
        result = sync_once(client, db, page_size=10)
    assert result["ok"] is True
    assert db.get_state().get("last_error") is None
    assert json.loads(db.get_state()["hr_zones"])["floors"][0] == 95


def test_runs_api_includes_hr_zones(tmp_path):
    settings = Settings(data_source="garmin", database_path=tmp_path / "g.sqlite3", sync_enabled=False)
    database = Database(settings.database_path)
    database.init()
    database.set_state(hr_zones=json.dumps({"method": "HR_MAX", "floors": [95, 114, 133, 152, 171], "max": 190}))
    with TestClient(create_app(settings)) as client:
        body = client.get("/api/runs").json()
        status = client.get("/api/status").json()
    assert body["hr_zones"]["floors"] == [95, 114, 133, 152, 171]
    assert "hr_zones" not in status
