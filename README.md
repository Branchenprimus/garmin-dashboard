# Garmin Dashboard

Private Single-Page-Auswertung der Garmin-Trainingsdaten. Erste Ansicht:
Punktdiagramm aller Laufeinheiten (Datum × Ø Herzfrequenz).

## Stack

- **Backend:** Python 3.12+, FastAPI. Liefert die Seite und `GET /api/runs`.
- **Frontend:** natives HTML/CSS/JS mit [Apache ECharts](https://echarts.apache.org/)
  5.6.0, lokal unter `app/static/vendor/` abgelegt (keine CDN-Aufrufe).
  Fenster-Filter, Clustering und Einfärbung laufen komplett im Browser, damit
  Regler ohne Serverrundlauf in Echtzeit reagieren.
- **Deployment:** AutoAppDeploy (`Branchenprimus/auto-app-deploy`): Tag `v*` →
  GitHub Actions → GHCR (arm64) → `apps/garmin-dashboard.yaml` → Argo CD → k3s
  auf dem Pi, Namespace `apps`, hinter Cloudflare Access.

## Diagramm

| Bedienelement | Wirkung |
| --- | --- |
| Ziehen im Diagramm | verschiebt Datum und Pace 1:1 mit der Maus (wie Trading-Charts) |
| Touchpad zwei Finger / Mausrad | hoch/runter verschiebt die Pace-Achse, links/rechts (bzw. Shift+Mausrad) die Zeitachse |
| Touchpad-Pinch / Strg+Mausrad | ändert die Größe des Zeitfensters um den Cursor; mit Shift die Pace-Achse (Touchscreen-Pinch zoomt wie bisher beide Achsen) |
| Linker / unterer Slider | Pace- bzw. Datumsfenster; Griffe ändern die Größe, Fläche verschiebt |
| Farbbalken oben | Farbskala der Ø Herzfrequenz und zugleich HF-Filter (zwei Griffe) |
| Legende | Garmin-HF-Zonen ein-/ausblenden |
| Rechte Leiste | 10 Cluster-Stufen (1, 2, 3, 4, 5, 6, 8, 10, 15, 20) als Mini-Grafik mit *n* Punkten; Klick auf Stufe *n* fasst je *n* zeitlich aufeinanderfolgende Läufe **innerhalb einer HF-Zone** zusammen |
| Zurücksetzen | Standardansicht wiederherstellen |

Die Ansicht (Zeit- und Pace-Fenster, HF-Filter, Cluster-Stufe, ausgeblendete Zonen)
wird im Browser gespeichert (`localStorage`, Schlüssel `laufanalyse.view`) und beim
nächsten Aufruf wiederhergestellt. Ein Fenster, das am Rand anliegt, bleibt dort
verankert, sodass neu synchronisierte Läufe sichtbar werden.

- y-Achse: höhenbereinigte Pace (Garmin Grade Adjusted Pace), schneller oben.
- Wochen: senkrechte Linien an jedem Montag (ab 6 px Abstand) und darunter eine
  Volumenleiste mit einer Zelle je Woche. Farbe = Wochen-km (Grünskala bis zum
  95. Perzentil), Zahl sobald die Zelle breit genug ist; Tooltip mit KW, km und
  Anzahl Läufe. Gezählt werden alle Läufe, unabhängig vom HF-Filter; Wochen ohne
  Lauf bleiben als leere Zelle sichtbar.
- Kreisgröße = Anzahl Läufe im Cluster; Gesamt-km eines Clusters im Tooltip.
- Jede HF-Zone (persönliche Garmin-Laufzonen, sonst 10-bpm-Bänder) hat eigene
  Punkte und eine Trendlinie, die ihre Punkte zeitlich verbindet. Ab Stufe 2
  bleiben die Einzelläufe blass im Hintergrund.
- Ein Clusterpunkt liegt auf Ø Datum und Ø Pace seiner Läufe; die neueste Gruppe
  ist immer vollständig, ein Rest fällt auf die ältesten Läufe.
- Verschieben und Zoomen ändern nur die Ansicht; Daten werden nur bei HF-Filter
  oder Clusterstufe neu berechnet. Deshalb laufen Punkte im selben Frame mit.
- Die Pace-Achse endet kurz nach den langsamsten 2 % (Gehpausen, GPS-Fehler);
  ausgeblendete Ausreißer werden in der Statuszeile gezählt.

## Lokal entwickeln

```sh
python3 -m venv .venv
.venv/bin/pip install -e '.[dev]'
.venv/bin/uvicorn app.main:app --reload --port 8000
```

Seite: http://127.0.0.1:8000

`DATA_SOURCE=demo` (Standard) erzeugt einen reproduzierbaren Demo-Datensatz.

### Mit echten Garmin-Daten

1. Personal-API-Schlüssel in Garmin Connect erzeugen:
   https://connect.garmin.com/app/settings/personalApiToken (Ablauf 30 Tage
   bis 1 Jahr wählbar; der Schlüssel wird nur einmal angezeigt).
