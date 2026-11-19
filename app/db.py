"""SQLite storage for synced Garmin activities and sync status."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterable
from contextlib import closing
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS activities (
    activity_id   TEXT PRIMARY KEY,
    type_key      TEXT,
    name          TEXT,
    start_local   TEXT NOT NULL,
    start_gmt     TEXT,
    avg_hr        REAL,
    distance_m    REAL,
    duration_s    REAL,
    raw_json      TEXT NOT NULL,
    synced_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX IF NOT EXISTS activities_start_local ON activities (start_local);
CREATE TABLE IF NOT EXISTS sync_state (
    key   TEXT PRIMARY KEY,
    value TEXT
);
"""


class Database:
    def __init__(self, path: Path) -> None:
        self.path = Path(path)

    def connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=15)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=15000")
        return conn

    def init(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as conn, conn:
            conn.executescript(SCHEMA)

    def upsert_activities(self, activities: Iterable[dict]) -> int:
        """Insert or update activities. Returns how many rows were new or changed."""
        changed = 0
        with closing(self.connect()) as conn, conn:
            for a in activities:
                raw = json.dumps(a["raw"], sort_keys=True, separators=(",", ":"))
                cur = conn.execute(
                    """
                    INSERT INTO activities
                        (activity_id, type_key, name, start_local, start_gmt, avg_hr, distance_m, duration_s, raw_json)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT (activity_id) DO UPDATE SET
                        type_key = excluded.type_key,
                        name = excluded.name,
                        start_local = excluded.start_local,
                        start_gmt = excluded.start_gmt,
                        avg_hr = excluded.avg_hr,
                        distance_m = excluded.distance_m,
                        duration_s = excluded.duration_s,
                        raw_json = excluded.raw_json,
                        synced_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
                    WHERE activities.raw_json IS NOT excluded.raw_json
                    """,
                    (
                        a["activity_id"],
                        a["type_key"],
                        a["name"],
                        a["start_local"],
                        a["start_gmt"],
                        a["avg_hr"],
                        a["distance_m"],
                        a["duration_s"],
                        raw,
                    ),
                )
                changed += cur.rowcount
        return changed

    def latest_start_local(self) -> str | None:
        with closing(self.connect()) as conn:
            row = conn.execute("SELECT max(start_local) FROM activities").fetchone()
        return row[0]

    def runs(self) -> list[dict]:
        with closing(self.connect()) as conn:
            rows = conn.execute(
                """
                SELECT activity_id, start_local, name, avg_hr, distance_m, duration_s,
                       json_extract(raw_json, '$.averageSpeed') AS avg_speed,
                       json_extract(raw_json, '$.avgGradeAdjustedSpeed') AS gap_speed
                FROM activities
                WHERE avg_hr IS NOT NULL
                ORDER BY start_local
                """
            ).fetchall()
        def pace(speed_m_s: object) -> float | None:
            if isinstance(speed_m_s, (int, float)) and speed_m_s > 0:
                return round(1000 / speed_m_s / 60, 3)
            return None

        def fallback_pace(r: sqlite3.Row) -> float | None:
            if r["distance_m"] and r["duration_s"]:
                return round(r["duration_s"] / 60 / (r["distance_m"] / 1000), 3)
            return None

        result = []
        for r in rows:
            real = pace(r["avg_speed"]) or fallback_pace(r)
            result.append(
                {
                    "id": r["activity_id"],
                    "start": r["start_local"].replace(" ", "T"),
                    "name": r["name"] or "Lauf",
                    "avg_hr": r["avg_hr"],
                    "distance_km": round((r["distance_m"] or 0) / 1000, 2),
                    "duration_min": round((r["duration_s"] or 0) / 60, 1),
                    "pace_min_km": real,
                    # Grade adjusted pace makes hilly and flat runs comparable; fall back to real pace.
                    "gap_min_km": pace(r["gap_speed"]) or real,
                }
            )
        return result

    def get_state(self) -> dict[str, str]:
        with closing(self.connect()) as conn:
            return {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM sync_state")}

    def set_state(self, **values: str | None) -> None:
        with closing(self.connect()) as conn, conn:
            for key, value in values.items():
                if value is None:
                    conn.execute("DELETE FROM sync_state WHERE key = ?", (key,))
                else:
                    conn.execute(
                        "INSERT INTO sync_state (key, value) VALUES (?, ?) "
                        "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                        (key, value),
                    )
