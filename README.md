# Garmin Dashboard

Private Single-Page-Auswertung der Garmin-Trainingsdaten. Erste Ansicht:
Punktdiagramm aller Laufeinheiten (Datum × Ø Herzfrequenz).

## Stack

- **Backend:** Python 3.12+, FastAPI. Liefert die Seite, Demodaten und einen
  zustandslosen Proxy zur Garmin-API. Der Server speichert nichts.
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
| Touchpad-Pinch / Strg+Mausrad / Cmd+Mausrad | ändert die Größe des Zeitfensters um den Cursor; mit Shift die Pace-Achse (Touchscreen-Pinch zoomt wie bisher beide Achsen). Safari-Gesten werden ebenfalls ausgewertet; `#debug-wheel` an der URL zeigt die rohen Wheel-Events zur Fehlersuche |
| Linker / unterer Slider | Pace- bzw. Datumsfenster; Griffe ändern die Größe, Fläche verschiebt |
| Farbbalken oben | Farbskala der Ø Herzfrequenz und zugleich HF-Filter (zwei Griffe) |
| Legende | Garmin-HF-Zonen ein-/ausblenden |
| Rechte Leiste | 10 Cluster-Stufen (1, 2, 3, 4, 5, 6, 8, 10, 15, 20) als Mini-Grafik mit *n* Punkten; Klick auf Stufe *n* fasst je *n* zeitlich aufeinanderfolgende Läufe **innerhalb einer HF-Zone** zusammen |
| Zurücksetzen | Standardansicht wiederherstellen |
| Zahnrad | Einstellungen: Garmin-Schlüssel, Auto-Sync, HF-Zonen |
| Status oben links | grün = synchronisiert (Zeitpunkt), grau = Sync läuft, rot = Fehler (Klick zeigt ihn, mit „Erneut versuchen“) |

Die Ansicht (Zeit- und Pace-Fenster, HF-Filter, Cluster-Stufe, ausgeblendete Zonen)
wird im Browser gespeichert (`localStorage`, Schlüssel `laufanalyse.view`) und beim
nächsten Aufruf wiederhergestellt. Ein Fenster, das am Rand anliegt, bleibt dort
verankert, sodass neu synchronisierte Läufe sichtbar werden.

- y-Achse: höhenbereinigte Pace (Garmin Grade Adjusted Pace), schneller oben.
- Wochen: senkrechte Linien an jedem Montag (ab 6 px Abstand) und darunter eine
  Volumenleiste mit einer Zelle je Woche. Farbe = Wochen-km (Grünskala bis zum
  95. Perzentil), Zahl waagerecht oder, in schmalen Zellen, senkrecht; Tooltip
  mit KW, km und Anzahl Läufe. Ist eine Woche schmaler als 12 px, zeigt die
  Leiste stattdessen Monatssummen (eigene Skala, Schlüssel oben wechselt auf
  „Monats-km“). Gezählt werden alle Läufe, unabhängig vom HF-Filter; Wochen ohne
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

Ohne Schlüssel zeigt die Seite einen reproduzierbaren Demo-Datensatz und öffnet
beim ersten Besuch den Einrichtungs-Assistenten.

## Daten und Garmin-Sync

**Alles liegt im Browser.** Schlüssel, Läufe, Einstellungen und Ansicht stehen im
`localStorage` des jeweiligen Browsers (`laufanalyse.key`, `.data`, `.settings`,
`.view`). Der Server hat keine Datenbank, kein Volume und keine Secrets; er leitet
Anfragen an Garmin nur weiter, weil Garmin keine direkten Browser-Aufrufe (CORS)
erlaubt. Folgen:

- Jedes Gerät/jeder Browser wird einmal eingerichtet und hat seinen eigenen Bestand.
- Auto-Sync läuft nur, solange die Seite offen ist (geprüft jede Minute und beim
  Zurückkehren in den Tab). Ist er aus, gibt es „Jetzt synchronisieren“.
- Browserdaten löschen = abmelden; nach erneutem Einrichten lädt der erste Sync
  die gesamte Historie wieder von Garmin.
- Updates und Redeploys behalten Schlüssel und Einstellungen: Sie liegen im Browser,
  nicht im Container. Ändert sich das Datenformat, wird nur die Lauf-Kopie
  (`.data`) verworfen und beim nächsten Sync neu geladen; `.key` und `.settings`
  werden nie umbenannt oder gelöscht. Voraussetzung: gleiche Adresse
  (`garmin.darwin-labs.org`), denn `localStorage` gilt je Domain.

**Einrichtung** (Assistent beim ersten Besuch, später über das Zahnrad):

1. Personal-API-Schlüssel in Garmin Connect erzeugen:
   https://connect.garmin.com/app/settings/personalApiToken (Ablauf 30 Tage bis
   1 Jahr wählbar; der Schlüssel wird nur einmal angezeigt). Mehr braucht es
   nicht – kein OAuth, kein Garmin-Login in der App.
2. Schlüssel einfügen; die App prüft ihn sofort bei Garmin.
3. Erster Sync lädt die komplette Laufhistorie.

**Ablauf** (Garmin Connect **Personal API**, nur lesend; Endpunkte wie Garmins
offizieller Client [`garmin/connect-personal-api-python`](https://github.com/garmin/connect-personal-api-python)):

- `POST /api/garmin/check {key}` tauscht den Schlüssel gegen ein Token und meldet
  nur gültig/ungültig.
- `POST /api/garmin/sync {key, since}` holt ein Token, liest die Läufe
  seitenweise (ohne `since` die ganze Historie, sonst ab dem neuesten Lauf minus
  3 Tage, damit nachträgliche Änderungen ankommen) und die HF-Zonen; Antwort sind
  fertige Lauf-Datensätze. Läufe ohne Ø Herzfrequenz fehlen.
- Schlüssel, Token und Garmin-Antworttexte werden nie geloggt oder gespeichert;
  Fehler kommen als kurze deutsche Meldung (401 Schlüssel ungültig/abgelaufen,
  429 Rate-Limit, 502 sonst).

**HF-Zonen:** Standard sind die persönlichen Laufzonen aus Garmin. Ausgeschaltet
berechnet die App sie aus der eingegebenen maximalen HF nach Garmins
%HRmax-Methode (Zonenuntergrenzen 50/60/70/80/90 %); das Diagramm übernimmt
Änderungen sofort.

| Variable | Standard | Zweck |
| --- | --- | --- |
| `GARMIN_PERSONAL_API_BASE_URL` | `https://personal.connectapi.garmin.com` | Garmin-API (Tests: Fake-Server) |
| `SYNC_PAGE_SIZE` | `100` | Aktivitäten je Garmin-Abfrage |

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
