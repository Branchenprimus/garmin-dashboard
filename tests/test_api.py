import base64
import json
import logging
from datetime import date

import httpx
from fastapi.testclient import TestClient

from app.config import Settings
from app.demo_data import generate_activities, generate_runs
from app.garmin import (
    ACTIVITY_PATH, DEVICES_PATH, HR_ZONES_PATH, LAST_USED_PATH, PRIMARY_DEVICE_PATH, TOKEN_PATH, activity_from_item, device_fields,
    device_name, nested_device_name, parse_hr_zones, run_from_activity,
)
from app.main import app, create_app

API_KEY = "test-key-not-real"


def jwt(exp: int) -> str:
    payload = base64.urlsafe_b64encode(json.dumps({"exp": exp}).encode()).decode().rstrip("=")
    return f"header.{payload}.sig"


def activity(i: int, day: str, hr: float | None = 140.0, name: str = "Lauf", kind: str = "running") -> dict:
    item = {
        "activityId": 1000 + i,
        "activityName": name,
        "startTimeLocal": f"{day} 07:00:00",
        "activityType": {"typeKey": kind},
        "distance": 10000.0,
        "duration": 3000.0,
    }
    if hr is not None:
        item["averageHR"] = hr
    return item


class FakeGarmin:
    """Token endpoint, activity search (newest first) and HR zones."""

    def __init__(self, activities: list[dict]):
        self.activities = sorted(activities, key=lambda a: a["startTimeLocal"], reverse=True)
        self.details: dict[str, dict] = {}
        self.streams: dict[str, dict | int] = {}
        self.token_requests = 0
        self.search_params: list[dict] = []
        self.token_status = 200
        self.zones_status = 200
        self.devices_status = 200
        self.last_used_status = 404
        self.last_used = {"userDeviceId": 8, "lastUsedDeviceName": "Forerunner 265"}
        self.primary_status = 404
        self.primary = {"PrimaryTrainingDevice": {"deviceId": 8}, "RegisteredDevices": [{"deviceId": 8, "displayName": "Primäre Uhr"}]}
        self.devices = [
            {"deviceId": 7, "displayName": "Alte Uhr", "productDisplayName": "Forerunner 245"},
            {"deviceId": 8, "displayName": "Jans Forerunner", "productDisplayName": "Forerunner 265",
             "primaryActivityTrackerIndicator": True},
        ]
        self.zones = [
            {"sport": "RUNNING", "trainingMethod": "HR_MAX", "zone1Floor": 95, "zone2Floor": 114, "zone3Floor": 133,
             "zone4Floor": 152, "zone5Floor": 171, "maxHeartRateUsed": 190},
        ]

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == TOKEN_PATH:
            assert request.headers["authorization"] == f"ApiKey {API_KEY}"
            self.token_requests += 1
            if self.token_status != 200:
                return httpx.Response(self.token_status, text="secret-body")
            return httpx.Response(200, text=jwt(2_000_000_000))
        assert request.headers["authorization"].startswith("Bearer header.")
        if request.url.path == DEVICES_PATH:
            return httpx.Response(self.devices_status, json=self.devices if self.devices_status == 200 else {})
        if request.url.path == LAST_USED_PATH:
            return httpx.Response(self.last_used_status, json=self.last_used if self.last_used_status == 200 else {})
        if request.url.path == PRIMARY_DEVICE_PATH:
            return httpx.Response(self.primary_status, json=self.primary if self.primary_status == 200 else {})
        if request.url.path == HR_ZONES_PATH:
            return httpx.Response(self.zones_status, json=self.zones if self.zones_status == 200 else {})
        if request.url.path.startswith(ACTIVITY_PATH + "/") and request.url.path.endswith("/details"):
            streams = self.streams.get(request.url.path.split("/")[-2])
            if streams == 429:
                return httpx.Response(429, json={})
            return httpx.Response(200 if streams else 404, json=streams or {})
        if request.url.path.startswith(ACTIVITY_PATH + "/"):
            detail = self.details.get(request.url.path.rsplit("/", 1)[1])
            return httpx.Response(200 if detail else 404, json=detail or {})
        params = dict(request.url.params)
        self.search_params.append(params)
        items = [a for a in self.activities if a["activityType"]["typeKey"] == params["activityType"]]
        if "startDate" in params:
            items = [a for a in items if params["startDate"] <= a["startTimeLocal"][:10] <= params["endDate"]]
        start, limit = int(params["start"]), int(params["limit"])
        return httpx.Response(200, json=items[start : start + limit])

    def app(self, page_size: int = 2) -> TestClient:
        return TestClient(create_app(Settings(page_size=page_size), transport=httpx.MockTransport(self.handler)))


