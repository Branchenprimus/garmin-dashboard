// Training trends for the "Entwicklung" panel: key figures of the current time window compared
// with a period the app picks itself (see chooseComparison), plus a small weekly series per figure.
// A change only counts when it is larger than the normal scatter of the values (see significant).
// Pure functions; exported for the Node tests.
(function (root) {
  "use strict";

  const DAY = 24 * 60 * 60 * 1000;
  const WEEK = 7 * DAY;
  const MAX_BINS = 26; // sparkline points; longer windows bundle several weeks per point
  const SHORT_SPAN = 8 * WEEK; // up to here: compare with a longer base before the window
  const MEDIUM_SPAN = 26 * WEEK; // up to here: the period before; longer: the year before
  const BASE_FACTOR = 3; // base = three times the window
  const MIN_COUNT = 3; // a comparison period needs at least this many activities ...
  const MIN_COVERAGE = 0.5; // ... and must lie at least half within the recorded history
  const Z = 1.65; // change / standard error from which a change counts (about 95 %, one-sided)
  const SEASONAL = new Set(["bike", "swim", "tri"]);
  const YEAR = 366 * DAY;

  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  const mean = (xs) => (xs.length ? sum(xs) / xs.length : null);
  const variance = (xs) => {
    const m = mean(xs);
    return xs.length > 1 ? sum(xs.map((x) => (x - m) ** 2)) / (xs.length - 1) : null;
  };

  function shiftYear(t, years) {
    const d = new Date(t);
    d.setFullYear(d.getFullYear() + years);
    return d.getTime();
  }

  // Calendar shifts (local time, so a week stays Monday 00:00 across DST). A month shift keeps
  // the day, clamped to the month's end (31 March -> 28/29 February).
  function shiftMonths(t, months) {
    const d = new Date(t);
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + months);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
    return d.getTime();
  }

  function shiftDays(t, days) {
    const d = new Date(t);
    d.setDate(d.getDate() + days);
    return d.getTime();
  }

  // "Same period earlier" presets: shift, the longest window without overlap, and what they say.
  const EARLIER = {
    yoy: { shift: (t) => shiftYear(t, -1), short: "Vorjahr", unit: "Jahr", one: "ein Jahr", label: "gleicher Zeitraum im Vorjahr" },
    qoq: { shift: (t) => shiftMonths(t, -3), short: "Vorquartal", unit: "Quartal", one: "ein Quartal", label: "gleicher Zeitraum ein Quartal früher" },
    mom: { shift: (t) => shiftMonths(t, -1), short: "Vormonat", unit: "Monat", one: "ein Monat", label: "gleicher Zeitraum einen Monat früher" },
    wow: { shift: (t) => shiftDays(t, -7), short: "Vorwoche", unit: "Woche", one: "eine Woche", label: "gleicher Zeitraum eine Woche früher" },
  };
  const KIND_UNIT = { yoy: "year", qoq: "quarter", mom: "month", wow: "week" };
  const OVERLAP_SLACK = 2 * 60 * 60 * 1000; // DST and rounding

  // Can the window [t0, t1) be compared with itself one week/month/quarter earlier without
  // overlapping? Vorjahr is always offered (as before); over a year it overlaps.
  function earlierAvailable(kind, t0, t1) {
    if (kind === "yoy") return true;
    const e = EARLIER[kind];
    return !!e && e.shift(t1) <= t0 + OVERLAP_SLACK;
  }

  // Is [a, b) exactly one calendar week (Monday), month, quarter or year? Then Auto compares it
  // with the block before (e.g. after a click on a month in the volume strip).
  function calendarBlock(a, b) {
    const d = new Date(a);
    if (d.getHours() || d.getMinutes() || d.getSeconds() || d.getMilliseconds()) return null;
    const near = (x, y) => Math.abs(x - y) < OVERLAP_SLACK;
    if (d.getDay() === 1 && near(b, shiftDays(a, 7))) return "wow";
    if (d.getDate() !== 1) return null;
    if (d.getMonth() === 0 && near(b, shiftYear(a, 1))) return "yoy";
    if (d.getMonth() % 3 === 0 && near(b, shiftMonths(a, 3))) return "qoq";
    if (near(b, shiftMonths(a, 1))) return "mom";
    return null;
  }

  // Values of fn(runs of the week) for each full 7-day step from a (a last part under half a
  // week is left out): the week-to-week scatter behind a "per week" figure.
  function weekly(rs, a, b, fn) {
    const out = [];
    for (let w = a; w + WEEK / 2 <= b; w += WEEK) {
      const end = Math.min(b, w + WEEK);
      out.push(fn(rs.filter((r) => r.t >= w && r.t < end)) * (WEEK / (end - w)));
    }
    return out;
  }
  const has = (v) => typeof v === "number" && Number.isFinite(v);

  // ---- intensity: Garmin's seconds per HR zone (its own zones), in three levels ----
  // easy = Z1+Z2, moderate = Z3, hard = Z4+Z5; shares of the time with a zone (time below
  // Z1 counts nowhere, as at Garmin). null without any zone time.
  const LEVELS = ["easy", "mid", "hard"];
  function intensity(rs) {
    const secs = [0, 0, 0];
    for (const r of rs) {
      const z = r.zoneS;
      if (!z) continue;
      secs[0] += z[0] + z[1];
      secs[1] += z[2];
      secs[2] += z[3] + z[4];
    }
    const total = secs[0] + secs[1] + secs[2];
    if (!(total > 0)) return null;
    return { easy: (100 * secs[0]) / total, mid: (100 * secs[1]) / total, hard: (100 * secs[2]) / total, seconds: total };
  }

  // ---- triathlon: share of training time per sport ----
  const MIX = ["swim", "bike", "run"];
  function mix(rs) {
    const h = { swim: 0, bike: 0, run: 0 };
    for (const r of rs) if (r.sport in h) h[r.sport] += (r.duration || 0) / 60;
    const total = h.swim + h.bike + h.run;
    if (!(total > 0)) return null;
    return { swim: (100 * h.swim) / total, bike: (100 * h.bike) / total, run: (100 * h.run) / total, hours: total };
  }

  // Monday 00:00 local time of the week containing t.
  function weekStart(t) {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  }

  function nextWeek(t) {
    const d = new Date(t);
    d.setDate(d.getDate() + 7);
    return d.getTime();
  }

  // Speed in metres per minute from the sport's y metric (run/swim pace, bike km/h).
  function metresPerMinute(r, sport) {
    if (!(r.pace > 0)) return null;
    if (sport === "bike") return (r.pace * 1000) / 60;
    if (sport === "swim") return 100 / r.pace;
    return 1000 / r.pace;
  }

  function quantile(sorted, q) {
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
  }

  // HR band for "pace at the same heart rate": Garmin's Z2, else the 30-60 % band of all activities.
  function efficiencyBand(zones, runs) {
    if (zones && Array.isArray(zones.floors) && zones.floors.length >= 3) {
      return { lo: zones.floors[1], hi: zones.floors[2], zone: "Z2" };
    }
    const hrs = runs.map((r) => r.hr).filter(has).sort((a, b) => a - b);
    if (hrs.length < 4) return null;
    const lo = Math.round(quantile(hrs, 0.3));
    const hi = Math.round(quantile(hrs, 0.6)) + 1;
    return hi > lo ? { lo, hi, zone: null } : null;
  }

  // Weeks (Monday based) overlapping [a, b) and the set of those with at least one activity.
  function weekStats(runs, a, b) {
    const all = [];
    for (let w = weekStart(a); w < b; w = nextWeek(w)) all.push(w);
    const active = new Set(runs.map((r) => weekStart(r.t)));
    return { all, active };
  }

  // Weeks in a row with training, counted back from the period's last week. The last week only
  // counts if it has training (a week in progress doesn't break the streak).
  function streak(runs, a, b) {
    const { all, active } = weekStats(runs, a, b);
    let i = all.length - 1;
    if (i >= 0 && !active.has(all[i])) i -= 1;
    let n = 0;
    for (; i >= 0 && active.has(all[i]); i--) n += 1;
    return n;
  }

  function longestBreak(runs, a, b) {
    if (!runs.length) return null;
    const ts = runs.map((r) => r.t).sort((x, y) => x - y);
    let gap = 0;
    for (let i = 1; i < ts.length; i++) gap = Math.max(gap, ts[i] - ts[i - 1]);
    // The open end counts too: no training since the last activity up to the period end (or now).
    gap = Math.max(gap, Math.min(b, Date.now()) - ts[ts.length - 1]);
    return Math.max(0, Math.round(gap / DAY));
  }

  function latest(runs, key) {
    let best = null;
    for (const r of runs) if (has(r[key]) && (!best || r.t > best.t)) best = r;
    return best ? best[key] : null;
  }

  // Figure definitions. value(runs, a, b) -> number|null for the activities in [a, b).
  // better: "up" | "down" | "none"; delta: "pct" (relative) or "abs" (difference).
  function definitions(sport, inverse, band, withIntensity, tri) {
    const weeks = (a, b) => (b - a) / WEEK;
    const total = (rs, k) => sum(rs.map((r) => r[k] || 0));
    // Mean of k weighted by w (pace by distance, speed and HR by time); plain mean without weights.
    const weighted = (rs, k, w) => {
      const ok = rs.filter((r) => has(r[k]) && r[w] > 0);
      const tw = total(ok, w);
      return tw > 0 ? sum(ok.map((r) => r[k] * r[w])) / tw : mean(rs.map((r) => r[k]).filter(has));
    };
    const perBeat = (rs) => rs.map((r) => {
      const v = metresPerMinute(r, sport);
      return v && r.hr > 0 ? v / r.hr : null;
    }).filter(has);
    // Per-week figures: their scatter is the week-to-week scatter.
    const perWeek = (fn) => (rs, a, b) => weekly(rs, a, b, fn);
    const efficiency = [];
    if (band) {
      efficiency.push({
        key: "zonePace",
        label: band.zone ? `bei ${band.zone} (${band.lo}–${band.hi - 1} bpm)` : `bei ${band.lo}–${band.hi - 1} bpm`,
        format: "metric",
        better: inverse ? "down" : "up",
        delta: "abs",
        value: (rs) => mean(rs.filter((r) => r.hr >= band.lo && r.hr < band.hi).map((r) => r.pace)),
        samples: (rs) => rs.filter((r) => r.hr >= band.lo && r.hr < band.hi).map((r) => r.pace),
      });
    }
    efficiency.push({
      key: "ef",
      label: "Meter je Herzschlag",
      hint: "Ø Geschwindigkeit geteilt durch Ø HF: steigt, wenn du bei gleichem Puls schneller wirst",
      format: "ef",
      better: "up",
      delta: "pct",
      value: (rs) => mean(perBeat(rs)),
      samples: (rs) => perBeat(rs),
    });
    // Share per level; its scatter: the shares of the weeks that have zone times.
    const share = (level) => ({
      value: (rs) => { const i = intensity(rs); return i ? i[level] : null; },
      samples: (rs, a, b) => {
        const out = [];
        for (let w = a; w + WEEK / 2 <= b; w += WEEK) {
          const i = intensity(rs.filter((r) => r.t >= w && r.t < Math.min(b, w + WEEK)));
          if (i) out.push(i[level]);
        }
        return out;
      },
    });
    const intensityGroup = withIntensity ? [{
      key: "intensity",
      title: "Intensität",
      figures: [
        Object.assign({ key: "easyShare", label: "Anteil locker (Z1–2)", hint: "Anteil der Trainingszeit in Garmins HF-Zonen 1–2", format: "pct", better: "none", delta: "abs" }, share("easy")),
        Object.assign({ key: "midShare", label: "Anteil mittel (Z3)", hint: "Anteil der Trainingszeit in Garmins HF-Zone 3", format: "pct", better: "none", delta: "abs" }, share("mid")),
        Object.assign({ key: "hardShare", label: "Anteil hart (Z4–5)", hint: "Anteil der Trainingszeit in Garmins HF-Zonen 4–5", format: "pct", better: "none", delta: "abs" }, share("hard")),
      ],
    }] : [];
    if (sport === "tri") return triDefinitions(tri, weeks, total, perWeek, intensityGroup);
    if (sport === "body") return bodyDefinitions();
    const groups = [
      { key: "efficiency", title: "Effizienz", figures: efficiency },
      {
        key: "basis",
        title: "Basisdaten",
        figures: [
          // Totals grow with the length of the period: a longer comparison is taken window by window.
          // sameAs: changed or not as its per-week rate (week-to-week scatter), so both agree.
          { key: "kmTotal", sum: true, label: "Distanz gesamt", format: "km", better: "up", delta: "pct", perSpan: true, sameAs: "kmWeek", minChange: { rel: 0.05 }, value: (rs) => total(rs, "distance") },
          { key: "hoursTotal", sum: true, label: "Dauer gesamt", format: "hours", better: "up", delta: "pct", perSpan: true, sameAs: "hoursWeek", minChange: { rel: 0.05 }, value: (rs) => total(rs, "duration") / 60 },
          { key: "count", sum: true, label: "Einheiten", format: "num0", better: "up", delta: "abs", perSpan: true, sameAs: "sessionsWeek", zero: true, minChange: { abs: 1 }, value: (rs) => rs.length },
          ...(sport === "swim" ? [] : [
            { key: "elevationTotal", sum: true, label: "Höhenmeter gesamt", format: "num0", unit: "m", better: "up", delta: "pct", perSpan: true, sameAs: "elevation", zero: true, minChange: { rel: 0.05 }, needs: "elevation", value: (rs) => total(rs, "elevation") },
          ]),
          { key: "calories", sum: true, label: "Kalorien gesamt", format: "num0", unit: "kcal", better: "none", delta: "pct", perSpan: true, zero: true, minChange: { rel: 0.05 }, needs: "calories", value: (rs) => total(rs, "calories") },
          { key: "longest", label: "Längste Einheit", format: "km", better: "up", delta: "pct", spark: "max", perSpan: true, minChange: { rel: 0.05 }, value: (rs) => (rs.length ? Math.max(...rs.map((r) => r.distance || 0)) : null) },
          // Per activity: the scatter is the activity-to-activity scatter.
          { key: "kmAvg", label: "Ø Distanz je Einheit", format: "km", better: "none", delta: "pct", zero: false, value: (rs) => (rs.length ? total(rs, "distance") / rs.length : null), samples: (rs) => rs.map((r) => r.distance || 0) },
          { key: "durationAvg", label: "Ø Dauer je Einheit", format: "min", better: "none", delta: "pct", zero: false, value: (rs) => (rs.length ? total(rs, "duration") / rs.length : null), samples: (rs) => rs.map((r) => r.duration || 0) },
          // Weighted like a watch would: pace by distance, speed by time.
          { key: "paceAvg", label: "im Schnitt", hint: inverse ? "Gesamtdauer durch Gesamtdistanz (nach Strecke gewichtet)" : "Gesamtdistanz durch Gesamtdauer (nach Zeit gewichtet)", format: "metric", better: inverse ? "down" : "up", delta: "abs", value: (rs) => weighted(rs, "pace", inverse ? "distance" : "duration"), samples: (rs) => rs.map((r) => r.pace) },
          { key: "hrAvg", label: "Ø Herzfrequenz", hint: "nach Dauer gewichtet", format: "num0", unit: "bpm", better: "none", delta: "abs", minChange: { abs: 2 }, value: (rs) => weighted(rs, "hr", "duration"), samples: (rs) => rs.map((r) => r.hr) },
          ...(sport === "swim" ? [] : [
            { key: "climbPerKm", label: "Ø Höhenmeter je km", hint: "wie hügelig: Höhenmeter geteilt durch Strecke", format: "num1", unit: "m/km", better: "none", delta: "pct", zero: false, needs: "elevation", value: (rs) => { const w = rs.filter((r) => has(r.elevation) && r.distance > 0); return w.length ? total(w, "elevation") / total(w, "distance") : null; }, samples: (rs) => rs.filter((r) => has(r.elevation) && r.distance > 0).map((r) => r.elevation / r.distance) },
          ]),
          // Per week: comparable across periods of any length.
          { key: "kmWeek", label: "km je Woche", format: "km", better: "up", delta: "pct", value: (rs, a, b) => total(rs, "distance") / weeks(a, b), samples: perWeek((w) => total(w, "distance")) },
          { key: "sessionsWeek", label: "Einheiten je Woche", format: "num1", better: "up", delta: "pct", value: (rs, a, b) => rs.length / weeks(a, b), samples: perWeek((w) => w.length) },
          { key: "hoursWeek", label: "Stunden je Woche", format: "hours", better: "up", delta: "pct", value: (rs, a, b) => total(rs, "duration") / 60 / weeks(a, b), samples: perWeek((w) => total(w, "duration") / 60) },
          ...(sport === "swim" ? [] : [
            { key: "elevation", label: "Höhenmeter je Woche", format: "int", better: "up", delta: "pct", needs: "elevation", value: (rs, a, b) => total(rs, "elevation") / weeks(a, b), samples: perWeek((w) => total(w, "elevation")) },
          ]),
        ],
      },
      {
        key: "consistency",
        title: "Konstanz",
        figures: [
          {
            key: "activeWeeks",
            label: "Wochen mit Training",
            format: "pct",
            better: "up",
            delta: "abs",
            value: (rs, a, b) => {
              const { all, active } = weekStats(rs, a, b);
              return all.length ? (100 * all.filter((w) => active.has(w)).length) / all.length : null;
            },
            samples: perWeek((w) => (w.length ? 100 : 0)),
          },
          { key: "streak", label: "Wochen in Folge", format: "weeks", better: "up", delta: "abs", spark: false, perSpan: true, minChange: { abs: 1 }, value: (rs, a, b) => streak(rs, a, b) },
          { key: "break", label: "Längste Pause", format: "days", better: "down", delta: "abs", spark: false, perSpan: true, minChange: { abs: 2 }, value: (rs, a, b) => longestBreak(rs, a, b) },
        ],
      },
      {
        key: "garmin",
        title: "Garmin",
        figures: [
          { key: "vo2max", label: "VO2max", format: "num0", better: "up", delta: "abs", spark: "last", minChange: { abs: 1 }, value: (rs) => latest(rs, "vo2max") },
          { key: "te", label: "Ø Aerober Trainingseffekt", format: "num1", better: "none", delta: "abs", zero: false, value: (rs) => mean(rs.map((r) => r.teAerobic).filter(has)), samples: (rs) => rs.map((r) => r.teAerobic).filter(has) },
          { key: "load", label: "Trainingsbelastung je Woche", format: "int", better: "none", delta: "pct", needs: "load", value: (rs, a, b) => sum(rs.map((r) => r.load || 0)) / weeks(a, b), samples: perWeek((w) => sum(w.map((r) => r.load || 0))) },
          { key: "maxHrAvg", label: "Ø maximale HF", format: "num0", unit: "bpm", better: "none", delta: "abs", needs: "maxHr", minChange: { abs: 2 }, value: (rs) => mean(rs.map((r) => r.maxHr).filter(has)), samples: (rs) => rs.map((r) => r.maxHr).filter(has) },
          ...(sport === "run" ? [
            { key: "cadence", label: "Ø Kadenz", format: "num0", unit: "spm", better: "none", delta: "abs", needs: "cadence", minChange: { abs: 2 }, value: (rs) => mean(rs.map((r) => r.cadence).filter(has)), samples: (rs) => rs.map((r) => r.cadence).filter(has) },
            { key: "stride", label: "Ø Schrittlänge", format: "num2", unit: "m", better: "up", delta: "abs", needs: "stride", minChange: { abs: 0.02 }, value: (rs) => mean(rs.map((r) => r.stride).filter(has)), samples: (rs) => rs.map((r) => r.stride).filter(has) },
            { key: "gct", label: "Ø Bodenkontaktzeit", format: "num0", unit: "ms", better: "down", delta: "abs", needs: "gct", minChange: { abs: 5 }, value: (rs) => mean(rs.map((r) => r.gct).filter(has)), samples: (rs) => rs.map((r) => r.gct).filter(has) },
            { key: "pc", label: "Ø Leistungszustand", hint: "Garmins relative Leistung (−20 … +20), Ø über jeden Lauf", format: "num1", better: "up", delta: "abs", needs: "pc", minChange: { abs: 1 }, value: (rs) => mean(rs.map((r) => r.pc).filter(has)), samples: (rs) => rs.map((r) => r.pc).filter(has) },
          ] : []),
          ...(sport === "bike" ? [{ key: "cadence", label: "Ø Trittfrequenz", format: "num0", unit: "rpm", better: "none", delta: "abs", needs: "cadence", minChange: { abs: 2 }, value: (rs) => mean(rs.map((r) => r.cadence).filter(has)), samples: (rs) => rs.map((r) => r.cadence).filter(has) }] : []),
          ...(sport === "swim" ? [{ key: "swolf", label: "Ø SWOLF", format: "num0", unit: "", better: "down", delta: "abs", needs: "swolf", hint: "Sekunden plus Züge je Bahn: kleiner ist effizienter", minChange: { abs: 1 }, value: (rs) => mean(rs.map((r) => r.swolf).filter(has)), samples: (rs) => rs.map((r) => r.swolf).filter(has) }] : []),
          // Running power or a power meter on the bike; only when Garmin has it.
          { key: "power", label: "Ø Leistung", format: "num0", unit: "W", better: "up", delta: "pct", needs: "power", minChange: { rel: 0.03 }, value: (rs) => mean(rs.map((r) => r.power).filter(has)), samples: (rs) => rs.map((r) => r.power).filter(has) },
          { key: "temp", label: "Ø Temperatur", hint: sport === "swim" ? "Wassertemperatur, Uhrsensor" : "Lufttemperatur zu Ort und Uhrzeit, Wetterdaten von Open-Meteo", format: "num0", unit: "°C", better: "none", delta: "abs", needs: "temp", minChange: { abs: 1 }, value: (rs) => mean(rs.map((r) => r.temp).filter(has)), samples: (rs) => rs.map((r) => r.temp).filter(has) },
        ],
      },
    ];
    return intensityGroup.concat(groups);
  }

  // Triathlon: overall volume, km and sessions per sport, pace at Z2 per sport (each with its own
  // zones), weeks with every sport and the longest break per sport. Figures of one sport carry
  // `sport` (formatting, labels). tri: {sports: the sports present, bands: {sport: band|null}}.
  const TRI_NAMES = { swim: "Schwimmen", bike: "Rad", run: "Laufen" };
  function triDefinitions(tri, weeks, total, perWeek, intensityGroup) {
    const of = (k) => (rs) => rs.filter((r) => r.sport === k);
    const sports = tri.sports;
    const efficiency = sports.filter((k) => tri.bands[k]).map((k) => {
      const band = tri.bands[k];
      const inBand = (rs) => of(k)(rs).filter((r) => r.hr >= band.lo && r.hr < band.hi).map((r) => r.pace);
      return {
        key: `tri-zonePace-${k}`,
        sport: k,
        label: band.zone ? `bei ${band.zone} (${band.lo}–${band.hi - 1} bpm)` : `bei ${band.lo}–${band.hi - 1} bpm`,
        hint: `${TRI_NAMES[k]}: Ø Tempo der Einheiten in diesem HF-Bereich (Zonen dieser Sportart)`,
        format: "metric",
        better: k === "bike" ? "up" : "down",
        delta: "abs",
        value: (rs) => mean(inBand(rs)),
        samples: (rs) => inBand(rs),
      };
    });
    const kmPer = sports.map((k) => ({
      key: `tri-km-${k}`, sum: true, label: `${TRI_NAMES[k]} km gesamt`, format: "km", better: "up", delta: "pct", perSpan: true,
      sameAs: `tri-kmWeek-${k}`, zero: true, minChange: { rel: 0.05 }, value: (rs) => total(of(k)(rs), "distance"),
    }));
    const kmWeekPer = sports.map((k) => ({
      key: `tri-kmWeek-${k}`, label: `${TRI_NAMES[k]} km je Woche`, format: "km", better: "up", delta: "pct",
      value: (rs, a, b) => total(of(k)(rs), "distance") / weeks(a, b), samples: perWeek((w) => total(of(k)(w), "distance")),
    }));
    const sessionsPer = sports.map((k) => ({
      key: `tri-sessions-${k}`, label: `${TRI_NAMES[k]}: Einheiten je Woche`, format: "num1", better: "up", delta: "pct",
      value: (rs, a, b) => of(k)(rs).length / weeks(a, b), samples: perWeek((w) => of(k)(w).length),
    }));
    const breakPer = sports.map((k) => ({
      key: `tri-break-${k}`, label: `${TRI_NAMES[k]}: längste Pause`, format: "days", better: "down", delta: "abs", spark: false, perSpan: true,
      // No session of the sport at all: the whole period (up to now) is the break.
      minChange: { abs: 2 }, value: (rs, a, b) => (of(k)(rs).length ? longestBreak(of(k)(rs), a, b) : Math.max(0, Math.round((Math.min(b, Date.now()) - a) / DAY))),
    }));
    // Weeks in which every sport present in the data was trained.
    const allSports = (rs, a, b) => {
      const { all } = weekStats(rs, a, b);
      if (!all.length) return null;
      const per = sports.map((k) => new Set(of(k)(rs).map((r) => weekStart(r.t))));
      return (100 * all.filter((w) => per.every((set) => set.has(w))).length) / all.length;
    };
    const basis = {
        key: "basis",
        title: "Basisdaten",
        figures: [
          { key: "tri-hoursTotal", sum: true, label: "Dauer gesamt", format: "hours", better: "up", delta: "pct", perSpan: true, sameAs: "tri-hoursWeek", minChange: { rel: 0.05 }, value: (rs) => total(rs, "duration") / 60 },
          { key: "tri-count", sum: true, label: "Einheiten", format: "num0", better: "up", delta: "abs", perSpan: true, sameAs: "tri-sessionsWeek", zero: true, minChange: { abs: 1 }, value: (rs) => rs.length },
          { key: "tri-hoursWeek", label: "Stunden je Woche", format: "hours", better: "up", delta: "pct", value: (rs, a, b) => total(rs, "duration") / 60 / weeks(a, b), samples: perWeek((w) => total(w, "duration") / 60) },
          { key: "tri-sessionsWeek", label: "Einheiten je Woche", format: "num1", better: "up", delta: "pct", value: (rs, a, b) => rs.length / weeks(a, b), samples: perWeek((w) => w.length) },
          { key: "tri-load", label: "Trainingsbelastung je Woche", format: "int", better: "none", delta: "pct", needs: "load", value: (rs, a, b) => sum(rs.map((r) => r.load || 0)) / weeks(a, b), samples: perWeek((w) => sum(w.map((r) => r.load || 0))) },
          ...kmPer,
          ...kmWeekPer,
        ],
      };
    // Order: Basisdaten, Effizienz with Intensität (all sports' zone time), Konstanz.
    return [
      basis,
      ...(efficiency.length ? [{ key: "efficiency", title: "Effizienz", figures: efficiency }] : []),
      ...intensityGroup,
      {
        key: "consistency",
        title: "Konstanz",
        figures: [
          {
            key: "tri-allWeeks",
            label: sports.length === 3 ? "Wochen mit allen drei Sportarten" : "Wochen mit allen Sportarten",
            hint: `Anteil der Wochen mit mindestens einer Einheit in jeder Sportart (${sports.map((k) => TRI_NAMES[k]).join(", ")})`,
            format: "pct",
            better: "up",
            delta: "abs",
            value: allSports,
            samples: perWeek((w) => (sports.every((k) => w.some((r) => r.sport === k)) ? 100 : 0)),
          },
          ...sessionsPer,
          ...breakPer,
        ],
      },
    ];
  }

  // Körper tab: rows are days (weight from the scale, kcal and macros from the food log). Means
  // over the days that have the value; the scatter is the day-to-day scatter.
  function bodyDefinitions() {
    const vals = (k) => (rs) => rs.map((r) => r[k]).filter(has);
    const avg = (key, label, k, format, unit, better, hint) => ({
      key, label, hint: hint || null, format, unit, better, delta: "abs", zero: false, needs: k,
      value: (rs) => mean(vals(k)(rs)), samples: vals(k),
    });
    // Share of the period's days (up to now) with a value: how complete the log is.
    const share = (k) => (rs, a, b) => {
      const days = Math.max(1, Math.round((Math.min(b, Date.now()) - a) / DAY));
      return Math.min(100, (100 * rs.filter((r) => has(r[k])).length) / days);
    };
    const weekShares = (k) => (rs, a, b) => {
      const out = [];
      for (let w = a; w + WEEK / 2 <= b; w += WEEK) out.push(share(k)(rs.filter((r) => r.t >= w && r.t < w + WEEK), w, Math.min(b, w + WEEK)));
      return out;
    };
    return [
      {
        key: "body",
        title: "Körper",
        figures: [
          avg("weightAvg", "Ø Gewicht", "weight", "num1", "kg", "down"),
          avg("bodyFatAvg", "Ø Körperfett", "bodyFat", "num1", "%", "down", "Körperfett laut Waage bzw. Health"),
          { key: "weighDays", label: "Tage gewogen", format: "pct", better: "up", delta: "abs", zero: true, needs: "weight", value: share("weight"), samples: weekShares("weight") },
        ],
      },
      {
        key: "food",
        title: "Ernährung",
        figures: [
          avg("kcalAvg", "Ø Kalorien je Tag", "kcal", "num0", "kcal", "none", "gegessen laut Ernährungstagebuch, Mittel der erfassten Tage"),
          avg("proteinAvg", "Ø Protein je Tag", "protein", "num0", "g", "none"),
          avg("carbsAvg", "Ø Kohlenhydrate je Tag", "carbs", "num0", "g", "none"),
          avg("fatAvg", "Ø Fett je Tag", "fat", "num0", "g", "none"),
          { key: "logDays", label: "Tage erfasst", format: "pct", better: "up", delta: "abs", zero: true, needs: "kcal", value: share("kcal"), samples: weekShares("kcal") },
        ],
      },
    ];
  }

  // needs: the field a Garmin figure depends on; without any value the figure is left out.

  // Which period to compare the window [t0, t1) with. Rules, by window length:
  //  - up to 8 weeks: a base of three times the window right before it (short windows hold few
  //    activities; one outlier would otherwise decide);
  //  - up to 6 months: the equally long period before; for bike and swim the same period a year
  //    earlier first (season);
  //  - longer: the same period a year earlier; over a year (it would overlap the window itself)
  //    only the period before.
  // A candidate needs MIN_COUNT activities and must lie at least half within the recorded
  // history; otherwise the next one is tried. null if none qualifies.
  function evaluate(runs, c, first) {
    const [a, b] = c.range;
    const count = runs.filter((r) => r.t >= a && r.t < b).length;
    const coverage = b > a ? Math.max(0, b - Math.max(a, first)) / (b - a) : 0;
    return { count, ok: count >= MIN_COUNT && coverage >= MIN_COVERAGE };
  }

  // choice: {mode: "auto" (default) | "base" | "prev" | "yoy" | "qoq" | "mom" | "wow" | "custom",
  // range: [a, b] for custom}. Presets follow the window; a custom period keeps its dates. A chosen
  // period is used even with little data (thin: true), only "auto" falls back to the next candidate.
  // A chosen Vorquartal/-monat/-woche that would overlap the (longer) window falls back to Auto.
  // block: the window as set, before clipping to data and today; a calendar block there makes
  // Auto start with the matching "earlier" preset.
  // units: the time units switched on in the settings ({week, month, quarter, year}); the
  // comparisons of a switched-off unit are neither chosen by Auto nor kept as a manual choice.
  function chooseComparison(runs, t0, t1, sport, choice, block, units) {
    const on = (kind) => !units || units[KIND_UNIT[kind]] !== false;
    let mode = choice && choice.mode ? choice.mode : "auto";
    if (mode === "off") return null; // comparison switched off (header toggle)
    if (EARLIER[mode] && !on(mode)) mode = "auto";
    const span = t1 - t0;
    const first = runs.reduce((m, r) => Math.min(m, r.t), Infinity);
    const baseWeeks = Math.round((BASE_FACTOR * span) / WEEK);
    const C = {
      base: { kind: "base", range: [t0 - BASE_FACTOR * span, t0], short: "Basis", label: `${baseWeeks} Wochen davor`, why: "kurzes Fenster: dreifach lange Basis" },
      prev: { kind: "prev", range: [t0 - span, t0], short: "davor", label: "gleich langer Zeitraum davor", why: "direkt vorher, gleich lang" },
    };
    for (const [kind, e] of Object.entries(EARLIER)) {
      C[kind] = { kind, range: [e.shift(t0), e.shift(t1)], short: e.short, label: e.label, why: e.label };
    }
    C.yoy.why = span > MEDIUM_SPAN ? "langes Fenster: gleiche Jahreszeit" : "Saisonsport: gleiche Jahreszeit";
    let cal = block ? calendarBlock(block[0], block[1]) : null;
    if (cal && !on(cal)) cal = null;
    if (mode === "custom" && choice.range && choice.range[1] > choice.range[0]) {
      const c = { kind: "custom", range: choice.range.slice(), short: "Custom", label: "eigener Zeitraum", why: "von dir gesetzt" };
      const e = evaluate(runs, c, first);
      return Object.assign(c, { mode, count: e.count, thin: !e.ok, reason: c.why, fallback: false });
    }
    let unavailable = null;
    if (C[mode] && EARLIER[mode] && !earlierAvailable(mode, t0, t1)) unavailable = C[mode];
    else if (C[mode]) {
      const c = C[mode];
      const e = evaluate(runs, c, first);
      return Object.assign({}, c, { mode, count: e.count, thin: !e.ok, reason: "von dir gewählt", fallback: false });
    }
    let order;
    if (span <= SHORT_SPAN) order = ["base", "prev", "yoy"];
    else if (span <= MEDIUM_SPAN) order = SEASONAL.has(sport) ? ["yoy", "prev", "base"] : ["prev", "yoy", "base"];
    else if (span <= YEAR) order = ["yoy", "prev"];
    else order = ["prev"];
    order = order.filter((k) => !EARLIER[k] || on(k));
    // A whole calendar week/month/quarter/year: first the same block before it.
    if (cal && earlierAvailable(cal, t0, t1)) {
      order = [cal, ...order.filter((k) => k !== cal)];
      C[cal].why = `Kalender-${EARLIER[cal].unit}: ${C[cal].short}`;
    }
    for (let i = 0; i < order.length; i++) {
      const c = C[order[i]];
      const e = evaluate(runs, c, first);
      if (e.ok) {
        const reason = unavailable && i === 0 ? `${unavailable.short}: Fenster länger als ${EARLIER[unavailable.kind].one}`
          : i === 0 ? c.why : `${C[order[0]].short}: zu wenig Daten`;
        return Object.assign({}, c, { mode: "auto", count: e.count, thin: false, reason, fallback: i > 0 });
      }
    }
    return null;
  }

  // Cuts a comparison period into window-long pieces for figures that grow with the length
  // (longest unit, streak, break). approx: the pieces are clearly shorter or longer than the window.
  function pieces(range, span) {
    const len = range[1] - range[0];
    const k = Math.max(1, Math.round(len / span));
    const w = len / k;
    return {
      list: Array.from({ length: k }, (_, i) => [range[0] + i * w, range[0] + (i + 1) * w]),
      approx: Math.abs(w - span) / span > 0.15,
    };
  }

  // Is value vs. prev more than the normal scatter? Mean-type figures: Welch's standard error of
  // the two means (per activity or per week) and |diff| / SE >= Z. Figures without a scatter
  // (maximum, streak, latest value) need a minimum change instead.
  function significant(f, value, prev, sa, sb) {
    const diff = value - prev;
    if (diff === 0) return false;
    if (sa && sb && sa.length >= 2 && sb.length >= 2) {
      const se = Math.sqrt(variance(sa) / sa.length + variance(sb) / sb.length);
      return se > 0 ? Math.abs(diff) / se >= Z : true;
    }
    const min = f.minChange || { rel: 0.03 };
    if (min.abs != null) return Math.abs(diff) >= min.abs;
    return prev !== 0 ? Math.abs(diff / prev) >= min.rel : true;
  }

  // runs: the sport's activities {t, hr, pace, distance, duration, vo2max?, teAerobic?, load?, elevation?,
  // calories?, maxHr?, cadence?, stride?, power?, swolf?}.
  // now: the current time; a window reaching into the future only counts up to now (per-week
  // figures would otherwise be diluted by days that haven't happened).
  // garminZones: false when the user set own zones - Garmin's zone times would contradict them,
  // so there is no intensity then (intensity.hidden says why).
  // Triathlon (sport "tri"): runs of all three sports, laneZones {sport: zones} for the per-sport
  // efficiency bands; the result has a `mix` card (time share per sport) next to intensity.
  // The window as it counts: from the first activity on, up to now.
  function effectiveWindow(runs, window, now) {
    // Weeks before the first recorded activity are no training gap: periods start there at the earliest.
    const firstT = runs.reduce((m, r) => Math.min(m, r.t), Infinity);
    const dataStart = Number.isFinite(firstT) ? new Date(firstT).setHours(0, 0, 0, 0) : -Infinity;
    const clip = ([a, b]) => [a < dataStart && dataStart < b ? dataStart : a, b];
    const [t0, tw] = clip(window);
    const t1 = Math.max(t0 + DAY, Math.min(tw, now == null ? Date.now() : now));
    return { t0, t1, clip };
  }

  // The sparkline points' periods [a, b) over the window [t0, t1): calendar weeks (Monday to
  // Sunday) from the week of t0 to the week of t1; long windows bundle k whole weeks per point,
  // so there are at most MAX_BINS. The first and last week may reach outside the window.
  function binsOf(t0, t1) {
    const starts = [];
    for (let w = weekStart(t0); w < t1; w = nextWeek(w)) starts.push(w);
    if (!starts.length) starts.push(weekStart(t0));
    const k = Math.ceil(starts.length / MAX_BINS);
    const bins = [];
    for (let i = 0; i < starts.length; i += k) {
      let b = starts[i];
      for (let j = 0; j < k; j++) b = nextWeek(b);
      bins.push([starts[i], b]);
    }
    return bins;
  }
  const weeksPerBin = (bins) => Math.max(1, Math.round((bins[0][1] - bins[0][0]) / WEEK));

  // The bins of compute() for a window (main chart hover, without all the figures).
  function binsFor({ runs, window, now }) {
    const { t0, t1 } = effectiveWindow(runs, window, now);
    return binsOf(t0, t1);
  }

  // Only the comparison of compute() (for the main chart, without all the figures).
  function comparisonFor({ runs, window, sport, now, compare, units = null }) {
    const { t0, t1 } = effectiveWindow(runs, window, now);
    return chooseComparison(runs, t0, t1, sport, compare, window, units);
  }

  function compute({ runs, window, zones, sport, inverse, now, compare, garminZones = true, units = null, laneZones = null }) {
    const { t0, t1, clip } = effectiveWindow(runs, window, now);
    const span = t1 - t0;
    const inside = (a, b) => runs.filter((r) => r.t >= a && r.t < b);
    const cur = inside(t0, t1);
    const cmp = chooseComparison(runs, t0, t1, sport, compare, window, units);
    const [p0, p1] = cmp ? clip(cmp.range) : [t0 - span, t0];
    if (cmp) cmp.clipped = p0 > cmp.range[0];
    const prev = cmp ? inside(p0, p1) : [];
    // A comparison of another length, cut into window-long pieces (for figures that grow with the length).
    const cut = cmp ? pieces([p0, p1], span) : { list: [], approx: false };
    const chunks = cut.list;
    const band = sport === "tri" ? null : efficiencyBand(zones, runs);
    let tri = null;
    if (sport === "tri") {
      const sports = MIX.filter((k) => runs.some((r) => r.sport === k));
      const bands = {};
      for (const k of sports) bands[k] = efficiencyBand(laneZones && laneZones[k], runs.filter((r) => r.sport === k));
      tri = { sports, bands };
    }
    const bins = binsOf(t0, t1);
    const binW = weeksPerBin(bins) * WEEK;
    // Whole calendar weeks: a week the window cuts counts with all its days (up to now).
    const nowT = now == null ? Date.now() : now;
    const binRuns = bins.map(([a, b]) => runs.filter((r) => r.t >= a && r.t < Math.min(b, nowT)));

    const zoneData = runs.some((r) => r.zoneS);
    const withIntensity = garminZones && zoneData;
    const groups = definitions(sport, inverse, band, withIntensity, tri).map((g) => {
      const figures = [];
      for (const f of g.figures) {
        // Garmin sums would read 0 without any Garmin value: skip the figure instead.
        if (f.needs && !runs.some((r) => has(r[f.needs]))) continue;
        const value = cur.length ? f.value(cur, t0, t1) : null;
        let before = null;
        if (prev.length) {
          before = f.perSpan && chunks.length > 1
            ? mean(chunks.map(([a, b]) => { const rs = inside(a, b); return rs.length ? f.value(rs, a, b) : null; }).filter(has))
            : f.value(prev, p0, p1);
        }
        if (!has(value) && !has(before)) continue;
        let spark = null;
        let sparkRef = null;
        if (f.spark !== false) {
          // Empty bin: 0 for sums and rates, a gap for averages. Sums are per week (a bin is
          // about a week, longer windows bundle several), so every point reads the same.
          const zero = f.zero != null ? f.zero : ["km", "hours", "num1", "int"].includes(f.format);
          const scale = f.sum ? WEEK / binW : 1;
          spark = bins.map(([a, b], i) => {
            const rs = binRuns[i];
            if (!rs.length) return zero ? 0 : null;
            const v = f.value(rs, a, b);
            return has(v) ? v * scale : null;
          });
          if (spark.filter(has).length < 2) spark = null;
          // What a point compares with (dashed line, hover): the comparison's normal level. Sums:
          // its weekly average; per-period figures (longest): their mean over its weeks; else
          // the comparison's value.
          if (spark && prev.length && has(before)) {
            if (f.sum) sparkRef = (f.value(prev, p0, p1) * WEEK) / (p1 - p0);
            else if (f.perSpan) {
              const vals = [];
              for (let w = p0; w + WEEK / 2 <= p1; w += WEEK) {
                const rs = prev.filter((r) => r.t >= w && r.t < Math.min(p1, w + WEEK));
                if (rs.length) vals.push(f.value(rs, w, Math.min(p1, w + WEEK)));
              }
              sparkRef = mean(vals.filter(has));
            } else sparkRef = before;
          }
        }
        // Length-dependent figures against a period of another length are only approximate.
        const approx = Boolean(f.perSpan && cut.approx && has(before));
        let level = null;
        if (has(value) && has(before)) {
          const sa = f.samples ? f.samples(cur, t0, t1) : null;
          const sb = f.samples ? f.samples(prev, p0, p1) : null;
          level = !significant(f, value, before, sa, sb);
        }
        figures.push({
          key: f.key,
          sport: f.sport || null,
          label: f.label,
          hint: f.hint || null,
          format: f.format,
          unit: f.unit || null,
          sameAs: f.sameAs || null,
          sum: Boolean(f.sum), // grows with the period: a sparkline point compares with prev / bins
          better: f.better,
          delta: f.delta,
          value: has(value) ? value : null,
          prev: has(before) ? before : null,
          level,
          approx,
          spark,
          sparkRef: has(sparkRef) ? sparkRef : null,
          refWeekly: Boolean(f.sum || f.perSpan), // sparkRef is a weekly average
        });
      }
      return { key: g.key, title: g.title, figures };
    }).filter((g) => g.figures.length);
    const byKey = new Map(groups.flatMap((g) => g.figures.map((f) => [f.key, f])));
    for (const g of groups) {
      for (const f of g.figures) {
        const rate = f.sameAs && byKey.get(f.sameAs);
        if (rate && f.level != null && rate.level != null) f.level = rate.level;
        delete f.sameAs;
      }
    }

    // The card: split per bin (same bins as the sparklines), window, comparison, and how many
    // activities in the window have zone times (older devices or swims may lack them).
    let intensityCard = sport === "body" ? null : { hidden: !garminZones ? "own-zones" : "no-data" };
    if (withIntensity) {
      intensityCard = {
        hidden: null,
        bins: binRuns.map((rs) => intensity(rs)),
        current: intensity(cur),
        previous: prev.length ? intensity(prev) : null,
        withZones: cur.filter((r) => r.zoneS).length,
      };
    }

    const mixCard = sport === "tri" ? {
      bins: binRuns.map((rs) => mix(rs)),
      current: mix(cur),
      previous: prev.length ? mix(prev) : null,
    } : null;

    return {
      current: [t0, t1],
      comparison: cmp,
      intensity: intensityCard,
      mix: mixCard,
      previous: cmp ? cmp.range : null,
      weeks: span / WEEK,
      bins, // [a, b) of each sparkline point (and intensity column)
      count: cur.length,
      prevCount: prev.length,
      band,
      groups,
    };
  }

  // Change of a figure: {diff, rel, level, good: true|false|null}. level: within the normal
  // scatter (from compute); figures built elsewhere fall back to "below 1 %".
  function change(figure) {
    const { value, prev } = figure;
    if (!has(value) || !has(prev)) return null;
    const diff = value - prev;
    const rel = prev !== 0 ? diff / Math.abs(prev) : null;
    const level = typeof figure.level === "boolean" ? figure.level : rel != null ? Math.abs(rel) < 0.01 : diff === 0;
    let good = null;
    if (!level && figure.better === "up") good = diff > 0;
    if (!level && figure.better === "down") good = diff < 0;
    return { diff, rel, level, good };
  }

  // Hovered line in the main chart: what its activities look like now and what changed along it.
  // The first third of the activities against the last third (at least MIN_COUNT each; fewer: only
  // the values, no change), with the figures, weighting and "more than the usual scatter" rule of
  // "Entwicklung". Figures without data are left out.
  const LINE_FIGURES = {
    run: ["paceAvg", "kmAvg", "cadence", "stride", "gct"],
    bike: ["paceAvg", "kmAvg", "cadence", "power"],
    swim: ["paceAvg", "kmAvg", "swolf"],
    body: ["weightAvg", "bodyFatAvg", "kcalAvg", "proteinAvg"],
  };
  // The figure of a metric of the left bar, so the plotted one is always listed.
  const METRIC_FIGURE = { hr: "hrAvg", power: "power", pc: "pc", temp: "temp", duration: "durationAvg", elevation: "climbPerKm", carbs: "carbsAvg", fat: "fatAvg" };

  function lineFigures({ runs, sport, inverse, metric }) {
    const rs = runs.slice().sort((a, b) => a.t - b.t);
    const n = Math.floor(rs.length / 3);
    const part = n >= MIN_COUNT ? n : 0;
    const first = part ? rs.slice(0, part) : [];
    const last = part ? rs.slice(-part) : rs;
    const all = definitions(sport, inverse, null, false, null).flatMap((g) => g.figures);
    const extra = METRIC_FIGURE[metric];
    const keys = LINE_FIGURES[sport].concat(extra && !LINE_FIGURES[sport].includes(extra) ? [extra] : []);
    const figures = keys.map((key) => all.find((f) => f.key === key)).filter(Boolean).flatMap((f) => {
      const value = last.length ? f.value(last) : null;
      if (!has(value)) return [];
      const prev = first.length ? f.value(first) : null;
      // Both sides need enough activities that have this value (e.g. cadence is often missing).
      const [sa, sb] = [f.samples(last), f.samples(first)];
      const enough = has(prev) && sa.length >= MIN_COUNT && sb.length >= MIN_COUNT;
      return [Object.assign({}, f, { value, prev: enough ? prev : null, level: enough ? !significant(f, value, prev, sa, sb) : null })];
    });
    return { count: rs.length, part, figures };
  }

  const api = { lineFigures, compute, comparisonFor, binsFor, change, chooseComparison, earlierAvailable, calendarBlock, EARLIER, KIND_UNIT, shiftMonths, shiftDays, pieces, significant, efficiencyBand, streak, longestBreak, weekStart, intensity, LEVELS, mix, MIX };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.Trends = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