2. Schlüssel lokal speichern (gleicher Standardpfad wie Garmins offizieller Client):

   ```sh
   mkdir -p ~/.config/garmin
   install -m 600 /dev/null ~/.config/garmin/connect-personal-api-key
   $EDITOR ~/.config/garmin/connect-personal-api-key
   ```

3. Feldnamen prüfen (gibt nur Namen und Typen aus, keine Werte), dann synchronisieren:

   ```sh
   .venv/bin/python -m app.sync --show-fields
   .venv/bin/python -m app.sync --once
   DATA_SOURCE=garmin .venv/bin/uvicorn app.main:app --reload --port 8000
   ```

## Garmin-Sync

- Garmin Connect **Personal API** (seit Oktober 2026), nur Lesezugriff, nur Pull.
  Endpunkte und Token-Ablauf wie in Garmins offiziellem Client
  [`garmin/connect-personal-api-python`](https://github.com/garmin/connect-personal-api-python):
  Schlüssel → `POST /personalapitoken-service/…/token` (JWT, 24 h, kein Refresh) →
  `GET /activitylist-service/activities/search/activities?activityType=running`.
- Läuft im App-Prozess alle `SYNC_INTERVAL_SECONDS` (Standard 900) und beim Start.
  Erster Lauf: komplette Laufhistorie seitenweise; danach nur ab dem neuesten
  gespeicherten Lauf minus 3 Tage (erfasst auch nachträgliche Änderungen).
- Speicher: SQLite (`DATABASE_PATH`), Rohdaten der Aktivitäts-Zusammenfassung
  werden mitgespeichert. Ohne Ø Herzfrequenz erscheinen Läufe nicht im Diagramm.
- Das Token bleibt nur im Speicher. Schlüssel, Token und Garmin-Antworttexte
  werden nie geloggt oder gespeichert; Fehler nur als kurze Zusammenfassung
  (`/api/status`, Badge auf der Seite).
- Die Seite fragt jede Minute `/api/status` ab und lädt bei neuer Datenversion
  nach; eingestellte Fenster bleiben erhalten.

| Variable | Standard | Zweck |
| --- | --- | --- |
| `DATA_SOURCE` | `demo` | `demo` oder `garmin` |
| `DATABASE_PATH` | `data/garmin.sqlite3` | SQLite-Datei |
| `GARMIN_PERSONAL_API_KEY_FILE` | `~/.config/garmin/connect-personal-api-key` | Schlüsseldatei |
| `GARMIN_PERSONAL_API_KEY` | – | Alternative zur Datei (hat Vorrang) |
| `SYNC_ENABLED` | `true` | Hintergrund-Sync an/aus |
| `SYNC_INTERVAL_SECONDS` | `900` | Intervall (min. 60) |
| `SYNC_PAGE_SIZE` | `100` | Aktivitäten je Abfrage |

## Deployment-Secret

Vor dem ersten Release auf dem Pi (Namespace `apps`) anlegen, Schlüssel nicht
in die Shell-History schreiben:

```sh
read -rs GARMIN_KEY && printf '%s' "$GARMIN_KEY" | sudo k3s kubectl -n apps \
  create secret generic garmin-dashboard --from-file=api-key=/dev/stdin; unset GARMIN_KEY
```

Schlüssel rotieren: Secret ersetzen, Pod neu starten.

## Pipeline

- `release.yaml`: Tests (Python + JS) laufen bei PRs, manuellem Start und Tags.
  Ein Tag `v*` baut danach das arm64-Image (Build-Cache über GitHub Actions).
  Ohne QEMU: Die Abhängigkeiten installiert der amd64-Runner als fertige
  arm64-Wheels (`pip --platform`), das Runtime-Image hat keine `RUN`-Schritte.
  Neue Abhängigkeiten brauchen deshalb ein Wheel für `manylinux…_aarch64`.
  Danach pusht der Job `:<tag>` und `:sha-<commit>` nach GHCR und schreibt
  `apps/garmin-dashboard.yaml` ins GitOps-Repo (mit Rebase/Retry).
  Ohne Secret `GITOPS_TOKEN` wird nur das Image veröffentlicht, mit Warnung.
- `image-artifact.yaml` (manuell): Fallback, wenn der Cluster nicht aus GHCR
  ziehen kann. Baut das Image eines Tags als Tarball-Artefakt (1 Tag Aufbewahrung):

  ```sh
  gh workflow run image-artifact.yaml -f tag=v0.1.0
  # auf dem Pi:
  gh run download <run-id> --repo Branchenprimus/garmin-dashboard -n image-v0.1.0 -D /tmp/img
  sudo k3s ctr -n k8s.io images import --platform linux/arm64 /tmp/img/image.tar
  ```

  Funktioniert, weil `pullPolicy: IfNotPresent` das importierte Image nutzt.

## Prüfen

```sh
.venv/bin/python -m pytest -q
node --test tests/js/*.test.cjs
```