def test_index_sets_security_headers():
    response = TestClient(app).get("/")
    assert response.status_code == 200
    assert "frame-ancestors 'none'" in response.headers["content-security-policy"]
    assert response.headers["x-robots-tag"] == "noindex, nofollow"


def test_body_sources_are_the_only_extra_connect_origins():
    from app.config import parse_origins

    assert parse_origins("https://health.example.org/, http://192.168.1.5:8790 ftp://x *  https://a.b/path") == (
        "https://health.example.org",
        "http://192.168.1.5:8790",
    )
    csp = TestClient(create_app(Settings(body_origins=("https://health.example.org",)))).get("/").headers["content-security-policy"]
    assert "connect-src 'self' https://health.example.org;" in csp
    plain = TestClient(app).get("/").headers["content-security-policy"]
    assert "connect-src 'self';" in plain


def test_favicons_are_served_for_browsers_that_skip_svg():
    client = TestClient(app)
    for path, kind in [("/favicon.ico", "image/x-icon"), ("/apple-touch-icon.png", "image/png"),
                       ("/static/favicon-32.png", "image/png"), ("/static/favicon.svg", "image/svg+xml")]:
        response = client.get(path)
        assert response.status_code == 200, path
        assert response.headers["content-type"].startswith(kind), path
    html = client.get("/").text
    assert 'rel="apple-touch-icon"' in html and "favicon-32.png" in html


def test_demo_endpoint_returns_runs_and_zones_without_caching():
    response = TestClient(app).get("/api/demo")
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body["source"] == "demo"
    sports = {r["sport"] for r in body["runs"]}
    assert sports == {"run", "bike", "swim"}
    assert sum(r["sport"] == "run" for r in body["runs"]) > 100
    assert body["hr_zones"]["run"]["floors"] == [95, 114, 133, 152, 171]
    assert set(body["hr_zones"]) == {"run", "bike", "swim"}


def test_demo_data_is_deterministic_and_sorted():
    runs = generate_activities()
    assert runs == generate_activities()
    assert [r["start"] for r in runs] == sorted(r["start"] for r in runs)
    assert len({r["id"] for r in runs}) == len(runs)
    assert all(r["sport"] == "run" for r in generate_runs())


def test_run_from_activity_maps_fields_and_skips_runs_without_hr():
    item = activity(1, "2026-11-10")
    item["averageSpeed"] = 1000 / 360  # 6:00 min/km
    item["avgGradeAdjustedSpeed"] = 1000 / 330  # 5:30 min/km
    assert run_from_activity(item) == {
        "id": "1001",
        "sport": "run",
        "start": "2026-11-10T07:00:00",
        "name": "Lauf",
        "avg_hr": 140.0,
        "distance_km": 10.0,
        "duration_min": 50.0,
        "pace_min_km": 6.0,
        "gap_min_km": 5.5,
        "type": "running",
    }
    # without speed fields: pace from distance and duration
    assert run_from_activity(activity(2, "2026-11-10"))["pace_min_km"] == 5.0
    assert run_from_activity(activity(3, "2026-11-10", hr=None)) is None
    assert run_from_activity({"activityName": "ohne id"}) is None


