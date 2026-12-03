from __future__ import annotations

import asyncio
import logging
from datetime import date
from functools import lru_cache
from pathlib import Path

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app.config import Settings
from app.demo_data import generate_activities
from app.garmin import GarminAuthError, GarminClient, GarminError, GarminRateLimited
from app.proxy import fetch_runs

STATIC_DIR = Path(__file__).parent / "static"
DEMO_HR_ZONES = {
    "run": {"method": "HR_MAX", "floors": [95, 114, 133, 152, 171], "max": 190},
    "bike": {"method": "HR_MAX", "floors": [92, 110, 128, 147, 165], "max": 183},
    "swim": {"method": "HR_MAX", "floors": [90, 108, 126, 144, 162], "max": 180},
}
if not logging.getLogger().handlers:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(name)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)


@lru_cache(maxsize=1)
def demo_runs() -> tuple[dict, ...]:
    return tuple(generate_activities())


class KeyBody(BaseModel):
    key: str = Field(min_length=8, max_length=512)


class SyncBody(KeyBody):
    since: date | None = None  # None: full history


def garmin_error(exc: GarminError) -> JSONResponse:
    status = 401 if isinstance(exc, GarminAuthError) else 429 if isinstance(exc, GarminRateLimited) else 502
    return JSONResponse({"error": str(exc)}, status_code=status)


def create_app(settings: Settings | None = None, transport: httpx.BaseTransport | None = None) -> FastAPI:
    settings = settings or Settings.from_env()

    def client(key: str) -> GarminClient:
        return GarminClient(key.strip(), base_url=settings.garmin_base_url, transport=transport)

    app = FastAPI(title="Garmin Dashboard", docs_url=None, redoc_url=None, openapi_url=None)
    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("X-Robots-Tag", "noindex, nofollow")
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'",
        )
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
        return {"source": "demo", "runs": list(demo_runs()), "hr_zones": DEMO_HR_ZONES}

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

    @app.get("/healthz")
    def healthz() -> dict:
        return {"status": "ok"}

    return app


app = create_app()
