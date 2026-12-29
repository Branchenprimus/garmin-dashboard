from __future__ import annotations

import asyncio
import json
import logging
from datetime import date, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app.access import HEADER, AccessVerifier, verifier_from_env
from app.accounts import REF, AccountError, AccountStore, Conflict, store_from_env
from app.config import Settings
from app.demo_data import DEMO_HR_ZONES, generate_activities, generate_predictions
from app.garmin import (
    PLACE_DECIMALS, GarminAuthError, GarminClient, GarminError, GarminRateLimited, performance_condition,
)
from app.limits import RateLimiter
from app.proxy import fetch_predictions, fetch_runs
from app.weather import WeatherError, temperatures

STATIC_DIR = Path(__file__).parent / "static"
GATE_HTML = (Path(__file__).parent / "gate.html").read_text(encoding="utf-8")
INDEX_HTML = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
ACCOUNT_SLOT = "<!--account-->"
# Reachable without a login: what the gate page itself needs, health check, robots.txt.
OPEN_PATHS = frozenset({
    "/healthz", "/robots.txt", "/favicon.ico", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png",
    "/static/theme.js", "/static/app.css", "/static/gate.css",
    "/static/favicon.svg", "/static/favicon-32.png", "/static/apple-touch-icon.png",
})
if not logging.getLogger().handlers:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(name)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)


@lru_cache(maxsize=1)
def demo_runs() -> tuple[dict, ...]:
    return tuple(generate_activities())


_LOGGER = logging.getLogger(__name__)


DETAILS_BATCH = 10  # activities per details call (one Garmin request each)


class KeyBody(BaseModel):
    key: str = Field(min_length=8, max_length=512)


class AccountBody(BaseModel):
    rev: int = 0  # revision of the keys this change is based on
    set: dict[str, Any]  # entry -> new value, null removes it


class SyncBody(KeyBody):
    since: date | None = None  # None: full history


class PredictionsBody(KeyBody):
    since: date | None = None  # first day wanted (the first activity); None: the last year


class DetailsBody(KeyBody):
    ids: list[str] = Field(min_length=1, max_length=DETAILS_BATCH)


WEATHER_BATCH = 50  # activities per weather call


class WeatherItem(BaseModel):
    id: str = Field(min_length=1, max_length=40)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    start: datetime  # local time, as in the activity
    minutes: float = Field(ge=0, le=2880)


class WeatherBody(BaseModel):
    items: list[WeatherItem] = Field(min_length=1, max_length=WEATHER_BATCH)


def garmin_error(exc: GarminError) -> JSONResponse:
    status = 401 if isinstance(exc, GarminAuthError) else 429 if isinstance(exc, GarminRateLimited) else 502
    if status == 502:
        # The messages carry only HTTP status codes and error class names, never the key or a body.
        _LOGGER.warning("Garmin request failed: %s", exc)
    return JSONResponse({"error": str(exc)}, status_code=status)


def client_ip(request: Request) -> str:
    # Behind the Cloudflare tunnel the visitor's address arrives in CF-Connecting-IP.
    return request.headers.get("cf-connecting-ip") or (request.client.host if request.client else "?")


def account_block(owner: str, email: str, rev: int, data: dict) -> str:
    """The account as inert JSON in the page: there before the first script runs, and unlike a
    script or an API answer not readable from another site."""
    payload = json.dumps({"owner": owner, "email": email, "rev": rev, "data": data})
    return f'<script type="application/json" id="account-data">{payload.replace("<", "\\u003c")}</script>'