def test_garmin_extras_only_when_present():
    item = activity(6, "2026-11-10") | {"vO2MaxValue": 52.0, "aerobicTrainingEffect": 3.14159, "elevationGain": 0}
    out = run_from_activity(item)
    assert out["vo2max"] == 52.0 and out["te_aerobic"] == 3.14
    assert "elevation_m" not in out and "training_load" not in out


def test_extra_fields_per_sport():
    run = activity(7, "2026-11-10") | {"calories": 612.0, "maxHR": 171.0, "averageRunningCadenceInStepsPerMinute": 168.4, "avgStrideLength": 112.5, "avgPower": 280.0, "averageBikingCadenceInRevPerMinute": 90.0}
    out = run_from_activity(run)
    assert out["calories"] == 612.0 and out["max_hr"] == 171.0 and out["power_w"] == 280.0
    assert out["cadence"] == 168.4 and out["stride_m"] == 1.12
    ride = activity(8, "2026-11-10", kind="cycling") | {"averageBikingCadenceInRevPerMinute": 88.0, "avgStrideLength": 100.0}
    bike = activity_from_item(ride, "bike")
    assert bike["cadence"] == 88.0 and "stride_m" not in bike and "calories" not in bike
    swim = activity_from_item(activity(9, "2026-11-10", kind="lap_swimming") | {"averageSwolf": 42.0}, "swim")
    assert swim["swolf"] == 42.0 and "cadence" not in swim


def test_bike_and_swim_metrics():
    ride = activity(4, "2026-11-10", kind="cycling") | {"distance": 60000.0, "duration": 7200.0}
    assert activity_from_item(ride, "bike")["speed_kmh"] == 30.0
    assert "pace_min_km" not in activity_from_item(ride, "bike")
    swim = activity(5, "2026-11-10", kind="swimming") | {"distance": 2000.0, "duration": 2400.0, "averageSpeed": 100 / 120}
    out = activity_from_item(swim, "swim")
    assert out["pace_min_100m"] == 2.0  # 2:00 min/100 m
    assert out["distance_km"] == 2.0 and out["sport"] == "swim"


def test_parse_hr_zones_per_sport_with_default_fallback():
    run = {"method": "HR_MAX", "floors": [95, 114, 133, 152, 171], "max": 190}
    assert parse_hr_zones(FakeGarmin([]).zones) == {"run": run, "bike": None, "swim": None}
    default = {"sport": "DEFAULT", "zone1Floor": 90, "zone2Floor": 108, "zone3Floor": 126, "zone4Floor": 144, "zone5Floor": 162}
    cycling = dict(default, sport="CYCLING", zone1Floor=91)
    zones = parse_hr_zones(FakeGarmin([]).zones + [default, cycling])
    assert zones["run"] == run
    assert zones["bike"]["floors"][0] == 91
    assert zones["swim"]["floors"][0] == 90
    assert parse_hr_zones([{"sport": "DEFAULT", "zone1Floor": 90}]) is None
    assert parse_hr_zones({"not": "a list"}) is None


def test_check_accepts_valid_key_and_rejects_invalid_without_leaking():
    fake = FakeGarmin([])
    with fake.app() as client:
        assert client.post("/api/garmin/check", json={"key": API_KEY}).json() == {"ok": True}
        fake.token_status = 401
        res = client.post("/api/garmin/check", json={"key": API_KEY})
    assert res.status_code == 401
    assert "abgelaufen" in res.json()["error"]
    assert API_KEY not in res.text and "secret-body" not in res.text


def test_check_rejects_malformed_key():
    with FakeGarmin([]).app() as client:
        assert client.post("/api/garmin/check", json={"key": "x"}).status_code == 422
        assert client.post("/api/garmin/check", json={}).status_code == 422


