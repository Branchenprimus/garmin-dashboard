from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from contextlib import asynccontextmanager
from functools import lru_cache
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.config import Settings
from app.db import Database
from app.demo_data import generate_runs
from app.sync import sync_loop

STATIC_DIR = Path(__file__).parent / "static"
DEMO_HR_ZONES = {"method": "HR_MAX", "floors": [95, 114, 133, 152, 171], "max": 190}
if not logging.getLogger().handlers:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(name)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)


@lru_cache(maxsize=1)
def demo_runs() -> tuple[dict, ...]:
    return tuple(generate_runs())


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    if settings.data_source not in {"demo", "garmin"}:
        raise RuntimeError(f"Unsupported DATA_SOURCE: {settings.data_source}")
    db = Database(settings.database_path) if settings.data_source == "garmin" else None

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        task = None
        if db is not None:
            db.init()
            if settings.sync_enabled:
                task = asyncio.create_task(sync_loop(settings, db))
        yield
        if task:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    app = FastAPI(title="Garmin Dashboard", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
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

    def status_payload(with_zones: bool = False) -> dict:
        if db is None:
            payload = {"source": "demo", "version": "demo", "last_success": None, "error": None}
            if with_zones:
                payload["hr_zones"] = DEMO_HR_ZONES
            return payload
        state = db.get_state()
        payload = {
            "source": "garmin",
            "version": state.get("data_version", "0"),
            "last_success": state.get("last_success"),
            "error": state.get("last_error"),
        }
        if with_zones:
            payload["hr_zones"] = json.loads(state["hr_zones"]) if state.get("hr_zones") else None
        return payload

    @app.get("/")
    def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

    @app.get("/api/status")
    async def status() -> JSONResponse:
        return JSONResponse(await asyncio.to_thread(status_payload))

    @app.get("/api/runs")
    async def runs() -> JSONResponse:
        if db is None:
            return JSONResponse({**status_payload(with_zones=True), "runs": list(demo_runs())})

        def load() -> dict:
            # Status first: a sync finishing in between only makes the client refetch once more.
            return {**status_payload(with_zones=True), "runs": db.runs()}

        return JSONResponse(await asyncio.to_thread(load))

    @app.get("/healthz")
    def healthz() -> dict:
        return {"status": "ok"}

    return app


app = create_app()
