import json
import sqlite3
import time

import httpx
import jwt
import pytest
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from app.access import HEADER, AccessVerifier, verifier_from_env
from app.accounts import UNUSED_KEY_AGE, AccountError, AccountStore, Conflict
from app.config import Settings
from app.limits import RateLimiter
from app.main import create_app
from tests.test_api import API_KEY as GARMIN_KEY
from tests.test_api import FakeGarmin, activity

TEAM = "https://team.cloudflareaccess.com"
AUD = "aud-of-this-app"
SIGNER = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def certs(request: httpx.Request) -> httpx.Response:
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(SIGNER.public_key()))
    return httpx.Response(200, json={"keys": [{**jwk, "kid": "k1", "alg": "RS256", "use": "sig"}]})


def token(email="anna@example.com", *, key=SIGNER, kid="k1", **claims) -> str:
    now = int(time.time())
    body = {"iss": TEAM, "aud": [AUD], "iat": now, "exp": now + 3600, "email": email, **claims}
    return jwt.encode({k: v for k, v in body.items() if v is not None}, key, algorithm="RS256", headers={"kid": kid})


def verifier(**kw) -> AccessVerifier:
    return AccessVerifier(TEAM, AUD, transport=httpx.MockTransport(certs), **kw)


@pytest.fixture
def store(tmp_path):
    return AccountStore(tmp_path / "accounts.sqlite", Fernet.generate_key())


@pytest.fixture
def client(store):
    garmin = FakeGarmin([activity(1, "2026-12-01"), activity(2, "2026-12-02")])
    app = create_app(Settings(page_size=2), transport=httpx.MockTransport(garmin.handler), access=verifier(), accounts=store)
    return TestClient(app)


def as_user(email="anna@example.com", **headers):
    return {HEADER: token(email), **headers}


def account_of(html: str) -> dict:
    start = html.index('id="account-data">') + len('id="account-data">')
    return json.loads(html[start:html.index("</script>", start)])


# ---- login ----


def test_valid_token():
    assert verifier().email(token("Anna@Example.com")) == "anna@example.com"


@pytest.mark.parametrize("bad", [
    None, "", "kaputt", "a.b.c",
    token(aud=["another-app"]), token(iss="https://evil.cloudflareaccess.com"), token(exp=int(time.time()) - 600),
    token(exp=None), token(email=None), token(kid="unknown"),
    token(key=rsa.generate_private_key(public_exponent=65537, key_size=2048)),
    jwt.encode({"iss": TEAM, "aud": AUD, "email": "x@y.z", "iat": 1, "exp": 9999999999}, "x" * 32, algorithm="HS256", headers={"kid": "k1"}),
    jwt.encode({"iss": TEAM, "aud": AUD, "email": "x@y.z", "iat": 1, "exp": 9999999999}, None, algorithm="none", headers={"kid": "k1"}),
])
def test_bad_tokens(bad):
    assert verifier().email(bad) is None


def test_keys_are_not_fetched_for_every_unknown_id():
    calls = []
    now = [0.0]

    def handler(request):
        calls.append(1)
        return certs(request)

    v = AccessVerifier(TEAM, AUD, transport=httpx.MockTransport(handler), clock=lambda: now[0])
    for _ in range(5):
        assert v.email(token(kid="unknown")) is None
    assert len(calls) == 1
    now[0] = 31
    v.email(token(kid="unknown"))
    assert len(calls) == 2
    assert v.email(token())


def test_known_keys_survive_a_failed_refresh():
    now = [0.0]
    up = [True]
    v = AccessVerifier(TEAM, AUD, clock=lambda: now[0],
                       transport=httpx.MockTransport(lambda r: certs(r) if up[0] else httpx.Response(503)))
    assert v.email(token())
    up[0], now[0] = False, 4000
    assert v.email(token())


def test_half_a_configuration_stops_the_start(monkeypatch):
    monkeypatch.delenv("ACCESS_AUD", raising=False)
    monkeypatch.delenv("ACCESS_TEAM_DOMAIN", raising=False)
    assert verifier_from_env() is None
    monkeypatch.setenv("ACCESS_TEAM_DOMAIN", TEAM)
    with pytest.raises(RuntimeError):
        verifier_from_env()
    monkeypatch.setenv("ACCESS_AUD", AUD)
    assert verifier_from_env()
    monkeypatch.delenv("ACCOUNTS_DB", raising=False)
    with pytest.raises(RuntimeError):
        create_app()


def test_without_login_nothing_is_reachable(client):
    r = client.get("/")
    assert r.status_code == 403 and "Anmeldung" in r.text and r.headers["x-robots-tag"] == "noindex, nofollow"
    assert client.get("/static/app.js").status_code == 403
    assert client.get("/api/demo").status_code == 403
    assert client.post("/api/garmin/check", json={"key": GARMIN_KEY}).status_code == 403
    assert client.patch("/api/account", json={"set": {}}).status_code == 403
    assert client.get("/?invite=alt").status_code == 403
    for path in ("/healthz", "/robots.txt", "/static/gate.css", "/static/theme.js"):
        assert client.get(path).status_code == 200


