// Body weight against running: the smoothed weight curve for the run plot, pace at the same heart
// rate per week, and how much of a pace change the weight alone explains.
// No DOM here, so the Node tests can check it. Used by app.js and weight-view.js.
(function (root) {
  "use strict";

  const Trends = typeof module === "object" && module.exports ? require("./trends.js") : root.Trends;

  const DAY = 24 * 60 * 60 * 1000;
  const WEEK = 7 * DAY;
  const SMOOTH = 3.5 * DAY; // mean of the readings up to 3 days before and after: water swings go
  const MAX_GAP = 21 * DAY; // between two readings further apart the weight of a run is unknown
  const EDGE = 7 * DAY; // before the first and after the last reading
  const MIN_PART = 3; // runs per side of the before/after comparison
  const Z = 1.65; // as in trends.js: a change counts from here on (change / standard error)
  // How much slower 1 % more weight makes a runner at the same heart rate, in percent.
  // Low: 12 minute runs with added weight (Cureton et al. 1978: 89 m less per 5 %, about 0.6 % per
  // 1 %). High: the oxygen cost of running grows in proportion to the weight carried (1 : 1).
  const EFFECT = [0.6, 1];

  const has = (v) => typeof v === "number" && Number.isFinite(v);
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

  // Body rows -> [[t, kg]], oldest first: one point per day with a reading.
  function trend(rows) {
    const days = (rows || []).filter((r) => has(r.weight)).map((r) => [r.t, r.weight]).sort((a, b) => a[0] - b[0]);
    let lo = 0;
    let hi = 0;
    let sum = 0;
    return days.map(([t]) => {
      while (hi < days.length && days[hi][0] <= t + SMOOTH) sum += days[hi++][1];
      while (days[lo][0] < t - SMOOTH) sum -= days[lo++][1];
      return [t, sum / (hi - lo)];
    });
  }

  // Weight at a time, between the readings around it; null where none is near enough.
  function at(points, t) {
    const n = points.length;
    if (!n) return null;
    if (t <= points[0][0]) return points[0][0] - t <= EDGE ? points[0][1] : null;
    if (t >= points[n - 1][0]) return t - points[n - 1][0] <= EDGE ? points[n - 1][1] : null;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (points[mid][0] <= t) lo = mid; else hi = mid;
    }
    const [a, b] = [points[lo], points[hi]];
    if (b[0] - a[0] > MAX_GAP) return null;
    return a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0]);
  }

  // y range [lo, hi] for the curve in the visible part, at least minSpan kg high.
  function range(points, [a, b], minSpan = 4) {
    const seen = points.filter((p) => p[0] >= a && p[0] <= b);
    const vals = (seen.length ? seen : points).map((p) => p[1]);
    if (!vals.length) return null;
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const span = Math.max(minSpan, (hi - lo) * 1.2);
    const mid = (lo + hi) / 2;
    return [mid - span / 2, mid + span / 2];
  }

  // Runs in the HR band and the window that have a weight, oldest first.
  function pairs(runs, points, band, [a, b]) {
    if (!band) return [];
    return runs
      .filter((r) => r.t >= a && r.t <= b && r.hr >= band.lo && r.hr < band.hi && r.pace > 0)
      .map((r) => ({ t: r.t, pace: r.pace, kg: at(points, r.t) }))
      .filter((r) => r.kg != null)
      .sort((x, y) => x.t - y.t);
  }

  // One point per calendar week with runs: {t (Monday), pace, kg, n, smooth}; smooth: mean pace of
  // the runs within three weeks before and after, the line through the scatter.
  function weeks(list) {
    const by = new Map();
    for (const r of list) {
      const w = Trends.weekStart(r.t);
      if (!by.has(w)) by.set(w, []);
      by.get(w).push(r);
    }
    return [...by].map(([t, rs]) => ({ t, n: rs.length, pace: mean(rs.map((r) => r.pace)), kg: mean(rs.map((r) => r.kg)) }))
      .map((w) => Object.assign(w, { smooth: mean(list.filter((r) => Math.abs(r.t - w.t - WEEK / 2) <= 3 * WEEK).map((r) => r.pace)) }));
  }

  // Pace (min/km) at another weight, the rest unchanged: [small effect, large effect].
  function paceAt(pace, from, to) {
    return EFFECT.map((k) => pace * (to / from) ** k);
  }

  // First third of the runs against the last third (as for the lines in the plot):
  // total = weight + rest, in min/km, negative = faster. weight and rest are ranges [small, large
  // effect]. sure: the total change is larger than the usual scatter. null: too few runs.
  function split(list) {
    const n = Math.floor(list.length / 3);
    if (n < MIN_PART) return null;
    const side = (rs) => {
      const ps = rs.map((r) => r.pace);
      const m = mean(ps);
      return { pace: m, kg: mean(rs.map((r) => r.kg)), se2: ps.reduce((s, p) => s + (p - m) ** 2, 0) / (n - 1) / n };
    };
    const first = side(list.slice(0, n));
    const last = side(list.slice(-n));
    const total = last.pace - first.pace;
    const weight = paceAt(first.pace, first.kg, last.kg).map((p) => p - first.pace);
    return {
      n, first, last, total, weight,
      rest: weight.map((w) => total - w),
      sure: Math.abs(total) > Z * Math.sqrt(first.se2 + last.se2),
    };
  }

  // Pace if only the weight had changed since the first third (middle of the EFFECT range).
  function weightOnly(s, kg) {
    return mean(paceAt(s.first.pace, s.first.kg, kg));
  }

  // The result in words: [headline, explanation]. Amounts without a sign, the words say the direction.
  function summary(s) {
    const n1 = (v) => v.toFixed(1).replace(".", ",");
    const sec = (v) => Math.round(Math.abs(v) * 60);
    const [a, b] = s.weight.map(sec).sort((x, y) => x - y);
    const amount = a === b ? `${a}` : `${a} bis ${b}`;
    const kg = s.last.kg - s.first.kg;
    const less = kg < 0;
    const steady = Math.abs(kg) < 0.5 || b === 0;
    const kilos = `${n1(Math.abs(kg))}\u00a0kg ${less ? "weniger" : "mehr"} Gewicht`;
    if (!s.sure || !sec(s.total)) {
      return ["Keine klare Veränderung bei gleichem Puls.", steady ? "Auch dein Gewicht blieb fast gleich."
        : `${kilos} hätten dich rechnerisch ${amount} s/km ${less ? "schneller" : "langsamer"} gemacht.`];
    }
    const faster = s.total < 0;
    const head = `${sec(s.total)} s/km ${faster ? "schneller" : "langsamer"} bei gleichem Puls.`;
    if (steady) return [head, "Dein Gewicht blieb fast gleich und erklärt davon nichts."];
    if (faster !== less) return [head, `Und das, obwohl ${kilos} dich rechnerisch ${amount} s/km ${less ? "schneller" : "langsamer"} gemacht hätten.`];
    if (a >= sec(s.total)) return [head, `Das passt zu ${kilos}: Rechnerisch macht das allein ${amount} s/km aus.`];
    if (b >= sec(s.total)) return [head, `${kilos} machen rechnerisch ${amount} s/km aus und können das ganz erklären.`];
    const only = b / sec(s.total) <= 0.5 ? "nur " : "";
    return [head, `Davon kommen rechnerisch ${only}${amount} s von ${kilos}. Der Rest kommt von Training und anderem.`];
  }

  const api = { trend, at, range, pairs, weeks, paceAt, split, weightOnly, summary, EFFECT, MIN_PART };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.Weight = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
