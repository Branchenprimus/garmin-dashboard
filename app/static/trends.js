// Training trends for the "Entwicklung" panel: key figures of the current time window compared
// with the equally long period right before it, plus a small weekly series per figure.
// Pure functions; exported for the Node tests.
(function (root) {
  "use strict";

  const DAY = 24 * 60 * 60 * 1000;
  const WEEK = 7 * DAY;
  const MAX_BINS = 26; // sparkline points; longer windows bundle several weeks per point

  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  const mean = (xs) => (xs.length ? sum(xs) / xs.length : null);
  const has = (v) => typeof v === "number" && Number.isFinite(v);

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
  function definitions(sport, inverse, band) {
    const weeks = (a, b) => (b - a) / WEEK;
    const efficiency = [];
    if (band) {
      efficiency.push({
        key: "zonePace",
        label: band.zone ? `bei ${band.zone} (${band.lo}–${band.hi - 1} bpm)` : `bei ${band.lo}–${band.hi - 1} bpm`,
        format: "metric",
        better: inverse ? "down" : "up",
        delta: "abs",
        value: (rs) => mean(rs.filter((r) => r.hr >= band.lo && r.hr < band.hi).map((r) => r.pace)),
      });
    }
    efficiency.push({
      key: "ef",
      label: "Meter je Herzschlag",
      hint: "Ø Geschwindigkeit geteilt durch Ø HF: steigt, wenn du bei gleichem Puls schneller wirst",
      format: "ef",
      better: "up",
      delta: "pct",
      value: (rs) => mean(rs.map((r) => {
        const v = metresPerMinute(r, sport);
        return v && r.hr > 0 ? v / r.hr : null;
      }).filter(has)),
    });
    const groups = [
      { key: "efficiency", title: "Effizienz", figures: efficiency },
      {
        key: "volume",
        title: "Volumen",
        figures: [
          { key: "kmWeek", label: "km je Woche", format: "km", better: "up", delta: "pct", value: (rs, a, b) => sum(rs.map((r) => r.distance || 0)) / weeks(a, b) },
          { key: "sessionsWeek", label: "Einheiten je Woche", format: "num1", better: "up", delta: "pct", value: (rs, a, b) => rs.length / weeks(a, b) },
          { key: "hoursWeek", label: "Stunden je Woche", format: "hours", better: "up", delta: "pct", value: (rs, a, b) => sum(rs.map((r) => r.duration || 0)) / 60 / weeks(a, b) },
          { key: "longest", label: "Längste Einheit", format: "km", better: "up", delta: "pct", spark: "max", value: (rs) => (rs.length ? Math.max(...rs.map((r) => r.distance || 0)) : null) },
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
          },
          { key: "streak", label: "Wochen in Folge", format: "weeks", better: "up", delta: "abs", spark: false, value: (rs, a, b) => streak(rs, a, b) },
          { key: "break", label: "Längste Pause", format: "days", better: "down", delta: "abs", spark: false, value: (rs, a, b) => longestBreak(rs, a, b) },
        ],
      },
      {
        key: "garmin",
        title: "Garmin",
        figures: [
          { key: "vo2max", label: "VO2max", format: "num0", better: "up", delta: "abs", spark: "last", value: (rs) => latest(rs, "vo2max") },
          { key: "te", label: "Ø Aerober Trainingseffekt", format: "num1", better: "none", delta: "abs", value: (rs) => mean(rs.map((r) => r.teAerobic).filter(has)) },
          { key: "load", label: "Trainingsbelastung je Woche", format: "int", better: "none", delta: "pct", needs: "load", value: (rs, a, b) => sum(rs.map((r) => r.load || 0)) / weeks(a, b) },
          ...(sport === "swim" ? [] : [
            { key: "elevation", label: "Höhenmeter je Woche", format: "int", better: "up", delta: "pct", needs: "elevation", value: (rs, a, b) => sum(rs.map((r) => r.elevation || 0)) / weeks(a, b) },
          ]),
        ],
      },
    ];
    return groups;
  }

  const NEEDS = { load: "load", elevation: "elevation" };

  // runs: the sport's activities {t, hr, pace, distance, duration, vo2max?, teAerobic?, load?, elevation?}.
  function compute({ runs, window, zones, sport, inverse }) {
    const [t0, t1] = window;
    const span = t1 - t0;
    const p0 = t0 - span;
    const inside = (a, b) => runs.filter((r) => r.t >= a && r.t < b);
    const cur = inside(t0, t1);
    const prev = inside(p0, t0);
    const band = efficiencyBand(zones, runs);
    const nb = Math.max(1, Math.min(MAX_BINS, Math.round(span / WEEK)));
    const binW = span / nb;
    const bins = Array.from({ length: nb }, (_, i) => [t0 + i * binW, t0 + (i + 1) * binW]);
    const binRuns = bins.map(([a, b]) => cur.filter((r) => r.t >= a && r.t < b));

    const groups = definitions(sport, inverse, band).map((g) => {
      const figures = [];
      for (const f of g.figures) {
        // Garmin sums would read 0 without any Garmin value: skip the figure instead.
        if (f.needs && !runs.some((r) => has(r[NEEDS[f.needs]]))) continue;
        const value = cur.length ? f.value(cur, t0, t1) : null;
        const before = prev.length ? f.value(prev, p0, t0) : null;
        if (!has(value) && !has(before)) continue;
        let spark = null;
        if (f.spark !== false) {
          spark = bins.map(([a, b], i) => {
            const rs = binRuns[i];
            if (!rs.length) return f.format === "km" || f.format === "hours" || f.format === "num1" || f.format === "int" ? 0 : null;
            const v = f.value(rs, a, b);
            return has(v) ? v : null;
          });
          if (spark.filter(has).length < 2) spark = null;
        }
        figures.push({
          key: f.key,
          label: f.label,
          hint: f.hint || null,
          format: f.format,
          better: f.better,
          delta: f.delta,
          value: has(value) ? value : null,
          prev: has(before) ? before : null,
          spark,
        });
      }
      return { key: g.key, title: g.title, figures };
    }).filter((g) => g.figures.length);

    return {
      current: [t0, t1],
      previous: [p0, t0],
      weeks: span / WEEK,
      count: cur.length,
      prevCount: prev.length,
      band,
      groups,
    };
  }

  // Change of a figure: {diff, rel, good: true|false|null}. Below 1 % relative change counts as level.
  function change(figure) {
    const { value, prev } = figure;
    if (!has(value) || !has(prev)) return null;
    const diff = value - prev;
    const rel = prev !== 0 ? diff / Math.abs(prev) : null;
    const level = rel != null ? Math.abs(rel) < 0.01 : diff === 0;
    let good = null;
    if (!level && figure.better === "up") good = diff > 0;
    if (!level && figure.better === "down") good = diff < 0;
    return { diff, rel, level, good };
  }

  const api = { compute, change, efficiencyBand, streak, longestBreak, weekStart };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.Trends = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
