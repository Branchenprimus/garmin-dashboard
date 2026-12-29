# Garmin Datenanalyse

Private Single-Page-Auswertung der Garmin-Trainingsdaten: Punktdiagramm aller
Läufe, Radfahrten oder Schwimmeinheiten (Datum × Pace bzw. Tempo, Farbe = Ø Herzfrequenz).

## Stack

- **Backend:** Python 3.12+, FastAPI. Liefert die Seite, Demodaten und einen
  Proxy zur Garmin-API. Der Server speichert je Konto nur Garmin-Schlüssel und
  Einstellungen (verschlüsselt), keine Aktivitäten.
- **Frontend:** natives HTML/CSS/JS mit [Apache ECharts](https://echarts.apache.org/)
  5.6.0, lokal unter `app/static/vendor/` abgelegt (keine CDN-Aufrufe). Für den
  PDF-Export dort außerdem jsPDF 2.5.2 und svg2pdf.js 2.2.4 (MIT, Lizenzen in
  `vendor/PDF-LICENSES.txt`), geladen erst beim ersten PDF.
  Fenster-Filter, Clustering und Einfärbung laufen komplett im Browser, damit
  Regler ohne Serverrundlauf in Echtzeit reagieren.
- **Deployment:** AutoAppDeploy (`Branchenprimus/auto-app-deploy`): Tag `v*` →
  GitHub Actions → GHCR (arm64) → `apps/garmin-dashboard.yaml` → Argo CD → k3s
  auf dem Pi, Namespace `apps`, erreichbar nach Google-Login über Cloudflare Access (siehe „Zugang und Konto“).

## Zugang und Konto

Vor der App sitzt Cloudflare Access: Anmeldung mit Google, rein kommen nur die Adressen aus der
Policy „Garmin Dashboard: erlaubte Personen“ (Cloudflare-Dashboard → Zero Trust → Access controls →
Policies). Personen dort eintragen oder entfernen, kein Deploy nötig. Die Anmeldung hält 30 Tage.

- Die App prüft Cloudflares Token (`Cf-Access-Jwt-Assertion`) selbst: Signatur, Aussteller, `ACCESS_AUD`
  und Ablauf (`app/access.py`). Ohne gültiges Token gibt es nur eine Hinweisseite (403).
- Garmin-Schlüssel und Einstellungen gehören zur E-Mail-Adresse und gelten auf allen Geräten
  (`app/accounts.py`): SQLite unter `ACCOUNTS_DB`, verschlüsselt mit dem Schlüssel aus `ACCOUNTS_KEY_FILE`
  (Secret `apps/garmin-dashboard-accounts`). Geht dieses Secret verloren, sind die gespeicherten Schlüssel weg
  und müssen neu eingegeben werden. Wer Zugriff auf Secret und Volume hat, kann sie entschlüsseln.
- Der Browser bekommt gespeicherte Garmin-Schlüssel nicht zurück, nur einen Verweis (`ref:…`), den allein
  dieses Konto benutzen kann. Ausnahme ist das Lese-Token der Körperdaten, das braucht der Browser selbst.
- Beim ersten Login übernimmt `account.js` Schlüssel und Einstellungen, die der Browser schon hatte.
  Meldet sich jemand anderes im selben Browser an, werden die lokalen Daten der vorigen Person gelöscht.
- „Konto-Daten löschen“ in den Einstellungen entfernt alles vom Server. Wer nur aus der Policy fliegt, kommt nicht
  mehr rein, die verschlüsselten Einträge bleiben aber liegen.
- Rate Limits: 60 Anfragen ohne Anmeldung je Minute und Adresse, Garmin-Proxy 30 Aufrufe je Minute und
  Person, dazu das Traefik-Limit am Ingress (auto-app-deploy).
- Ohne `ACCESS_TEAM_DOMAIN` und `ACCESS_AUD` läuft die App ohne Anmeldung und ohne Konto (lokal, Tests):
  dann bleibt alles im Browser. Nur eine von beiden Variablen: die App startet nicht.
- `robots.txt` verbietet alles, `X-Robots-Tag: noindex, nofollow` an jeder Antwort.

## Körperdaten

Die Daten kommen nicht von Garmin, sondern vom eigenen Health-Empfänger (z. B. auf dem Pi:
Waage per Bluetooth, Kalorien und Makros per iOS-Kurzbefehl). In den Einstellungen unter
„Körperdaten“ Adresse und **Lese-Token** eintragen; beides gehört zum Konto, der Browser
holt die Daten direkt (`GET`, `Authorization: Bearer <token>`), dieser Server sieht sie nie.

- Antwort: `{"days": [{"date": "2026-12-18", "weight_kg": 92.4, "body_fat_pct": 20.1,
  "kcal": 2450, "protein_g": 160, "carbs_g": 260, "fat_g": 75}]}`; fehlende Werte weglassen.
- Der Empfänger muss CORS für die App-Adresse erlauben (`Access-Control-Allow-Origin`,
  `Access-Control-Allow-Headers: Authorization`).
- Die Content Security Policy lässt nur Quellen aus `BODY_SOURCE_ORIGINS` zu
  (Leerzeichen- oder Komma-getrennt, z. B. `https://health.example.org`); ohne die Variable
  kann der Browser keine Körperdaten laden.
- Das „i“ neben „Körperdaten“ in den Einstellungen beschreibt die Schnittstelle vollständig
  (Anfrage, Antwort, Felder mit erlaubten Werten, CORS, Fehler). Ändert sich `Body.parse`, dort nachziehen.

Mit Gewicht aus der eigenen Quelle (nie mit Demodaten) kommt beim Laufen dazu (`app/static/weight.js`,
getestet in `tests/js/weight.test.cjs`):

- **Gewicht und Pace** (Entwicklung): Ergebnis als Satz, darunter die Pace im Z2-Bereich über die Zeit
  (Punkte je Woche, geglättete Linie) und gestrichelt die Pace, wenn sich nur das Gewicht geändert hätte.
  Verglichen wird erstes gegen letztes Drittel der Läufe. Modell: 1 % Gewicht = 0,6 % Pace (Cureton 1978,
  Läufe mit Zusatzgewicht) bis
  1 % (Energiebedarf proportional zum Gewicht). Mit Zielgewicht dieselbe Rechnung nach vorn.

## Diagramm

| Bedienelement | Wirkung |
| --- | --- |
| Lauf / Rad / Schwimmen (oben, neben dem Status) | schaltet die Sportart um. Alle Sportarten sind schon geladen, das Umschalten zeichnet nur neu. Zeitfenster, HF-Filter, Cluster-Stufe und ausgeblendete Zonen gelten für alle; den Achsenbereich (Pace/Tempo) merkt sich jede Sportart selbst |
| Triathlon (vierter Knopf, ab zwei Sportarten mit Aktivitäten) | Gesamtbild: Schwimmen, Rad und Laufen als drei Bahnen untereinander, jede mit eigener y-Achse, gemeinsame Zeitachse, Zoom und Voreinstellungen. Farbe = HF-Zone, jede Sportart nach ihren eigenen Garmin-Zonen (ohne Garmin-Zonen aus der max. HF); die Zonen oben rechts sind zugleich Filter (Klick blendet eine Zone in allen Bahnen aus). Die Leisten unter dem Diagramm zeigen **Stunden** statt km, jeder Block nach Sportart geteilt (Farben in der Legende oben). Ohne y-Zoom; Wettkämpfe, die als eine Multisport-Aktivität aufgezeichnet sind, erscheinen als ihre Schwimm-, Rad- und Laufteile (Wechsel fallen weg) |
| Körper (fünfter Knopf, Waage) | Gewicht und Ernährung, eine Zeile je Tag: Punkte = Gewicht, linke Leiste Gewicht, Körperfett, Kalorien, Protein, Kohlenhydrate (KH), Fett (Umschalt+Klick stapelt sie wie bei den Sportarten). Leisten unter dem Diagramm: Ø kcal je erfasstem Tag der Woche, des Monats usw. Cluster = Mittel über n Tage, Trend, Voreinstellungen und „Entwicklung“ (Ø Gewicht, Ø Körperfett, Tage gewogen, Ø Kalorien und Makros, Tage erfasst) wie überall. Tastatur: K. Der Knopf erscheint nur, wenn Körperdaten da sind (eigene Quelle, sonst bei den Demodaten Beispieltage) |
| Ziehen im Diagramm | verschiebt Datum und Pace 1:1 mit der Maus (wie Trading-Charts) |
| Touchpad zwei Finger / Mausrad | hoch/runter verschiebt die Pace-Achse, links/rechts (bzw. Shift+Mausrad) die Zeitachse |
| Touchpad-Pinch / Strg+Mausrad / Cmd+Mausrad | ändert die Größe des Zeitfensters um den Cursor; mit Shift die Pace-Achse (Touchscreen-Pinch zoomt wie bisher beide Achsen). Safari-Gesten werden ebenfalls ausgewertet; `#debug-wheel` an der URL zeigt die rohen Wheel-Events zur Fehlersuche |
| Linker / unterer Slider | Pace- bzw. Datumsfenster; die breiten Griffe an den Enden ändern die Größe, Fläche verschiebt |
| Rand des Entwicklungszeitraums / Vergleichs im Diagramm | ziehen ändert die Länge direkt in der Grafik (alle Sportarten, auch Touch); der sichtbare Bereich bleibt dabei stehen |
| Griff oben in der Mitte des Entwicklungszeitraums / Vergleichs | ziehen verschiebt den ganzen Zeitraum, die Länge bleibt |
| Zeitleisten unter dem Diagramm | oben Entwicklungszeitraum (EZ, im Code `win`): dafür gelten die Kennzahlen; unten Sichtbereich (SB, im Code `view`): der gezeigte Ausschnitt. Doppelklick stellt nur die eigene Leiste auf die ganze Historie, nochmal führt zurück; der Vergleichsbalken halbiert sich |
| Farbbalken oben | Farbskala der Ø Herzfrequenz und zugleich HF-Filter (zwei Griffe) |
| km-Farbskalen (Wochen-km … Jahres-km) | nur in voller Größe; passt sie nicht in eine Zeile, wird sie ausgeblendet |
| Legende | Garmin-HF-Zonen ein-/ausblenden. Jede Zone hat einen eigenen Farbverlauf: Die Punktfarbe zeigt, wie hoch die Ø HF innerhalb der Zone liegt |
| Linke Leiste „Kennzahl“ | Was die Y-Achse zeigt: Pace/Tempo (oben), HF, Schrittlänge, Kadenz, Leistung, Relative Leistung (Garmins Leistungszustand), Bodenkontaktzeit, SWOLF, Distanz, Dauer, Höhenmeter, Temperatur (Laufen/Rad: Luft laut Wetterdaten, Freiwasser: Uhrsensor), Trainingsbelastung, je nach Sportart. Klick: nur diese Kennzahl; Umschalt+Klick (Touch: lange drücken): weitere dazu oder weg, bis zu 4 Spuren untereinander mit gemeinsamer Zeitachse. Triathlon: eine Kennzahl für alle drei Sportarten. Knöpfe ohne Werte sind ausgegraut. Gespeichert je Sportart; „Entwicklung“ zeigt die gewählten Kennzahlen oben unter „Im Diagramm“ |
| Rechte Leiste | 10 Cluster-Stufen (1, 2, 3, 4, 5, 6, 8, 10, 15, 20) als Mini-Grafik mit *n* Punkten; Klick auf Stufe *n* fasst je *n* zeitlich aufeinanderfolgende Aktivitäten **innerhalb einer HF-Zone** zusammen. Tastatur: 1–9 und 0 wählen die Stufen der Reihe nach (1→1 … 6→6, 7→8, 8→10, 9→15, 0→20) |
| Analyse (unter den Cluster-Stufen) | **Linien** (N): Verbindungslinien an/aus, Standard an. **= HF** (gleiche HF, H): Linien und Cluster gruppieren nach gleicher Ø Herzfrequenz statt nach HF-Zone; die Breite einer Gruppe ist darunter wählbar (1, 2, 3, 5, 8, 13, 21 bpm, Standard 5: 140–144, 145–149, …). Unabhängig von „Linien“. Punktfarben, Legende und Zonenfilter bleiben nach HF-Zone, ebenso **Trend** (A). **Ziele** (Umschalt+O, nur mit aktivem Ziel): Ziellinien ein- und ausblenden, derselbe Schalter wie in Entwicklung. Gilt für alle Sportarten (Körper: nur Linien und Trend), gespeichert im Browser bzw. Konto |
| Auf eine Linie zeigen | hebt sie mit ihren Punkten hervor, alles andere wird blass (je HF-Zone, bei „= HF“ je HF-Gruppe; alle Sportarten). Daneben erscheinen Anzahl, km, Zeitraum und je Sportart die wichtigsten Kennzahlen mit Pfeil: das letzte Drittel der Aktivitäten dieser Linie im Entwicklungszeitraum gegen das erste (ab 9 Aktivitäten). Regeln, Gewichtung und Farben wie in „Entwicklung“: ≈ heißt innerhalb der üblichen Schwankung, grau heißt ohne Wertung (z. B. Kadenz). Auf einem Punkt erscheint stattdessen dessen eigener Tooltip |
| Werkzeuge oben rechts | Nur Icons: Ziele, Entwicklung, Export, Einstellungen, ganz rechts Zurücksetzen (linksdrehender Pfeil). Ab 1640 px Fensterbreite (dann passen Volumenskalen und alle Namen in die zweite Kopfzeile) stehen die Namen immer daneben; schmaler schiebt sich der Knopf beim Darüberfahren (oder Tastaturfokus) nach links auf und zeigt seinen Namen. Beim Darüberfahren spielt immer eine kleine passende Animation (Trendlinie zeichnet sich, Pfeil wippt nach unten, Zahnrad dreht, Pfeil dreht links herum); ohne Animation bei „Bewegung reduzieren“, auf Touchgeräten nur Icons |
| Jahr / Quartal / Monat / Woche (neben der Sportart) | Zoom-Voreinstellungen: Klick zoomt das Zeitfenster auf die letzten 12 Monate, 3 Monate, den letzten Monat bzw. die letzten 7 Tage bis heute (höchstens bis zum Achsenende); erneuter Klick auf denselben Knopf führt zur vorherigen Ansicht zurück. Der aktive Knopf zeigt den Zeitraum („04.11.–03.12.“, beim Jahr mit Jahreszahl; nach Klick auf einen Block unter dem Diagramm kalendrisch: „KW 49 · 26“, „Dez 2026“, „Q4 2026“, „2026“) mit ‹ › an den Rändern, die um eine Einheit vor/zurück springen (nicht über heute bzw. den Datenbeginn hinaus). Die Pfeile verschwinden, sobald das Fenster anders verändert wird. Voreinstellungen öffnen „Entwicklung“ nicht; Block-Klicks teilen sich denselben Zustand |
| Zurücksetzen | Standardansicht wiederherstellen |
| Entwicklung (Diagramm mit Trendpfeil) | Kennzahlen des Zeitfensters gegen den gleich langen Zeitraum davor, als Kacheln mit Änderung (grün besser, rot schlechter) und Wochenverlauf. Siehe „Entwicklung“ |
| Export (Quadrat mit Pfeil) | Vorschau und Download: PNG (1920 × 1080), SVG oder Vektor-PDF der aktuellen Ansicht in 16:9, ohne Regler und Bedienelemente, mit optionaler Titelzeile. Die Vorschau folgt live dem Zeitfenster (wie die Entwicklung; nach jeder Vorschau eine Pause so lang wie ihr Aufbau, damit das Ziehen flüssig bleibt). Dateiname `garmin-datenanalyse-<sportart>-<datum>.<format>` |
| Zahnrad | Einstellungen: Garmin-Schlüssel (mehrere, mit Namen), Auto-Sync, HF-Zonen (bei Garmin-Zonen mit der max. HF laut Garmin), Pace höhenbereinigt (GAP, nur Laufen, Standard an; aus = echte Pace, gilt für Diagramm, Cluster, Entwicklung und Export), Zeiteinheiten (Woche / Monat / Quartal / Jahr, Standard alle an; mindestens eine bleibt an; eine ausgeschaltete Einheit verschwindet überall: Zoom-Knopf, Leiste und km-Skala unter dem Diagramm, Vergleich in „Entwicklung“, auch aus Auto), Farbschema; ganz unten „Aktuelle Ansicht“: sichtbare Aktivitäten (samt Ausreißern außerhalb der Achse) und Zeitraum |
| Status-Pille (neben dem Titel) | Name des Kontos: beim Einrichten abgefragt, in den Einstellungen oder mit dem Stift neben der Pille änderbar (erscheint beim Darüberfahren; Enter speichert, Esc bricht ab). Garmins Personal API liefert den Namen der Uhr nicht (Geräte-Endpunkte antworten mit 404); falls doch, steht er im Tooltip, sonst loggt der Server nur HTTP-Status und Feldnamen. Tooltip: letzte Synchronisierung. Bei Fehlern ⓘ antippen. Mit mehreren Schlüsseln öffnet ein Klick den Kontowechsel |
| Ziele (Zielscheibe) | Zielzeiten und Zielgewicht setzen, Abstand und Ampel sehen. Tastatur: O; Umschalt+O schaltet die Ziellinien an und aus. Siehe „Ziele“ |
| Seitenleiste | Ziele, Entwicklung, Export und Einstellungen schieben sich von rechts herein und stauchen das Diagramm. Breite an der linken Kante ziehen (oder mit Fokus auf der Kante ←/→, Doppelklick = Standard); sie bleibt im Browser gespeichert. Erneuter Klick aufs Icon, × oder Esc schließt. Auf dem Handy füllt sie den Bildschirm |
| Status oben links | grün = synchronisiert (Zeitpunkt), grau = Sync läuft, rot = Fehler (Klick zeigt ihn, mit „Erneut versuchen“) |

Die Ansicht (Zeit- und Pace-Fenster, HF-Filter, Cluster-Stufe, ausgeblendete Zonen)
wird im Browser gespeichert (`localStorage`, Schlüssel `laufanalyse.view`) und beim
nächsten Aufruf wiederhergestellt. Ein Fenster, das am Rand anliegt, bleibt dort
verankert, sodass neu synchronisierte Läufe sichtbar werden.

- y-Achse, schneller immer oben: Laufen höhenbereinigte Pace (Garmin Grade
  Adjusted Pace, min/km), Rad Ø Geschwindigkeit (km/h), Schwimmen Pace (min/100 m).
  Die Zeitachse reicht je Sportart von ihrer ersten bis zur letzten Aktivität plus
  eine Woche Rand; das gemeinsame Zeitfenster wandert beim Umschalten über seine
  Daten mit (ein Fenster am Rand bleibt am Rand). Die HF-Skala umfasst alle
  Sportarten, damit der HF-Filter überall dasselbe bedeutet. Die km-Leiste zeigt
  die gewählte Sportart.
- Wochen: senkrechte Linien an jedem Montag (ab 6 px Abstand) und darunter eine
  Volumenleiste mit einer Zelle je Woche. Farbe = Wochen-km (Akzentskala bis zum
  95. Perzentil), Zahl waagerecht oder, in schmalen Zellen, senkrecht; zu schmale
  Wochen zeigen nur die Farbe. Darunter ein flacher Monatsbalken in einer zweiten
  Akzentfarbe („Jan 25 · 158 km“, „158“ oder nur Farbe, je nach Platz), ein Quartalsbalken
  in einer vierten Akzentfarbe, je Schema klar verschieden von Woche, Monat und Jahr („Q4 25 · 412 km“; leere Quartale bleiben sichtbar) und ganz unten
  der schmalste Jahresbalken in Gelb (helle Schemata: Bernstein; „2025 · 2385 km“ oder
  „2025“; Referenz ist das stärkste Jahr, das laufende Jahr zählt bis heute). Gezählt
  werden alle Aktivitäten, unabhängig vom HF-Filter; leere Wochen bleiben sichtbar.
  Höhen 24 / 14 / 11 / 9 px (je 3 px Abstand) von der Detail- zur Kontextebene; in den
  Einstellungen ausgeschaltete Zeiteinheiten fallen samt Lücke weg. Ein kurzer Griff
  zwischen Diagramm und Leisten (wie der der Seitenleiste) ändert ihre Höhe: nach oben
  ziehen = höhere Leisten, das Diagramm gibt nach (0,6- bis 2,5-fach, alle im gleichen
  Verhältnis; ↑/↓ in 10-%-Schritten, Pos1 oder Doppelklick = Standard). Gespeichert im
  Browser (`laufanalyse.strips`), gilt auch für den Export.
- Klick auf eine Woche, einen Monat, ein Quartal oder ein Jahr zoomt das Zeitfenster in einer kurzen
  Animation genau auf diesen Block und öffnet dazu „Entwicklung“; erneuter Klick auf
  denselben Block führt zum Ausgangspunkt zurück (auch nach mehreren Block-Klicks) und
  schließt die Seitenleiste wieder, falls der Block-Klick sie geöffnet hat. Der passende
  Zoom-Knopf oben wird dabei aktiv (mit ‹ › blättert man blockweise weiter). Manuelles Verschieben oder
  Zoomen vergisst den Ausgangspunkt. Unter etwa 2,5 Monaten zeigt die Zeitachse Tage.
- Kreisgröße = Anzahl Läufe im Cluster; Gesamt-km eines Clusters im Tooltip.
- Jede HF-Zone (persönliche Garmin-Zonen der Sportart, sonst Garmins Standardzonen,
  sonst 10-bpm-Bänder; mit eigener max. HF gelten dieselben Zonen für alle) hat eigene
  Punkte und eine Linie, die ihre Punkte zeitlich verbindet. Ab Stufe 2
  bleiben die Einzelläufe blass im Hintergrund.
- Clusterbildung je HF-Zone (bewusst kein k-means/DBSCAN: es geht um den Verlauf
  über die Zeit bei gleicher Belastung, nicht um Gruppen im Merkmalsraum):
  1. Nie über eine Trainingspause hinweg: Die Aktivitäten einer Zone werden dort
     getrennt, wo der Abstand länger ist als 3 Wochen und als das Dreifache des
     üblichen (Median-)Abstands dieser Zone. Die Trendlinie verbindet die Punkte
     trotzdem durchgehend.
  2. Innerhalb eines Abschnitts Blöcke von *n* aufeinanderfolgenden Aktivitäten,
     vom Neuesten aus gezählt (der neueste Punkt ist immer vollständig). Ein Rest
     unter einem halben Block wird dem ältesten Block zugeschlagen statt als
     verrauschter Einzelpunkt zu stehen; Punkte haben daher *n* bis 1,5·*n*
     Aktivitäten.
  3. Physikalisch richtige Mittel: Pace = Gesamtzeit / Gesamtstrecke (nach Strecke
     gewichtet), Rad-Tempo = Gesamtstrecke / Gesamtzeit, HF nach Zeit gewichtet. Ein
     25-km-Lauf zählt also mehr als 3 km Auslaufen. Fehlt einer Aktivität die
     Strecke, gilt für den Punkt das einfache Mittel.
- Zugeordnet wird nach der Ø HF der Aktivität; ein Intervalltraining mit Ø HF in Z3
  landet also in Z3, auch wenn es Z2- und Z5-Abschnitte hatte. Die Zeit je HF-Zone
  pro Aktivität (Garmin `hrTimeInZone_1..5`) nutzt nur die Intensitätskarte der
  Entwicklung.
- Verschieben und Zoomen ändern nur die Ansicht; Daten werden nur bei HF-Filter
  oder Clusterstufe neu berechnet. Deshalb laufen Punkte im selben Frame mit.
- Die Pace-Achse endet kurz nach den langsamsten 2 % (Gehpausen, GPS-Fehler);
  beim Rad beginnt sie entsprechend kurz unter den langsamsten 2 %. Ausgeblendete
  Ausreißer zählt „Aktuelle Ansicht“ unten in den Einstellungen.

## Entwicklung

Alle Kennzahlen gelten für die gewählte Sportart und das aktuelle Zeitfenster (alle
Aktivitäten darin, unabhängig vom HF-Filter; reicht das Fenster in die Zukunft, zählt es
nur bis heute). Womit verglichen wird, entscheidet die App selbst und schreibt es samt
Grund über die Kacheln (Details im Tooltip jeder Kachel):

Im Triathlon-Modus zählen alle drei Sportarten zusammen: zuerst die Karte **Sport-Mix**
(Anteil an der Trainingszeit je Sportart, je Woche, Fenster gegen Vergleich), dann
**Basisdaten** (Dauer, Einheiten, Stunden und Einheiten je Woche, Trainingsbelastung, km
je Sportart gesamt und je Woche), **Effizienz** (Pace/Tempo bei Z2 je Sportart, jeweils
mit deren Zonen), **Intensität** (Garmins Zonenzeit über alle Sportarten) und **Konstanz**
(Wochen mit allen Sportarten, Einheiten je Woche und längste Pause je Sportart; ohne
Einheit einer Sportart ist das ganze Fenster die Pause). Vergleich wie bei Saisonsportarten.

| Zeitfenster | Vergleich |
| --- | --- |
| bis 8 Wochen | **Basis**: das Dreifache der Fensterlänge direkt davor (z. B. 2 Wochen gegen 6 Wochen davor). Je-Woche-Werte bleiben vergleichbar; längste Einheit, Serie und Pause werden fensterweise gemittelt |
| bis 6 Monate | **davor**: gleich langer Zeitraum direkt davor. Rad und Schwimmen: zuerst **Vorjahr** (Saison) |
| bis 1 Jahr | **Vorjahr**: derselbe Zeitraum ein Jahr früher |
| über 1 Jahr | nur **davor** (das Vorjahr würde sich mit dem Fenster überlappen) |
| genau eine Kalenderwoche (ab Montag), ein Monat, Quartal oder Jahr, z. B. nach Klick auf einen Block | zuerst der Block davor: **Vorwoche / Vormonat / Vorquartal / Vorjahr** |

Der obere Teil (Titel „Entwicklung | Sportart“, Pillen, Zeitstrahl und die Zeile
„Vergleich: … · Zeitfenster: …“) bleibt beim Scrollen stehen, nur die Kacheln laufen
darunter durch. Anzahl Wochen und Aktivitäten, die Art des Vergleichs und Hinweise
stehen im Tooltip dieser Zeile.

Über den Kacheln zeigt ein Zeitstrahl die ganze Historie der Sportart (Striche =
Aktivitäten) mit Zeitfenster (Akzentfarbe) und Vergleich (grau). Das Zeitfenster lässt
sich dort wie der Schieberegler der Hauptgrafik verschieben und an den Griffen in der
Länge ziehen (mindestens 1 Woche; Tastatur wie unten); die Grafik zieht mit. Vergleich
selbst wählen:
Chips **Auto / Basis / davor** und die Gruppe **Vorjahr / Vorquartal / Vormonat / Vorwoche**
(derselbe Zeitraum um ein Jahr, drei Monate, einen Monat bzw. 7 Tage verschoben; Monate
kalendergenau, der 31. wird zum Monatsletzten). Ist das Fenster länger als eine Woche, ein Monat
bzw. ein Quartal, springt ein Klick auf Vorwoche/Vormonat/Vorquartal mit dem Zeitfenster auf die
letzten 7 Tage, den letzten Monat bzw. die letzten 3 Monate bis heute (höchstens bis zum Ende der
Achse, also der neuesten Aktivität) und vergleicht dann. Der Sprung aktiviert den passenden
Zoom-Knopf oben; solange ein solches rollierendes Fenster aktiv ist, passt ein anderer
Vor-Chip das Fenster an seine Länge an (Vorwoche → 7 Tage, Vormonat → 1 Monat, Vorquartal → 3
Monate, Vorjahr → 12 Monate, mit gleichem Enddatum). Ein selbst gewähltes Fenster (z. B. ein
Monatsblock mit Vorjahr) bleibt dagegen stehen; wird eine gewählte Variante durch
Aufziehen des Fensters unpassend, übernimmt Auto. Alle wandern mit dem Fenster mit; bei
Auto ist die gewählte Variante gestrichelt markiert. Das „i“ rechts erklärt alle Varianten oder den Vergleichsbalken verschieben und an
den Kanten in der Länge ziehen (Tastatur: ←/→ eine Woche, mit Umschalt die Länge). Ein
gezogener Zeitraum bleibt auf festen Daten, auch wenn das Fenster wandert. Solange er aktiv
ist, steht die Pille **Custom** markiert da; eine andere Pille setzt zurück und blendet sie aus.
Schließt der Vergleich direkt ans Fenster an (Basis, davor, auch Vorjahr bei 12 Monaten oder
Vorquartal bei 3 Monaten), gibt es an der Naht nur einen Griff: Er zieht den Fensteranfang, das
Ende des Vergleichs zieht mit, und der Vergleich wird zu **Custom** (sonst würde Vorjahr usw. mit
dem Fenster springen und könnte es überlappen). Die Wahl
gilt je Sportart und bleibt im Browser (`laufanalyse.compare`); „Auto“ setzt zurück.
Werte, die mit der Länge wachsen (längste Einheit, Serie, Pause), werden bei anders
langen Vergleichen fensterweise gemittelt und mit „≈“ markiert, wenn die Längen nicht
aufgehen. Zeiträume, die vor der ersten Aktivität beginnen, zählen erst ab dieser.

Das Herz auf jeder Kachel setzt sie auf die Favoritenliste: Favoriten stehen ganz oben in
eigener Gruppe (in der Reihenfolge des Markierens) statt in ihrer Gruppe. Die Liste gilt
für alle Sportarten (Kennzahlen, die eine Sportart nicht hat, fehlen dort) und bleibt im
Browser (`laufanalyse.favorites`).

Das durchgestrichene Auge daneben blendet eine Kachel aus (auch die Intensitätskarte
hat eins): Sie rutscht nach unten in den grauen Bereich „Ausgeblendet“ und rechnet dort
gedimmt weiter; das Auge holt sie zurück. Eine Kennzahl ist entweder Favorit oder
ausgeblendet; das Herz auf einer ausgeblendeten Kachel blendet sie wieder ein. Gespeichert
wie die Favoriten für alle Sportarten (`laufanalyse.hidden`). Höchstens drei Kacheln je Reihe,
jede ein Drittel breit (schmale Leiste: weniger, mindestens 160 px); eine vierte beginnt die
nächste Reihe in derselben Breite, statt sich zu strecken.

Beim Verschieben ändert nichts seine Höhe: Vergleichs-/Fensterzeile (je 1 Zeile,
nebeneinander oder bei schmaler Leiste untereinander) und Kacheln (Name 2 Zeilen, Änderung und
Vergleichswert je 1 Zeile, Verlauf mit festem Platz) haben feste Zeilen; was nicht
passt, endet mit „…“ und steht vollständig im Tooltip.

Ein Vergleich braucht mindestens 3 Aktivitäten und muss zu mindestens der Hälfte in
der aufgezeichneten Zeit liegen, sonst nimmt die App die nächste Möglichkeit; passt
keine, steht „kein Vergleich“ da.

Pfeile erscheinen nur, wenn die Änderung größer ist als die übliche Schwankung:
Mittelwerte (Pace, Effizienz, Trainingseffekt) und Je-Woche-Werte werden mit dem
Standardfehler beider Zeiträume geprüft (Änderung ≥ 1,65 Standardfehler, also etwa
95 %); sonst steht „unverändert“ da. Für Werte ohne Streuung gelten Mindeständerungen
(längste Einheit 5 %, Serie 1 Woche, Pause 2 Tage, VO2max 1).
Der Verlauf unter jeder Kachel zeigt die Wochen des Fensters (höchstens 26 Punkte; längere
Fenster fassen mehrere Wochen zu einem Punkt zusammen), oben ist immer besser. Summen (km,
Dauer, Einheiten, Höhenmeter, Kalorien) sind je Punkt auf eine Woche umgerechnet. Die grau
gestrichelte waagerechte Linie ist das Normalniveau des Vergleichszeitraums auf derselben
Skala: bei Summen dessen Ø je Woche, bei der längsten Einheit die Ø längste je Woche, sonst
sein Wert (z. B. Ø Pace). So ist der Vergleich bei jeder Länge eindeutig („war diese Woche
über oder unter meinem Normalwert?“); ein Abschnitt-zu-Abschnitt-Vergleich wäre bei einem
längeren Vergleich (Basis) willkürlich.
Fährt man über einen Verlauf (oder über die Säulen der Intensitätskarte), markiert eine
senkrechte Linie mit Punkt denselben Abschnitt in allen Kacheln; jede zeigt dann den Wert
dieses Abschnitts, die Änderung gegen das Normalniveau und die Daten
(„30.09.–06.10. · Basis Ø 37,5 je Woche“; mehrwöchige Abschnitte: „(je Woche)“).
Die Säule der Intensitätskarte hebt sich hervor. Die Kacheln rechnen beim Verschieben und Zoomen live mit
(einmal je Bildschirm-Frame).

| Gruppe | Kennzahl |
| --- | --- |
| Intensität | Anteil locker (Z1–2), mittel (Z3) und hart (Z4–5) an Garmins Zeit je HF-Zone, summiert über das Fenster. Breite Karte mit den Wochen als 100-%-Säulen und den Balken Fenster/Vergleich, darunter drei Kacheln (Änderung in Prozentpunkten, signifikant über die Wochenanteile). Ausgeblendet mit eigener max. HF (Garmins Zonenzeit passt dann nicht zu den Zonen) und wenn Garmin keine Zonenzeiten liefert |
| Effizienz | Pace (Rad: Tempo) bei Z2 bzw. bei mittlerer HF, falls keine Zonen; Meter je Herzschlag (Ø Geschwindigkeit / Ø HF) |
| Basisdaten | Summen: Distanz, Dauer, Einheiten, Höhenmeter (nicht Schwimmen), Kalorien; längste Einheit. Mittel: Ø Distanz und Ø Dauer je Einheit, Pace/Tempo im Schnitt (Pace nach Strecke, Tempo nach Zeit gewichtet, wie die Uhr), Ø HF (nach Dauer gewichtet), Ø Höhenmeter je km. Je Woche: km, Einheiten, Stunden, Höhenmeter. Summen gegen einen längeren Vergleich (Basis) werden fensterweise gemittelt; ob sich eine Summe „verändert“ hat, entscheidet ihr Wochenwert (Woche-zu-Woche-Streuung), damit beide übereinstimmen |
| Konstanz | Anteil Wochen mit Training; Wochen in Folge (eine laufende leere Woche bricht die Serie nicht); längste Pause |
| Garmin | VO2max (letzter Wert), Ø aerober Trainingseffekt, Trainingsbelastung je Woche, Ø maximale HF, Ø Kadenz und Schrittlänge (Laufen), Ø Trittfrequenz (Rad), Ø Leistung (Laufleistung oder Powermeter), Ø SWOLF (Schwimmen) – jeweils nur, wenn Garmin den Wert liefert |

## Prognose

Ganz oben in „Entwicklung“: vorhergesagte Wettkampfzeit über die Zeit, je Sportart mit ihren
Distanzen als Chips (Laufen 5 km, 10 km, HM, M · Rad 50, 100, 150 km · Schwimmen 1000, 2000 m ·
Triathlon Sprint, Olympisch, 70.3, Langdistanz, dazu eigene Distanzen aus „Ziele“; Auswahl je Sportart im Browser gespeichert). Das Diagramm zeigt das
Zeitfenster: Linie = Prognose (wöchentlich, Garmin täglich), Band = optimistisch bis pessimistisch,
Punkte = eigene Wettkämpfe über diese Distanz (±5 %). Groß steht der Wert am Fensterende, daneben
die Änderung gegenüber dem Ende des Vergleichs (ohne Vergleich: Fensteranfang), grün = schneller.
Triathlon zeigt die Teilzeiten. Unter dem Diagramm steht, worauf die Zahl beruht.

Einstellungen → **Prognose**: **Garmin** (Standard) oder **Eigenes Modell**, das „i“ daneben erklärt das
Modell. Garmin liefert nur Laufprognosen (5 km bis Marathon, Race Predictor, täglicher Verlauf über
`/metrics-service/metrics/racepredictions/daily/{displayName}`) und die Rad-FTP
(`/biometric-service/biometric/latestFunctionalThresholdPower/CYCLING`); `POST /api/garmin/predictions`
holt beides nach jedem Sync (höchstens alle 12 h, ab der ersten Aktivität, höchstens 6 Jahre, in
Jahresstücken). Verweigert Garmin sie für den Schlüssel, rechnet überall das eigene Modell; mit
„Garmin“ steht das eigene Modell beim Laufen gestrichelt daneben.

Eigenes Modell (`app/static/prognose.js`, getestet in `tests/js/prognose.test.cjs`):

- **Laufen:** VDOT (Jack Daniels) je Lauf der letzten 6 Wochen (ab 15 min, 3 km) aus höhenbereinigter
  Pace und Anteil an der HF-Reserve (Swain: %HFR = %VO2-Reserve), Hitze herausgerechnet,
  oberes Viertel → Zeiten nach Daniels. Marathon und über 25 km: Tanda (Wochen-km und mittlere Pace
  von 8 Wochen), nie schneller als Daniels. Mindestens 3 geeignete Läufe.
- **Ruhe- und max. HF:** Ruhe-HF gemessen (Median 4 Wochen, `/userstats-service/wellness/daily`), sonst aus
  Garmins Zonen (höchstens 60) oder 55. Max. HF der Zonen; wer ihr bei mindestens 30 Einheiten im Jahr nahe
  kommt (≥ 92 %), ohne sie zu erreichen, bekommt die zweithöchste gemessene + 3. Rad und Schwimmen nie über Laufen.
- **Rad:** mit Leistungsdaten FTP aus der besten Fahrt (8 Wochen, P·(min/60)^0,07) oder,
  wenn höher, Median aus P·0,8/Anteil HF-Reserve (höchstens + 25 %), bzw. Garmins FTP,
  Rennleistung FTP·(h)^-0,15, Geschwindigkeit per Physik auf flacher Strecke (Gewicht aus „Körper“,
  sonst 75 kg, + 9 kg Rad, CdA 0,32, Crr 0,005). Ohne Leistung: Theil-Sen Tempo gegen Anteil max. HF
  auf Outdoor-Fahrten (≤ 20 Hm/km, per Physik auf flach umgerechnet), bei 0,91·(h)^-0,08 der max. HF.
- **Schwimmen:** Einheiten ab 400 m (8, bei wenigen 16 Wochen), Riegel 1,06, schnellstes Viertel.
- **Triathlon:** Teilzeiten × Ermüdung (Schwimmen 1,03, Rad 1,03, Laufen 1,12 / 1,25) + Wechsel 7 / 12 min
  (aus den Startzeiten der eigenen Rennen angepasst).
- **Strecke** (nur Ziele): Laufen exp(a·Hm/km + b·(°C − 12)), a und b per Regression ln(Pace) gegen HF, Hm/km und
  Wärme über die eigenen Läufe, mit Literaturwerten (0,5 % und 0,35 %) als Prior. Rad per Physik: Anstieg und
  Abfahrt auf 4 %, Gruppe mit 72 % des Luftwiderstands.
- **Lange Einheiten:** längste der letzten 8 Wochen gegen den Bedarf (Marathon etwa 30 km, Rad 70 %, Schwimmen
  75 % der Distanz). Fehlt etwas, wächst das Band zur langsamen Seite (bis 15 %), die Verlässlichkeit ist
  niedrig (< 70 % des Bedarfs), mittel (< 100 % oder kein eigenes Rennen) oder hoch.
- **Kalibrierung je Person:** eigene Wettkämpfe (Garmin-Ereignistyp „race“ oder Name wie „Stadtlauf“,
  „Halbmarathon“, „Triathlon“ bei ≥ 80 % max. HF) werden aus den Daten davor nachgerechnet; der
  mittlere Log-Fehler, gewichtet mit n/(n+2), korrigiert spätere Prognosen, die Streuung (Start 5–10 %)
  gibt das Band. Multisport-Rennen korrigieren jede Teildisziplin für sich; Rennen
  anderer Länge (0,5 / 0,25) und aus einer anderen Formel (0,5) zählen weniger. Nichts ist auf eine Person
  fest eingestellt. Für die Erkennung speichert der Sync Aktivitätstyp, Wettkampf-Kennzeichen und die
  Zugehörigkeit von Multisport-Teilen (einmal ein vollständiger Sync).

## Ziele

Knopf links neben „Entwicklung“ (`app/static/goals.js` rechnet und speichert, `goals-view.js` zeichnet).
„Ziel setzen“ fragt der Reihe nach: Sportart (oder Gewicht) und Distanz, Name und Datum (beides
freiwillig), Strecke (Höhenmeter, Temperatur, Rad allein oder in der Gruppe; freiwillig), Zielzeit, beim Triathlon die Aufteilung per Slider mit Schlössern, Zusammenfassung.
Ziele sind gleichwertig, jedes hat eine Karte mit Abstand zur heutigen Prognose, bearbeiten,
deaktivieren (keine Ampel, keine Linien) und löschen.

- **Ampel** (nur mit Datum): Der Trend der Prognose (Theil-Sen, 12 Wochen, höchstens 8 %) wird bis zum
  Termin verlängert. Grün = erreicht das Ziel, orange = Ziel liegt im Prognoseband, rot = außerhalb.
  Reicht der Trend, fehlen aber lange Einheiten (Verlässlichkeit niedrig), steht statt Grün „Zu wenig Daten“.
- **Zielgewicht:** ein einziger Wert, die Einstellung `goalWeight`, die auch „Gewicht und Pace“ benutzt.
  Trend aus 6 Wochen (höchstens 1 % je Woche), orange bis 1,5 % daneben.
- **Schalter „Ziele“** unter „Analyse“ neben dem Diagramm und in Entwicklung (ein Zustand), für alle Sportarten: Zieltempo im Hauptdiagramm (Gewicht im
  Körper-Tab), Ziellinie und fehlende Minuten in der Prognose, Renndistanz in „Längste Einheit“.

Gespeichert im Browser unter `goals`, mit Login zusätzlich verschlüsselt im Konto.

## Farbschemata

Wald (Standard), One Dark, Dracula, Nord, Monokai (dunkel), Solarized Light und
GitHub Light (hell), angelehnt an die bekannten Editor-Themes, mit kräftigen Farben.
Gewählt in den Einstellungen unter „Darstellung“, gespeichert im Browser unter
`laufanalyse.theme` (eigener Schlüssel, Garmin-Schlüssel und Einstellungen bleiben
unberührt). Das Schema gilt auch für Exporte. Die Farben sind CSS-Variablen je
`[data-theme]` in `app.css`. Die HF-Skala läuft in jedem Schema von Blau (niedrig) über
Gelb (Mitte) und Orange zu dunklem Rot (hoch); die Übergänge dazwischen werden über den
Farbton aufgefüllt (Blau → Cyan → Grün → Gelb statt eines grauen Mischtons). Die Zonen
im Triathlon liegen auf festen Punkten: Z3 ist das Gelb, Z2 das Grün davor.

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

**Was wo liegt.** Angemeldet gehören Garmin-Schlüssel und Einstellungen zum Konto auf dem Server
(siehe „Zugang und Konto“); `localStorage` ist die Arbeitskopie (`laufanalyse.settings`, `.accounts`,
`.key` als Verweis). Nur im Browser liegen die Aktivitäten (IndexedDB `laufanalyse`, Rückfall auf
`localStorage`, wo IndexedDB fehlt) sowie Ansicht und Panelgrößen (`.view`, `.active`). Folgen:

- Ein neues Gerät braucht nur die Anmeldung; seine Aktivitäten lädt es beim ersten Sync selbst.
- Änderungen gehen kurz danach ans Konto. Klappt das nicht (offline), holt die Seite es später nach;
  andere offene Geräte sehen sie nach dem Neuladen.
- Auto-Sync läuft nur, solange die Seite offen ist (geprüft jede Minute und beim
  Zurückkehren in den Tab). „Jetzt synchronisieren“ geht jederzeit, auch bei aktivem Auto-Sync.
- Nach dem Löschen der Browserdaten lädt der erste Sync
  die gesamte Historie wieder von Garmin.
- Updates und Redeploys behalten Schlüssel und Einstellungen: Sie liegen im Konto (Volume `/data`)
  und im Browser, nicht im Container. Ändert sich das Datenformat (zuletzt für die Teilstücke von Multisport-Wettkämpfen, Datenversion 6), wird nur die Daten-Kopie
  verworfen und beim nächsten Sync neu geladen; `.key` und `.settings`
  werden nie umbenannt oder gelöscht. Voraussetzung: gleiche Adresse
  (`garmin.darwin-labs.org`), denn Browser-Speicher gilt je Domain.

**Mehrere Garmin-Schlüssel.** In den Einstellungen unter „Garmin-Verbindung“ lassen
sich weitere Schlüssel mit Namen (Alias) hinzufügen, umbenennen, auswählen und
entfernen. Die Status-Pille zeigt immer den Namen des aktiven Kontos (der erste wird beim
Einrichten abgefragt, ohne Eingabe „Mein Konto“); mit mehr als einem Schlüssel öffnet sie per
Klick eine Liste zum Wechseln.
- Der erste Schlüssel bleibt unter `laufanalyse.key` mit seinen Einstellungen in
  `.settings` (Versionen vor den Konten lesen ihn unverändert); weitere stehen mit
  Alias und eigenen persönlichen Einstellungen in `.accounts`, das gewählte Konto in
  `.active`. Die bisherigen Aktivitäten (`.data`) wurden einmalig in die IndexedDB
  übernommen.
- Je Konto: Aktivitäten, HF-Zonen (Garmin oder eigene max. HF) und GAP. Für alle
  gleich: Auto-Sync, Farbschema, Favoriten, Vergleichswahl.
- Wechseln zeigt sofort die gespeicherten Daten; ist das Konto fällig, folgt ein
  kurzer Abgleich. Auto-Sync gilt nur dem gezeigten Konto; ein laufender Sync gehört
  dem Konto, für das er gestartet wurde, auch wenn man währenddessen wechselt.
- Platz: rund 0,3 MB je 1000 Aktivitäten; zehn Konten sind wenige MB, für IndexedDB
  kein Thema (`localStorage` allein hätte nur etwa 5 MB).
- Entfernen löscht Schlüssel und lokale Daten dieses Kontos; höchstens 20 Schlüssel.

**Einrichtung** (Assistent beim ersten Besuch, später über das Zahnrad):

1. Personal-API-Schlüssel in Garmin Connect erzeugen:
   https://connect.garmin.com/app/settings/personalApiToken (Ablauf 30 Tage bis
   1 Jahr wählbar; der Schlüssel wird nur einmal angezeigt). Mehr braucht es
   nicht – kein OAuth, kein Garmin-Login in der App.
