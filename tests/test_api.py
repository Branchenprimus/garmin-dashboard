from fastapi.testclient import TestClient

from app.demo_data import generate_runs
from app.main import app

client = TestClient(app)


def test_runs_endpoint_returns_demo_runs_without_caching():
    response = client.get("/api/runs")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body["source"] == "demo"
    assert len(body["runs"]) > 100
    assert {"id", "start", "name", "avg_hr", "distance_km", "duration_min"} <= set(body["runs"][0])


def test_demo_data_is_deterministic_and_sorted():
    runs = generate_runs()
    assert runs == generate_runs()
    starts = [r["start"] for r in runs]
    assert starts == sorted(starts)
    assert all(105 <= r["avg_hr"] <= 185 for r in runs)


def test_index_sets_security_headers():
    response = client.get("/")
    assert response.status_code == 200
    assert "frame-ancestors 'none'" in response.headers["content-security-policy"]
    assert response.headers["x-robots-tag"] == "noindex, nofollow"