def test_full_sync_pages_through_history_and_returns_all_sports_with_zones():
    fake = FakeGarmin(
        [activity(i, f"2026-11-{i:02d}") for i in range(1, 6)]
        + [activity(9, "2026-11-09", hr=None)]
        + [activity(20, "2026-11-02", kind="cycling"), activity(30, "2026-11-03", kind="swimming")]
    )
    with fake.app(page_size=2) as client:
        body = client.post("/api/garmin/sync", json={"key": API_KEY}).json()
    assert body["full"] is True
    assert body["fetched"] == 8
    # sorted by start, HR only
    assert [r["id"] for r in body["runs"]] == ["1001", "1002", "1020", "1003", "1030", "1004", "1005"]
    assert [r["sport"] for r in body["runs"] if r["id"] in ("1020", "1030")] == ["bike", "swim"]
    assert {p["activityType"] for p in fake.search_params} == {"running", "cycling", "swimming", "multi_sport"}
    assert body["hr_zones"]["run"]["floors"][0] == 95
    assert all("startDate" not in p for p in fake.search_params)


def test_incremental_sync_asks_only_from_since():
    fake = FakeGarmin([activity(i, f"2026-11-{i:02d}") for i in range(1, 6)])
    with fake.app() as client:
        body = client.post("/api/garmin/sync", json={"key": API_KEY, "since": "2026-11-04"}).json()
    assert body["full"] is False
    assert [r["id"] for r in body["runs"]] == ["1004", "1005"]
    assert fake.search_params[0]["startDate"] == "2026-11-04"
    assert fake.search_params[0]["endDate"] > date.today().isoformat()


def test_sync_names_the_watch_of_the_newest_activity():
    old = activity(1, "2026-11-01") | {"deviceId": 8}
    new = activity(2, "2026-11-05") | {"deviceId": 7}
    fake = FakeGarmin([old, new])
    with fake.app() as client:
        assert client.post("/api/garmin/sync", json={"key": API_KEY}).json()["device"] == "Alte Uhr"
        fake.devices_status = 403  # no access to the device list: sync still works, no name
        res = client.post("/api/garmin/sync", json={"key": API_KEY})
    assert res.status_code == 200
    assert res.json()["device"] is None


def test_device_name_falls_back_to_last_used_and_logs_only_shapes(caplog):
    fake = FakeGarmin([activity(1, "2026-11-01")])
    fake.devices_status = 403
    fake.last_used_status = 200
    with fake.app() as client:
        assert client.post("/api/garmin/sync", json={"key": API_KEY}).json()["device"] == "Forerunner 265"
        fake.last_used = {"userDeviceId": 8}
        with caplog.at_level(logging.WARNING):
            assert client.post("/api/garmin/sync", json={"key": API_KEY}).json()["device"] is None
    log = caplog.text
    assert "HTTP 403" in log and "userDeviceId" in log  # status and field names for diagnosis
    assert API_KEY not in log and "Forerunner" not in log  # never the key or values


def test_device_name_fallbacks():
    devices = [{"deviceId": 1, "productDisplayName": "Edge 540"}, {"deviceId": 2, "displayName": " ", "productDisplayName": "fenix 8", "primaryActivityTrackerIndicator": True}]
    assert device_name(devices, 1) == "Edge 540"
    assert device_name(devices, 99) == "fenix 8"  # unknown id: primary tracker, product name
    assert device_name(devices) == "fenix 8"
    assert device_name({}, 1) is None
    assert device_name([], None) is None
    assert device_name({"devices": devices}, 1) == "Edge 540"  # wrapped list


def test_zone_failure_does_not_fail_sync():
    fake = FakeGarmin([activity(1, "2026-11-01")])
    fake.zones_status = 500
    with fake.app() as client:
        res = client.post("/api/garmin/sync", json={"key": API_KEY})
    assert res.status_code == 200
    assert res.json()["hr_zones"] is None


