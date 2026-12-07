#!/usr/bin/env python3
"""Manage invite links for garmin-dashboard (run on the Pi, needs kubectl).

    tools/invite.py list               names of all invites
    tools/invite.py add "Anna"         new invite, prints the link ONCE
    tools/invite.py revoke "Anna"      locks Anna out (takes effect within about a minute)

Invites live in the Kubernetes Secret apps/garmin-dashboard-invites, key `invites`, one
`name:sha256(token)` line per person. Only the hash is stored: a lost link cannot be shown
again, revoke it and add a new one. The script never logs or stores the token itself.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import secrets
import subprocess
import sys

NAMESPACE = "apps"
SECRET = "garmin-dashboard-invites"
KEY = "invites"
URL = "https://garmin.darwin-labs.org/"


def kubectl(*args: str, stdin: str | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(["kubectl", "-n", NAMESPACE, *args], input=stdin, text=True, capture_output=True)


def load() -> list[tuple[str, str]]:
    result = kubectl("get", "secret", SECRET, "-o", "json")
    if result.returncode != 0:
        if "NotFound" in result.stderr:
            return []
        sys.exit(f"kubectl get secret failed: {result.stderr.strip()}")
    data = json.loads(result.stdout).get("data") or {}
    text = base64.b64decode(data.get(KEY, "")).decode()
    entries = []
    for line in text.splitlines():
        name, sep, digest = line.strip().rpartition(":")
        if sep and name:
            entries.append((name, digest))
    return entries


def save(entries: list[tuple[str, str]]) -> None:
    text = "".join(f"{name}:{digest}\n" for name, digest in entries) or "# keine Einladungen\n"
    manifest = {
        "apiVersion": "v1",
        "kind": "Secret",
        "metadata": {"name": SECRET, "namespace": NAMESPACE, "labels": {"app.kubernetes.io/part-of": "garmin-dashboard"}},
        "type": "Opaque",
        "data": {KEY: base64.b64encode(text.encode()).decode()},
    }
    result = kubectl("apply", "-f", "-", stdin=json.dumps(manifest))
    if result.returncode != 0:
        sys.exit(f"kubectl apply failed: {result.stderr.strip()}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list")
    sub.add_parser("init", help="create the Secret without invites (before the first deploy)")
    add = sub.add_parser("add")
    add.add_argument("name")
    revoke = sub.add_parser("revoke")
    revoke.add_argument("name")
    args = parser.parse_args()

    entries = load()
    names = [name for name, _ in entries]
    if args.cmd == "list":
        print("\n".join(names) if names else "(keine Einladungen)")
    elif args.cmd == "init":
        save(entries)
        print(f"Secret {NAMESPACE}/{SECRET} bereit ({len(entries)} Einladungen)")
    elif args.cmd == "add":
        name = args.name.strip().replace(":", " ").replace("\n", " ")
        if not name or name in names:
            sys.exit(f"Name leer oder schon vergeben: {name!r} (erst revoke)")
        token = secrets.token_urlsafe(32)
        save(entries + [(name, hashlib.sha256(token.encode()).hexdigest())])
        print(f"Einladung für {name} (nur jetzt sichtbar, gültig in etwa einer Minute):")
        print(f"{URL}?invite={token}")
    elif args.cmd == "revoke":
        if args.name not in names:
            sys.exit(f"Keine Einladung für {args.name!r}")
        save([(n, d) for n, d in entries if n != args.name])
        print(f"{args.name} gesperrt (wirkt in etwa einer Minute)")


if __name__ == "__main__":
    main()
