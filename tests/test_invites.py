import os

from fastapi.testclient import TestClient

from app.invites import COOKIE, InviteStore, RateLimiter, parse, token_hash
from app.main import create_app

TOKEN = "good-token-for-tests-only"


def make(tmp_path, text=None, ttl=0.0):
    path = tmp_path / "invites"
    path.write_text(text if text is not None else f"# Kommentar\nAnna:{token_hash(TOKEN)}\n")
    store = InviteStore(path, ttl=ttl)
    return path, TestClient(create_app(invites=store), follow_redirects=False)


def test_parse_skips_bad_lines():
    good = token_hash("x")
    assert parse(f"Anna:{good}\nkaputt\nBob:123\n:{good}\n") == {good: "Anna"}


def test_without_invite_shows_gate(tmp_path):
    _, c = make(tmp_path)
    r = c.get("/")
    assert r.status_code == 403
    assert "nur mit persönlicher Einladung" in r.text
    assert r.headers["x-robots-tag"] == "noindex, nofollow"
    assert c.get("/static/app.js").status_code == 403
    assert c.get("/api/demo").status_code == 403
    assert c.post("/api/garmin/check", json={"key": "12345678"}).status_code == 403


def test_open_paths(tmp_path):
    _, c = make(tmp_path)
    assert c.get("/healthz").status_code == 200
    assert c.get("/static/gate.css").status_code == 200
    assert c.get("/static/theme.js").status_code == 200
    r = c.get("/robots.txt")
    assert r.status_code == 200 and "Disallow: /" in r.text


def test_invite_link_sets_cookie_and_strips_token(tmp_path):
    _, c = make(tmp_path)
    r = c.get(f"/?invite={TOKEN}&x=1")
    assert r.status_code == 303
    assert r.headers["location"] == "/?x=1"
    cookie = r.headers["set-cookie"]
    assert f"{COOKIE}={TOKEN}" in cookie and "HttpOnly" in cookie and "samesite=lax" in cookie.lower()
    assert c.get("/").status_code == 200
    assert c.get("/api/demo").status_code == 200


def test_wrong_invite_and_rate_limit(tmp_path):
    _, c = make(tmp_path)
    for _ in range(10):
        r = c.get("/?invite=wrong")
        assert r.status_code == 403 and "ungültig" in r.text
    r = c.get(f"/?invite={TOKEN}")
    assert r.status_code == 429  # even a valid link waits once an address guessed too often
    other = c.get(f"/?invite={TOKEN}", headers={"cf-connecting-ip": "203.0.113.9"})
    assert other.status_code == 303


def test_revoke_takes_effect(tmp_path):
    path, c = make(tmp_path)
    c.get(f"/?invite={TOKEN}")
    assert c.get("/").status_code == 200
    path.write_text("# leer\n")
    os.utime(path, (1, 1))
    r = c.get("/")
    assert r.status_code == 403 and "gesperrt" in r.text
    assert f'{COOKIE}=""' in r.headers["set-cookie"] or "Max-Age=0" in r.headers["set-cookie"]


def test_missing_file_fails_closed(tmp_path):
    store = InviteStore(tmp_path / "fehlt", ttl=0)
    c = TestClient(create_app(invites=store), follow_redirects=False)
    assert c.get(f"/?invite={TOKEN}").status_code == 403


def test_gate_off_without_store():
    c = TestClient(create_app(invites=None))
    assert c.get("/").status_code == 200


def test_rate_limiter_window():
    now = [0.0]
    rl = RateLimiter(limit=2, window=10, clock=lambda: now[0])
    assert not rl.hit("a") and not rl.hit("a") and rl.hit("a")
    assert rl.blocked("a")
    now[0] = 11
    assert not rl.blocked("a")


def test_access_log_redacts_token():
    import logging

    from app.main import RedactInvite

    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s"', ("1.2.3.4", "GET", "/?a=1&invite=geheim&b=2"), None)
    RedactInvite().filter(record)
    assert "geheim" not in record.getMessage() and "invite=***" in record.getMessage()