def test_sync_errors_map_to_status_codes():
    fake = FakeGarmin([])
    with fake.app() as client:
        fake.token_status = 429
        assert client.post("/api/garmin/sync", json={"key": API_KEY}).status_code == 429
        fake.token_status = 500
        assert client.post("/api/garmin/sync", json={"key": API_KEY}).status_code == 502


def test_key_never_reaches_logs(caplog):
    fake = FakeGarmin([activity(1, "2026-11-01")])
    fake.token_status = 401
    with caplog.at_level(logging.DEBUG), fake.app() as client:
        client.post("/api/garmin/sync", json={"key": API_KEY})
    assert API_KEY not in caplog.text


def test_check_failure_logs_the_reason_without_the_key(caplog):
    fake = FakeGarmin([])
    fake.token_status = 400
    with caplog.at_level(logging.WARNING), fake.app() as client:
        res = client.post("/api/garmin/check", json={"key": API_KEY})
    assert res.status_code == 502
    assert res.json()["error"] == "Token-Abruf fehlgeschlagen (HTTP 400)"
    assert "Token-Abruf fehlgeschlagen (HTTP 400)" in caplog.text and API_KEY not in caplog.text


def test_zone_times_only_when_garmin_has_them():
    from app.garmin import zone_seconds

    item = activity(7, "2026-11-11") | {"hrTimeInZone_1": 60, "hrTimeInZone_2": 1200.4, "hrTimeInZone_3": 0, "hrTimeInZone_4": 30}
    assert run_from_activity(item)["zone_s"] == [60.0, 1200.4, 0.0, 30.0, 0.0]
    assert "zone_s" not in run_from_activity(activity(8, "2026-11-12"))
    assert zone_seconds({f"hrTimeInZone_{i}": 0 for i in range(1, 6)}) is None  # nothing measured
    assert zone_seconds({"hrTimeInZone_1": True, "hrTimeInZone_2": -5}) is None  # no valid values


def test_sync_logs_missing_zone_times_without_values(caplog):
    fake = FakeGarmin([activity(1, "2026-11-01")])
    with caplog.at_level(logging.WARNING), fake.app() as client:
        assert client.post("/api/garmin/sync", json={"key": API_KEY, "since": None}).status_code == 200
    assert "no HR zone times" in caplog.text and API_KEY not in caplog.text


def test_demo_activities_carry_zone_times():
    for item in generate_activities()[:50]:
        assert len(item["zone_s"]) == 5 and abs(sum(item["zone_s"]) - item["duration_min"] * 60) < item["duration_min"] * 60 * 0.2


def test_device_name_from_primary_training_device_and_field_log(caplog):
    fake = FakeGarmin([activity(1, "2026-11-01") | {"deviceId": 8, "manufacturer": "GARMIN"}])
    fake.devices_status = 404
    with fake.app() as client:
        with caplog.at_level(logging.WARNING):
            assert client.post("/api/garmin/sync", json={"key": API_KEY}).json()["device"] is None
        log = caplog.text
        assert "['deviceId', 'manufacturer']" in log and "GARMIN" not in log  # field names only
        fake.primary_status = 200
        assert client.post("/api/garmin/sync", json={"key": API_KEY}).json()["device"] == "Primäre Uhr"


def test_nested_device_name_and_fields():
    data = {"a": {"deviceId": 3, "productDisplayName": "Edge 540"}, "b": [{"deviceId": 4, "displayName": "fenix"}]}
    assert nested_device_name(data, 4) == "fenix"
    assert nested_device_name(data, 99) == "Edge 540"
    assert nested_device_name({"x": 1}) is None
    assert device_fields({"deviceId": 1, "productName": "x", "distance": 2}) == ["deviceId", "productName"]
    assert device_fields(None) == []


def race_part(i: int, kind: str, **summary) -> dict:
    return {
        "activityId": 5000 + i,
        "activityTypeDTO": {"typeKey": kind},
        "summaryDTO": {"startTimeLocal": "2026-06-14T08:0%d:00.0" % i, "averageHR": 150.0, "maxHR": 170.0, **summary},
    }


