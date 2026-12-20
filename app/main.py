from __future__ import annotations

import asyncio
import logging
import re
from datetime import date
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlencode

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app.config import Settings
from app.demo_data import DEMO_HR_ZONES, generate_activities, generate_predictions
from app.garmin import GarminAuthError, GarminClient, GarminError, GarminRateLimited, performance_condition
from app.invites import COOKIE, COOKIE_MAX_AGE, InviteStore, RateLimiter, store_from_env
from app.proxy import fetch_predictions, fetch_runs

STATIC_DIR = Path(__file__).parent / "static"
GATE_HTML = (Path(__file__).parent / "gate.html").read_text(encoding="utf-8")
# Reachable without an invite: what the gate page itself needs, health check, robots.txt.
OPEN_PATHS = frozenset({
    "/healthz", "/robots.txt", "/favicon.ico", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png",
    "/static/theme.js", "/static/app.css", "/static/gate.css",
    "/static/favicon.svg", "/static/favicon-32.png", "/static/apple-touch-icon.png",
})
GATE_TEXT = {
    "missing": "Diese Seite ist nur mit persönlicher Einladung erreichbar. Öffne den Link aus deiner Einladung.",
    "invalid": "Dieser Einladungs-Link ist ungültig oder wurde gesperrt. Frag bei der Person nach, die dich eingeladen hat.",
    "limited": "Zu viele Versuche. Bitte warte ein paar Minuten und versuche es dann erneut.",
}
if not logging.getLogger().handlers:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(name)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)


class RedactInvite(logging.Filter):
    """The access log must not show invite tokens (?invite=...)."""

    PATTERN = re.compile(r"([?&]invite=)[^&\s\"]*")

    def filter(self, record: logging.LogRecord) -> bool:
        if record.args:
            record.args = tuple(self.PATTERN.sub(r"\1***", a) if isinstance(a, str) else a for a in record.args)
        return True


logging.getLogger("uvicorn.access").addFilter(RedactInvite())


@lru_cache(maxsize=1)
def demo_runs() -> tuple[dict, ...]:
    return tuple(generate_activities())


_LOGGER = logging.getLogger(__name__)


DETAILS_BATCH = 10  # activities per details call (one Garmin request each)


class KeyBody(BaseModel):
    key: str = Field(min_length=8, max_length=512)


class SyncBody(KeyBody):
    since: date | None = None  # None: full history


class PredictionsBody(KeyBody):
    since: date | None = None  # first day wanted (the first activity); None: the last year


class DetailsBody(KeyBody):
    ids: list[str] = Field(min_length=1, max_length=DETAILS_BATCH)


def garmin_error(exc: GarminError) -> JSONResponse:
    status = 401 if isinstance(exc, GarminAuthError) else 429 if isinstance(exc, GarminRateLimited) else 502
    if status == 502:
        # The messages carry only HTTP status codes and error class names, never the key or a body.
        _LOGGER.warning("Garmin request failed: %s", exc)
    return JSONResponse({"error": str(exc)}, status_code=status)


def client_ip(request: Request) -> str:
    # Behind the Cloudflare tunnel the visitor's address arrives in CF-Connecting-IP.
    return request.headers.get("cf-connecting-ip") or (request.client.host if request.client else "?")


def gate_page(reason: str, status: int) -> HTMLResponse:
    return HTMLResponse(GATE_HTML.replace("{{message}}", GATE_TEXT[reason]), status_code=status)


def create_app(
    settings: Settings | None = None,
    transport: httpx.BaseTransport | None = None,
    invites: InviteStore | None | bool = True,
) -> FastAPI:
    """invites: True = from the environment (INVITES_FILE), None/False = gate off, or a store."""
    settings = settings or Settings.from_env()
    store = store_from_env() if invites is True else (invites or None)
    failed_invites = RateLimiter(limit=10, window=15 * 60)  # wrong invite links per address
    anonymous = RateLimiter(limit=60, window=60)  # requests without an invite per address
    garmin_calls = RateLimiter(limit=30, window=60)  # Garmin proxy calls per invited person

    def client(key: str) -> GarminClient:
        return GarminClient(key.strip(), base_url=settings.garmin_base_url, transport=transport)

    app = FastAPI(title="Garmin Dashboard", docs_url=None, redoc_url=None, openapi_url=None)
    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

    @app.middleware("http")
    async def invite_gate(request: Request, call_next):
        path = request.url.path
        if store is None or path in OPEN_PATHS:
            return await call_next(request)
        ip = client_ip(request)
        token = request.query_params.get("invite")
        if token is not None:
            if failed_invites.blocked(ip):
                return gate_page("limited", 429)
            name = store.name(token)
            if name is None:
                failed_invites.hit(ip)
                _LOGGER.warning("Invite link rejected")
                return gate_page("invalid", 403)
            _LOGGER.info("Invite link opened: %s", name)
            query = urlencode([(k, v) for k, v in request.query_params.multi_items() if k != "invite"])
            target = path + (f"?{query}" if query else "")
            response = RedirectResponse(target if target.startswith("/") and not target.startswith("//") else "/", 303)
            response.set_cookie(
                COOKIE, token, max_age=COOKIE_MAX_AGE, httponly=True, samesite="lax", path="/",
                secure=request.url.hostname not in ("localhost", "127.0.0.1", "testserver"),
            )
            return response
        cookie = request.cookies.get(COOKIE)
        name = store.name(cookie)
        if name is None:
            if anonymous.hit(ip):
                return PlainTextResponse("Zu viele Anfragen", 429)
            if path.startswith("/api/"):
                return JSONResponse({"error": "Einladung ungültig oder gesperrt – Seite neu laden"}, status_code=403)
            response = gate_page("invalid" if cookie else "missing", 403)
            if cookie:
                response.delete_cookie(COOKIE, path="/")
            return response
        if path.startswith("/api/garmin/") and garmin_calls.hit(name):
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

    @app.get("/")
    def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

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
    async def check(body: KeyBody) -> JSONResponse:
        def run() -> None:
            with client(body.key) as c:
                c.verify()

        try:
            await asyncio.to_thread(run)
        except GarminError as exc:
            return garmin_error(exc)
        return JSONResponse({"ok": True})

    @app.post("/api/garmin/sync")
    async def sync(body: SyncBody) -> JSONResponse:
        def run() -> dict:
            with client(body.key) as c:
                return fetch_runs(c, page_size=settings.page_size, since=body.since)

        try:
            result = await asyncio.to_thread(run)
        except GarminError as exc:
            return garmin_error(exc)
        return JSONResponse(result)

    @app.post("/api/garmin/predictions")
    async def predictions(body: PredictionsBody) -> JSONResponse:
        """Garmin's race predictions (run) and cycling FTP for the Prognose chart; optional data."""

        def run() -> dict:
            with client(body.key) as c:
                return fetch_predictions(c, start=body.since)

        try:
            result = await asyncio.to_thread(run)
        except GarminError as exc:
            return garmin_error(exc)
        return JSONResponse(result)

    @app.post("/api/garmin/details")
    async def details(body: DetailsBody) -> JSONResponse:
        """Leistungszustand per run, read from each activity's streams (not in the search list)."""

        def run() -> dict:
            values: dict[str, dict | None] = {}
            failed: GarminError | None = None
            with client(body.key) as c:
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

    @app.get("/robots.txt", include_in_schema=False)
    def robots() -> PlainTextResponse:
        return PlainTextResponse("User-agent: *\nDisallow: /\n")

    @app.get("/healthz")
    def healthz() -> dict:
        return {"status": "ok"}

    return app


app = create_app()