def test_old_invite_links_lead_to_the_plain_address(client):
    r = client.get("/?invite=alt&x=1", headers=as_user(), follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "/"
    assert client.get("/?x=1", headers=as_user(), follow_redirects=False).status_code == 200


def test_api_refuses_other_sites(client):
    body = {"set": {"theme": "nord"}}
    assert client.patch("/api/account", json=body, headers=as_user(**{"sec-fetch-site": "cross-site"})).status_code == 403
    assert client.patch("/api/account", json=body, headers=as_user(**{"sec-fetch-site": "same-origin"})).status_code == 200


def test_without_access_no_account():
    c = TestClient(create_app(access=None))
    assert 'id="account-data"' not in c.get("/").text
    assert c.patch("/api/account", json={"set": {}}).status_code in (404, 405)
    r = c.post("/api/garmin/sync", json={"key": "ref:" + "0" * 32 + ":1234"})
    assert r.status_code == 401


# ---- account ----


def test_key_goes_to_the_account_and_only_a_reference_comes_back(client, tmp_path):
    ref = client.post("/api/garmin/check", json={"key": GARMIN_KEY}, headers=as_user()).json()["key"]
    assert ref.startswith("ref:") and ref.endswith(":" + GARMIN_KEY[-4:]) and GARMIN_KEY not in ref
    r = client.patch("/api/account", json={"rev": 0, "set": {"key": ref, "settings": {"gap": False}}}, headers=as_user())
    assert r.json() == {"rev": 1}
    page = client.get("/", headers=as_user())
    account = account_of(page.text)
    assert account["data"] == {"key": ref, "settings": {"gap": False}} and account["email"] == "anna@example.com"
    assert GARMIN_KEY not in page.text and page.headers["cache-control"] == "no-store"
    runs = client.post("/api/garmin/sync", json={"key": ref}, headers=as_user()).json()["runs"]
    assert len(runs) == 2
    raw = (tmp_path / "accounts.sqlite").read_bytes()
    for secret in (GARMIN_KEY, "anna", "gap"):
        assert secret.encode() not in raw
    # Someone else: own empty account, and the reference is worthless.
    assert account_of(client.get("/", headers=as_user("bob@example.com")).text)["data"] == {}
    assert client.post("/api/garmin/sync", json={"key": ref}, headers=as_user("bob@example.com")).status_code == 401
    assert client.patch("/api/account", json={"set": {"key": ref}}, headers=as_user("bob@example.com")).status_code == 400


def test_page_data_cannot_break_out_of_its_block(client):
    evil = "</script><script>alert(1)</script>"
    client.patch("/api/account", json={"set": {"accounts": [{"id": "main", "alias": evil}]}}, headers=as_user())
    html = client.get("/", headers=as_user()).text
    assert evil not in html
    assert account_of(html)["data"]["accounts"][0]["alias"] == evil


def test_raw_keys_and_unknown_entries_are_refused(client):
    for entries in ({"key": GARMIN_KEY}, {"accounts": [{"id": "a", "key": GARMIN_KEY}]}, {"key": 5}, {"data": []}, {"theme": "x" * 70_000}):
        assert client.patch("/api/account", json={"set": entries}, headers=as_user()).status_code == 400
    assert account_of(client.get("/", headers=as_user()).text)["data"] == {}


def test_removed_keys_are_deleted(store):
    a, b = store.add_key("o", "key-aaaaaaaa"), store.add_key("o", "key-bbbbbbbb")
    assert store.add_key("o", " key-aaaaaaaa ") == a
    rev = store.update("o", 0, {"key": a, "accounts": [{"id": "k1", "key": b}]})
    assert store.key("o", a) == "key-aaaaaaaa" and store.key("other", a) is None
    fresh = store.add_key("o", "key-cccccccc")
    rev = store.update("o", rev, {"accounts": None})
    assert store.key("o", b) is None and store.key("o", a) and store.key("o", fresh)
    with pytest.raises(Conflict):
        store.update("o", rev - 1, {"key": None})
    assert store.update("o", rev - 1, {"theme": "nord"}) == rev  # settings do not depend on the keys
    with pytest.raises(AccountError):
        store.update("o", rev, {"key": b})
    assert store.key("o", a)
    store.delete("o")
    assert store.load("o") == (0, {}) and store.key("o", a) is None


def test_checked_but_never_saved_keys_expire(tmp_path):
    now = [1000.0]
    s = AccountStore(tmp_path / "db", Fernet.generate_key(), clock=lambda: now[0])
    unused = s.add_key("o", "key-unused-1")
    now[0] += UNUSED_KEY_AGE + 1
    s.update("o", 0, {"key": s.add_key("o", "key-used-11")})
    assert s.key("o", unused) is None


def test_other_master_key_or_swapped_rows_do_not_open(tmp_path):
    master = Fernet.generate_key()
    s = AccountStore(tmp_path / "db", master)
    s.update("a", 0, {"theme": "nord"})
    with pytest.raises(RuntimeError):
        AccountStore(tmp_path / "db", Fernet.generate_key()).load("a")
    with sqlite3.connect(tmp_path / "db") as db:
        db.execute("UPDATE account SET owner = 'b'")
    with pytest.raises(RuntimeError):
        AccountStore(tmp_path / "db", master).load("b")


def test_delete_account(client):
    ref = client.post("/api/account/keys", json={"key": GARMIN_KEY}, headers=as_user()).json()["key"]
    client.patch("/api/account", json={"set": {"key": ref}}, headers=as_user())
    assert client.delete("/api/account", headers=as_user()).status_code == 200
    assert account_of(client.get("/", headers=as_user()).text)["data"] == {}
    assert client.post("/api/garmin/sync", json={"key": ref}, headers=as_user()).status_code == 401


def test_rate_limiter_window():
    now = [0.0]
    rl = RateLimiter(limit=2, window=10, clock=lambda: now[0])
    assert not rl.hit("a") and not rl.hit("a") and rl.hit("a")
    assert rl.blocked("a")
    now[0] = 11
    assert not rl.blocked("a")