def test_multisport_race_parts_join_their_sports_without_transitions():
    race = {"activityId": 4000, "activityName": "Triathlon Hamburg", "startTimeLocal": "2026-06-14 08:00:00",
            "activityType": {"typeKey": "multi_sport"}, "childIds": [5001, 5002, 5003, 5004, 5005]}
    fake = FakeGarmin([activity(1, "2026-06-10"), race])
    fake.details = {
        "5001": race_part(1, "open_water_swimming", distance=1500.0, duration=1800.0, averageSpeed=100 / 120),
        "5002": race_part(2, "transition_v2", duration=120.0),
        "5003": race_part(3, "road_biking", distance=40000.0, duration=4800.0, averageSpeed=40000 / 4800,
                          averageBikeCadence=88.0, averagePower=210.0),
        "5004": race_part(4, "transition_v2", duration=60.0),
        "5005": race_part(5, "running", distance=10000.0, duration=2700.0, averageSpeed=10000 / 2700,
                          averageRunCadence=172.0, strideLength=129.0, trainingEffect=4.1),
    }
    with fake.app() as client:
        body = client.post("/api/garmin/sync", json={"key": API_KEY}).json()
    parts = {r["id"]: r for r in body["runs"] if r["id"].startswith("50")}
    assert sorted(parts) == ["5001", "5003", "5005"]  # no transitions
    swim, bike, run = parts["5001"], parts["5003"], parts["5005"]
    assert (swim["sport"], swim["pace_min_100m"], swim["distance_km"]) == ("swim", 2.0, 1.5)
    assert (bike["sport"], bike["speed_kmh"], bike["cadence"], bike["power_w"]) == ("bike", 30.0, 88.0, 210.0)
    assert (run["sport"], run["pace_min_km"], run["cadence"], run["stride_m"], run["te_aerobic"]) == ("run", 4.5, 172.0, 1.29, 4.1)
    assert run["start"] == "2026-06-14T08:05:00" and run["name"] == "Triathlon Hamburg"
    assert "4000" not in {r["id"] for r in body["runs"]}  # the race itself is no activity
    assert {p["multi"] for p in parts.values()} == {"4000"} and swim["type"] == "open_water_swimming"


def test_multisport_parts_already_listed_are_not_added_twice():
    listed = activity(5, "2026-06-14")  # id 1005, already in the run search
    race = {"activityId": 4000, "startTimeLocal": "2026-06-14 08:00:00", "activityType": {"typeKey": "multi_sport"},
            "metadataDTO": {"childIds": [1005]}}
    fake = FakeGarmin([listed, race])
    with fake.app() as client:
        body = client.post("/api/garmin/sync", json={"key": API_KEY}).json()
    assert [r["id"] for r in body["runs"]] == ["1005"]


def test_multisport_part_ids_from_the_race_details_when_the_search_lacks_them():
    race = {"activityId": 4000, "activityName": "Ironman 70.3", "startTimeLocal": "2026-08-16 08:00:00",
            "activityType": {"typeKey": "multi_sport"}}
    fake = FakeGarmin([activity(1, "2026-08-10"), race])
    fake.details = {
        "4000": {"activityId": 4000, "metadataDTO": {"childIds": [5001, 5002]}},
        "5001": race_part(1, "open_water_swimming", distance=1900.0, duration=2850.0, averageSpeed=1900 / 2850, averageSWOLF=60.0),
        "5002": race_part(2, "running", distance=21100.0, duration=6600.0, averageSpeed=21100 / 6600) | {"activityName": "Laufen"},
    }
    with fake.app() as client:
        body = client.post("/api/garmin/sync", json={"key": API_KEY}).json()
    assert {r["id"]: r.get("multi") for r in body["runs"]} == {"1001": None, "5001": "4000", "5002": "4000"}
    swim, run = (next(r for r in body["runs"] if r["id"] == i) for i in ("5001", "5002"))
    assert swim["swolf"] == 60.0 and run["name"] == "Ironman 70.3"