def create_app(
    settings: Settings | None = None,
    transport: httpx.BaseTransport | None = None,
    access: AccessVerifier | None | bool = True,
    accounts: AccountStore | None = None,
) -> FastAPI:
    """access: True = from the environment, None/False = no login (everything stays in the browser),
    or a verifier together with the account store."""
    settings = settings or Settings.from_env()
    verifier = verifier_from_env() if access is True else (access or None)
    if verifier and accounts is None:
        accounts = store_from_env()
    anonymous = RateLimiter(limit=60, window=60)  # requests without a login per address
    garmin_calls = RateLimiter(limit=30, window=60)  # Garmin proxy calls per person
    weather_calls = RateLimiter(limit=30, window=60)  # weather calls per person

    app = FastAPI(title="Garmin Dashboard", docs_url=None, redoc_url=None, openapi_url=None)
    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

    def client(request: Request, key: str) -> GarminClient:
        """key: as typed in, or the reference to one stored in the person's account."""
        key = key.strip()
        if key.startswith(REF):
            key = accounts.key(request.state.owner, key) if verifier else None
            if key is None:
                raise GarminAuthError("Schlüssel nicht mehr im Konto gespeichert")
        return GarminClient(key, base_url=settings.garmin_base_url, transport=transport)

    @app.middleware("http")
    async def login(request: Request, call_next):
        path = request.url.path
        if verifier is None or path in OPEN_PATHS:
            return await call_next(request)
        email = await asyncio.to_thread(verifier.email, request.headers.get(HEADER))
        if email is None:
            if anonymous.hit(client_ip(request)):
                return PlainTextResponse("Zu viele Anfragen", 429)
            if path.startswith("/api/"):
                return JSONResponse({"error": "Anmeldung abgelaufen – Seite neu laden"}, status_code=403)
            return HTMLResponse(GATE_HTML, status_code=403)
        # The login cookie may travel with requests from other sites: the API only answers our page.
        if path.startswith("/api/") and request.headers.get("sec-fetch-site", "same-origin") != "same-origin":
            return JSONResponse({"error": "Nicht erlaubt"}, status_code=403)
        request.state.email = email
        request.state.owner = accounts.owner(email)
        if path.startswith("/api/garmin/") and garmin_calls.hit(request.state.owner):
            return JSONResponse({"error": "Zu viele Anfragen, bitte kurz warten"}, status_code=429)
        if path == "/api/weather" and weather_calls.hit(request.state.owner):
            return JSONResponse({"error": "Zu viele Anfragen, bitte kurz warten"}, status_code=429)
        return await call_next(request)

    # The Körper tab reads body data straight from the person's own health receiver: only the
    # configured origins (BODY_SOURCE_ORIGINS) are allowed besides this app.
    connect = " ".join(("'self'",) + settings.body_origins)
    csp = (
        f"default-src 'self'; connect-src {connect}; img-src 'self' data:; style-src 'self'; "
        "script-src 'self'; frame-ancestors 'none'"
    )

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("X-Robots-Tag", "noindex, nofollow")
        response.headers.setdefault("Content-Security-Policy", csp)
        if not request.url.path.startswith("/static/"):
            # Training data is personal health data: never cache it in shared caches.
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/", response_model=None)
    def index(request: Request) -> Response:
        if "invite" in request.query_params:
            # Bookmarks from the time of the invite links: the plain address instead.
            return RedirectResponse("/", 303)
        block = ""
        if verifier:
            rev, data = accounts.load(request.state.owner)
            block = account_block(request.state.owner, request.state.email, rev, data)
        return HTMLResponse(INDEX_HTML.replace(ACCOUNT_SLOT, block, 1))

    if verifier:
        @app.patch("/api/account")
        def save_account(request: Request, body: AccountBody) -> JSONResponse:
            try:
                rev = accounts.update(request.state.owner, body.rev, body.set)
            except Conflict:
                return JSONResponse({"error": "Schlüssel wurden auf einem anderen Gerät geändert"}, status_code=409)
            except AccountError as exc:
                return JSONResponse({"error": str(exc)}, status_code=400)
            return JSONResponse({"rev": rev})

        @app.delete("/api/account")
        def delete_account(request: Request) -> JSONResponse:
            accounts.delete(request.state.owner)
            return JSONResponse({"ok": True})

        @app.post("/api/account/keys")
        def add_key(request: Request, body: KeyBody) -> JSONResponse:
            """Takes over a key a browser already has; new ones come through /api/garmin/check."""
            try:
                return JSONResponse({"key": accounts.add_key(request.state.owner, body.key)})
            except AccountError as exc:
                return JSONResponse({"error": str(exc)}, status_code=400)

    # Browsers (Safari, iOS home screen) ask for these at the root, ignoring the SVG link.
    @app.get("/favicon.ico", include_in_schema=False)
    def favicon() -> FileResponse:
        return FileResponse(STATIC_DIR / "favicon.ico", media_type="image/x-icon")

    @app.get("/apple-touch-icon.png", include_in_schema=False)
    @app.get("/apple-touch-icon-precomposed.png", include_in_schema=False)
    def apple_touch_icon() -> FileResponse:
        return FileResponse(STATIC_DIR / "apple-touch-icon.png", media_type="image/png")

    @app.get("/api/demo")
    def demo() -> dict:
        return {"source": "demo", "runs": list(demo_runs()), "hr_zones": DEMO_HR_ZONES, "predictions": generate_predictions()}

    @app.post("/api/garmin/check")
    async def check(request: Request, body: KeyBody) -> JSONResponse:
        def run() -> None:
            with client(request, body.key) as c:
                c.verify()

        try:
            await asyncio.to_thread(run)
        except GarminError as exc:
            return garmin_error(exc)
        if not verifier or body.key.strip().startswith(REF):
            return JSONResponse({"ok": True})
        # Signed in: the key goes to the account, the browser keeps only its reference.
        try:
            return JSONResponse({"ok": True, "key": await asyncio.to_thread(accounts.add_key, request.state.owner, body.key)})
        except AccountError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)

    @app.post("/api/garmin/sync")
    async def sync(request: Request, body: SyncBody) -> JSONResponse:
        def run() -> dict:
            with client(request, body.key) as c:
                return fetch_runs(c, page_size=settings.page_size, since=body.since)

        try:
            result = await asyncio.to_thread(run)
        except GarminError as exc:
            return garmin_error(exc)
        return JSONResponse(result)

    @app.post("/api/garmin/predictions")
    async def predictions(request: Request, body: PredictionsBody) -> JSONResponse:
        """Garmin's race predictions (run), cycling FTP and resting HR for the Prognose chart; optional data."""

        def run() -> dict:
            with client(request, body.key) as c:
                return fetch_predictions(c, start=body.since)

        try:
            result = await asyncio.to_thread(run)
        except GarminError as exc:
            return garmin_error(exc)
        return JSONResponse(result)

    @app.post("/api/garmin/details")
    async def details(request: Request, body: DetailsBody) -> JSONResponse:
        """Leistungszustand per run, read from each activity's streams (not in the search list)."""

        def run() -> dict:
            values: dict[str, dict | None] = {}
            failed: GarminError | None = None
            with client(request, body.key) as c:
                for activity_id in body.ids:
                    if not activity_id.isdigit():
                        values[activity_id] = None
                        continue
                    try:
                        values[activity_id] = performance_condition(c.get_activity_details(activity_id))
                    except (GarminAuthError, GarminRateLimited):
                        if values:
                            return {"values": values, "partial": True}
                        raise
                    except GarminError as exc:  # one activity without details: the others go on
                        failed = exc
                        values[activity_id] = None
            if failed and all(v is None for v in values.values()):
                raise failed
            return {"values": values, "partial": False}

        try:
            result = await asyncio.to_thread(run)
        except GarminError as exc:
            return garmin_error(exc)
        return JSONResponse(result)

    @app.post("/api/weather")
    async def weather(body: WeatherBody) -> JSONResponse:
        """Air temperature per activity from historical weather data."""
        # Rounded again here: whatever the browser sends, no exact place reaches the weather service.
        items = [
            {"id": i.id, "lat": round(i.lat, PLACE_DECIMALS), "lon": round(i.lon, PLACE_DECIMALS),
             "start": i.start.replace(tzinfo=None), "minutes": i.minutes}
            for i in body.items
        ]

        def run() -> dict:
            with httpx.Client(timeout=30.0, transport=transport) as http:
                return temperatures(http, items)

        try:
            return JSONResponse(await asyncio.to_thread(run))
        except WeatherError as exc:
            return JSONResponse({"error": str(exc)}, status_code=502)

    @app.get("/robots.txt", include_in_schema=False)
    def robots() -> PlainTextResponse:
        return PlainTextResponse("User-agent: *\nDisallow: /\n")

    @app.get("/healthz")
    def healthz() -> dict:
        return {"status": "ok"}

    return app


app = create_app()