2. Schlüssel einfügen; die App prüft ihn sofort bei Garmin.
3. Erster Sync lädt die komplette Historie (Laufen, Rad, Schwimmen).

**Ablauf** (Garmin Connect **Personal API**, nur lesend; Endpunkte wie Garmins
offizieller Client [`garmin/connect-personal-api-python`](https://github.com/garmin/connect-personal-api-python)):

- `POST /api/garmin/check {key}` tauscht den Schlüssel gegen ein Token und meldet
  gültig/ungültig. Angemeldet speichert es einen gültigen Schlüssel im Konto und antwortet mit dem Verweis;
  die übrigen Garmin-Endpunkte nehmen Verweis oder Schlüssel.
- Datensätze enthalten, soweit Garmin sie liefert, auch VO2max, aeroben
  Trainingseffekt, Trainingsbelastung und Höhenmeter.
- `POST /api/garmin/details {key, ids}` (bis 10 IDs) liest je Lauf den Leistungszustand
  aus den Aktivitätsdetails (Stream `directPerformanceCondition`, Ø und Endwert); die
  Aktivitätsliste enthält ihn nicht. Der Browser holt ihn nach dem Sync für Läufe ohne
  Wert, neueste zuerst, mit Pausen, und speichert ihn mit dem Lauf.
- `POST /api/weather {items}` (bis 50 Aktivitäten) liefert die Lufttemperatur je Lauf und
  Radfahrt aus den historischen Wetterdaten von [Open-Meteo](https://open-meteo.com/) (CC BY 4.0,
  nicht kommerziell): Mittel über die Dauer aus den Stundenwerten. An Open-Meteo gehen nur der auf
  0,1° (etwa 10 km) gerundete Startort und ein Zeitraum in Tagen. Der Browser holt fehlende Werte
  nach dem Sync und speichert sie mit der Aktivität. Indoor und ohne GPS gibt es keinen Wert.
- `POST /api/garmin/sync {key, since}` holt ein Token, liest je Sportart
  (`activityType` running, cycling, swimming – samt Untertypen wie Trail, Rolle,
  Freiwasser) seitenweise (ohne `since` die ganze Historie, sonst ab der neuesten
  Aktivität minus 3 Tage, damit nachträgliche Änderungen ankommen) und die
  HF-Zonen je Sportart; Antwort sind fertige Datensätze mit `sport`. Aktivitäten
  ohne Ø Herzfrequenz fehlen.
- Schlüssel, Token und Garmin-Antworttexte werden nie geloggt, Token und Antworttexte nie gespeichert;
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
node --test --experimental-test-coverage tests/js/*.test.cjs   # Abdeckung je Modul
```

Alle Rechnungen liegen in reinen Modulen ohne DOM und sind dort getestet:
`calc.js` (Achsen, Zeitfenster, Streifen-Referenzen und -Höhen, Zeit-Presets und ihre
Beschriftung, Aktivitäten-Mapping, Zahlenformate und Änderungstexte, Hover-Vergleich),
`trends.js` (Kennzahlen „Entwicklung“), `cluster.js` (Gruppen, Wochen/Monate/Quartale/Jahre),
`view.js`, `local.js`, `goals.js` (Ziele, Trend, Ampel); Server-seitig `app/garmin.py` (Einheiten-Umrechnung). `app.js` und
`insights.js` rufen sie nur auf.

- `tests/js/calc.test.cjs`: von Hand nachgerechnete Sollwerte.
- `tests/js/consistency.test.cjs`: über eine generierte Historie je Sportart: jede Kennzahl
  jedes Presets (rollierend und Kalenderblock, auch zurückgeschaltet) gleich einer einfachen
  Nachzählung, Vergleichszeitraum inklusive; Wochen-, Monats-, Quartals- und Jahressummen
  ergeben dieselbe Gesamtsumme; Streifenblock = Panel-Summe; Gesamtwert = Wochenrate ×
  Wochen; Sparkline-Summen = Gesamtwert. Die JS-Tests laufen in jeder Zeitzone
  (`TZ=UTC`, `TZ=America/New_York`, …).
- `tests/test_calc.py`: Pace/Tempo aus Garmin-Geschwindigkeit, Zonenzeiten, Extras,
  Stimmigkeit der Demodaten.