def test_multisport_problems_only_log_field_names(caplog):
    race = {"activityId": 4000, "activityName": "Geheimes Rennen", "startTimeLocal": "2026-06-14 08:00:00",
            "activityType": {"typeKey": "multi_sport"}}
    fake = FakeGarmin([activity(1, "2026-06-10"), race])
    with caplog.at_level(logging.WARNING), fake.app() as client:
        body = client.post("/api/garmin/sync", json={"key": API_KEY}).json()
    assert [r["id"] for r in body["runs"]] == ["1001"]
    assert "without childIds" in caplog.text and "activityName" in caplog.text
    assert "Geheimes Rennen" not in caplog.text and API_KEY not in caplog.text


def test_sport_of_garmin_type_keys():
    from app.garmin import sport_of_type

    assert [sport_of_type(k) for k in ("running", "trail_running", "treadmill_running", "road_biking", "indoor_cycling",
                                         "lap_swimming", "open_water_swimming", "transition_v2", "strength_training", None)] == [
        "run", "run", "run", "bike", "bike", "swim", "swim", None, None, None]


def streams(pc: list[float | None]) -> dict:
    return {
        "metricDescriptors": [{"metricsIndex": 0, "key": "directHeartRate"}, {"metricsIndex": 1, "key": "directPerformanceCondition"}],
        "activityDetailMetrics": [{"metrics": [140.0, v]} for v in pc],
    }


def test_performance_condition_is_mean_and_end_of_the_stream():
    from app.garmin import performance_condition

    assert performance_condition(streams([None, None, 2.0, 1.0, -3.0])) == {"pc": 0.0, "pc_end": -3.0}
    assert performance_condition(streams([None, None])) is None
    assert performance_condition({"metricDescriptors": []}) is None
    assert performance_condition(None) is None


def test_details_endpoint_reads_performance_condition_per_run():
    fake = FakeGarmin([])
    fake.streams = {"1001": streams([None, 4.0, 2.0]), "1002": {"metricDescriptors": []}}
    body = fake.app().post("/api/garmin/details", json={"key": API_KEY, "ids": ["1001", "1002", "1003", "x"]}).json()
    assert body == {"values": {"1001": {"pc": 3.0, "pc_end": 2.0}, "1002": None, "1003": None, "x": None}, "partial": False}


def test_details_endpoint_fails_when_no_activity_has_details_and_stops_on_rate_limit():
    fake = FakeGarmin([])
    client = fake.app()
    assert client.post("/api/garmin/details", json={"key": API_KEY, "ids": ["1001"]}).status_code == 502
    fake.streams = {"1001": streams([1.0]), "1002": 429}
    body = client.post("/api/garmin/details", json={"key": API_KEY, "ids": ["1001", "1002", "1003"]}).json()
    assert body == {"values": {"1001": {"pc": 1.0, "pc_end": 1.0}}, "partial": True}
    assert client.post("/api/garmin/details", json={"key": API_KEY, "ids": [str(i) for i in range(11)]}).status_code == 422


def test_temperature_and_ground_contact_are_kept_also_at_zero():
    item = activity(10, "2026-11-10") | {"minTemperature": 0, "maxTemperature": -2.5, "avgGroundContactTime": 251.3}
    out = activity_from_item(item, "run")
    assert out["temp_min"] == 0.0 and out["temp_max"] == -2.5 and out["gct_ms"] == 251.3
    swim = activity_from_item(activity(11, "2026-11-10", kind="lap_swimming") | {"minTemperature": True}, "swim")
    assert "temp_min" not in swim and "gct_ms" not in swim


def test_activity_keeps_type_and_race_flag():
    item = activity(7, "2026-11-10", kind="virtual_ride") | {"eventType": {"typeKey": "race"}}
    out = activity_from_item(item, "bike")
    assert out["type"] == "virtual_ride" and out["race"] is True
    plain = activity_from_item(activity(8, "2026-11-10") | {"eventType": {"typeKey": "training"}}, "run")
    assert "race" not in plain


