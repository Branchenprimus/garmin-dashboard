"""Garmin keys and settings per signed-in person, encrypted in a small SQLite file.

A person is known only by an HMAC of their email address. Everything else is encrypted with the
master key (a Kubernetes Secret, not part of the volume), and each entry names its owner inside
the ciphertext, so rows cannot be swapped between people. The browser never gets a stored Garmin
key back: it works with a reference ("ref:<hash>:<last four characters>") that only its owner can use.
Activities are not stored here, they stay in the browser.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import sqlite3
import threading
import time
from contextlib import closing
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

REF = "ref:"
MAX_KEYS = 40
MAX_BYTES = 64_000
UNUSED_KEY_AGE = 3600  # a checked key that was never saved to the account
KEY_ENTRIES = ("key", "accounts")  # belong together: the first account's key, and all others
# What follows a person to every device (names as in the browser's localStorage, without prefix).
ENTRIES = frozenset({
    *KEY_ENTRIES, "settings", "bodySource", "favorites", "hidden", "compare", "compareOn", "metrics",
    "analysis", "theme", "prognoseEvent", "goals", "wizardSkipped",
})


class AccountError(ValueError):
    """The change is not acceptable (unknown entry, foreign or raw key, too large)."""


class Conflict(Exception):
    """The keys were changed on another device meanwhile."""


def key_refs(data: dict) -> set[str]:
    refs = [data.get("key")]
    accounts = data.get("accounts")
    for account in accounts if isinstance(accounts, list) else []:
        if isinstance(account, dict):
            refs.append(account.get("key"))
    if any(r is not None and not isinstance(r, str) for r in refs):
        raise AccountError("Ungültiger Schlüssel")
    return {r for r in refs if r}


class AccountStore:
    def __init__(self, path: Path, master_key: bytes, *, clock=time.time) -> None:
        self._fernet = Fernet(master_key.strip())
        self._mac_key = hashlib.sha256(b"garmin-dashboard owner\0" + master_key.strip()).digest()
        self._clock = clock
        self._lock = threading.Lock()
        path.parent.mkdir(parents=True, exist_ok=True)
        self._path = path
        with closing(self._connect()) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS account (owner TEXT PRIMARY KEY, keys_rev INTEGER NOT NULL, data BLOB NOT NULL)")
            db.execute(
                "CREATE TABLE IF NOT EXISTS garmin_key (owner TEXT NOT NULL, ref TEXT NOT NULL, created REAL NOT NULL, "
                "secret BLOB NOT NULL, PRIMARY KEY (owner, ref))"
            )
        path.chmod(0o600)

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self._path, timeout=10)
        db.execute("PRAGMA secure_delete = ON")  # overwritten, not only unlinked
        return db

    def _mac(self, *parts: str) -> str:
        return hmac.new(self._mac_key, "\0".join(parts).encode(), hashlib.sha256).hexdigest()

    def owner(self, email: str) -> str:
        return self._mac("owner", email.strip().lower())[:32]

    def _seal(self, owner: str, value) -> bytes:
        return self._fernet.encrypt(json.dumps([owner, value]).encode())

    def _open(self, owner: str, blob: bytes):
        try:
            sealed_for, value = json.loads(self._fernet.decrypt(blob))
        except InvalidToken:
            raise RuntimeError("Account data cannot be decrypted: wrong master key?") from None
        if sealed_for != owner:
            raise RuntimeError("Account data belongs to someone else")
        return value

    def _read(self, db: sqlite3.Connection, owner: str) -> tuple[int, dict]:
        row = db.execute("SELECT keys_rev, data FROM account WHERE owner = ?", (owner,)).fetchone()
        return (row[0], self._open(owner, row[1])) if row else (0, {})

    def load(self, owner: str) -> tuple[int, dict]:
        """(revision of the keys, entries)."""
        with self._lock, closing(self._connect()) as db:
            return self._read(db, owner)

    def add_key(self, owner: str, key: str) -> str:
        """Stores a Garmin key and returns its reference (the same key gives the same one)."""
        key = key.strip()
        if key.startswith(REF):
            raise AccountError("Ungültiger Schlüssel")
        ref = f"{REF}{self._mac('key', owner, key)[:32]}:{key[-4:]}"
        with self._lock, closing(self._connect()) as db, db:
            known = db.execute("SELECT 1 FROM garmin_key WHERE owner = ? AND ref = ?", (owner, ref)).fetchone()
            if not known and db.execute("SELECT COUNT(*) FROM garmin_key WHERE owner = ?", (owner,)).fetchone()[0] >= MAX_KEYS:
                raise AccountError("Zu viele Schlüssel")
            db.execute(
                "INSERT INTO garmin_key VALUES (?, ?, ?, ?) ON CONFLICT (owner, ref) DO UPDATE SET created = excluded.created",
                (owner, ref, self._clock(), self._seal(owner, key)),
            )
        return ref

    def key(self, owner: str, ref: str) -> str | None:
        with self._lock, closing(self._connect()) as db:
            row = db.execute("SELECT secret FROM garmin_key WHERE owner = ? AND ref = ?", (owner, ref)).fetchone()
        return self._open(owner, row[0]) if row else None

    def update(self, owner: str, rev: int, changes: dict) -> int:
        """Writes the given entries (None removes one); keys no longer in use are deleted."""
        if set(changes) - ENTRIES:
            raise AccountError("Unbekannter Eintrag")
        with self._lock, closing(self._connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            keys_rev, data = self._read(db, owner)
            touches_keys = any(name in changes for name in KEY_ENTRIES)
            if touches_keys and rev != keys_rev:
                raise Conflict
            before = key_refs(data)
            for name, value in changes.items():
                if value is None:
                    data.pop(name, None)
                else:
                    data[name] = value
            if len(json.dumps(data)) > MAX_BYTES:
                raise AccountError("Zu viele Daten")
            if touches_keys:
                refs = key_refs(data)
                stored = dict(db.execute("SELECT ref, created FROM garmin_key WHERE owner = ?", (owner,)).fetchall())
                if refs - set(stored):
                    raise AccountError("Unbekannter Schlüssel")
                old = self._clock() - UNUSED_KEY_AGE
                for ref, created in stored.items():
                    if ref not in refs and (ref in before or created < old):
                        db.execute("DELETE FROM garmin_key WHERE owner = ? AND ref = ?", (owner, ref))
                keys_rev += 1
            db.execute(
                "INSERT INTO account VALUES (?, ?, ?) ON CONFLICT (owner) DO UPDATE SET keys_rev = excluded.keys_rev, data = excluded.data",
                (owner, keys_rev, self._seal(owner, data)),
            )
        return keys_rev

    def delete(self, owner: str) -> None:
        with self._lock, closing(self._connect()) as db, db:
            db.execute("DELETE FROM garmin_key WHERE owner = ?", (owner,))
            db.execute("DELETE FROM account WHERE owner = ?", (owner,))


def store_from_env() -> AccountStore:
    path, key_file = os.environ.get("ACCOUNTS_DB", "").strip(), os.environ.get("ACCOUNTS_KEY_FILE", "").strip()
    if not path or not key_file:
        raise RuntimeError("With Access configured, ACCOUNTS_DB and ACCOUNTS_KEY_FILE must be set")
    return AccountStore(Path(path), Path(key_file).read_bytes())