class PredictionGarmin(FakeGarmin):
    def __init__(self):
        super().__init__([])
        self.profile_status = 200
        self.pred_status = 200
        self.rest_status = 200
        self.pred_calls: list[dict] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        from app.garmin import CYCLING_FTP_PATH, DAILY_STATS_PATH, PROFILE_PATHS, RACE_PREDICTIONS_PATH

        path = request.url.path
        if path == PROFILE_PATHS[0]:
            return httpx.Response(self.profile_status, json={"displayName": "jan-123"} if self.profile_status == 200 else {})
        if path == PROFILE_PATHS[1]:
            return httpx.Response(404, json={})
        if path.startswith(RACE_PREDICTIONS_PATH):
            assert path.endswith("/jan-123")
            params = dict(request.url.params)
            self.pred_calls.append(params)
            if self.pred_status != 200:
                return httpx.Response(self.pred_status, json={})
            return httpx.Response(200, json=[
                {"calendarDate": params["toCalendarDate"], "time5K": 1480, "time10K": 3191, "timeHalfMarathon": 7265, "timeMarathon": 16155},
                {"calendarDate": params["fromCalendarDate"], "time5K": 1500.4},
                {"calendarDate": "kaputt", "time5K": 1},
            ])
        if path == f"{DAILY_STATS_PATH}/jan-123":
            days = [{"value": v, "calendarDate": "2026-12-01"} for v in (47.0, 49.0, None, 48.0, 250.0)]
            return httpx.Response(self.rest_status, json={"allMetrics": {"metricsMap": {"WELLNESS_RESTING_HEART_RATE": days}}})
        if path == CYCLING_FTP_PATH:
            return httpx.Response(200, json={"functionalThresholdPower": 204, "calendarDate": "2026-12-12T00:00:00.0"})
        return super().handler(request)


def test_predictions_read_daily_run_times_in_year_chunks_and_ftp():
    from app.proxy import fetch_predictions
    from app.garmin import GarminClient

    fake = PredictionGarmin()
    with GarminClient(API_KEY, transport=httpx.MockTransport(fake.handler)) as c:
        out = fetch_predictions(c, start=date(2025, 1, 1), today=date(2026, 12, 20))
    assert out["available"] is True
    assert out["ftp_bike"] == {"watts": 204, "date": "2026-12-12"}
    assert out["rest_hr"] == 48  # median, without gaps and nonsense
    assert len(fake.pred_calls) == 2  # 2025-01-01 .. 2026-12-20 in chunks of 365 days, newest first
    assert fake.pred_calls[0]["toCalendarDate"] == "2026-12-20"
    assert fake.pred_calls[-1]["fromCalendarDate"] == "2025-01-01"
    assert out["run"][-1] == {"date": "2026-12-20", "5k": 1480, "10k": 3191, "hm": 7265, "m": 16155}
    assert out["run"][0] == {"date": "2025-01-01", "5k": 1500}
    assert [r["date"] for r in out["run"]] == sorted(r["date"] for r in out["run"])


def test_predictions_unavailable_fall_back_quietly():
    fake = PredictionGarmin()
    fake.pred_status = 403  # this key may not read them: the browser uses its own model
    fake.rest_status = 403
    res = fake.app().post("/api/garmin/predictions", json={"key": API_KEY})
    assert res.status_code == 200
    assert res.json()["available"] is False and res.json()["run"] == []
    assert res.json()["rest_hr"] is None
    fake = PredictionGarmin()
    fake.profile_status = 404
    res = fake.app().post("/api/garmin/predictions", json={"key": API_KEY, "since": "2026-01-01"})
    assert res.json()["available"] is False and fake.pred_calls == []
    assert res.json()["ftp_bike"]["watts"] == 204
