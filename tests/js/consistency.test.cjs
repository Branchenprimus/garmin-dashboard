// Cross-checks over a realistic, seeded history: every number the app shows for a period must
// equal a plain recount of the activities in it, and the modules must agree with each other
// (strip blocks = panel totals, weeks = months = quarters = years = all). Catches drift that
// the hand-made examples of the other tests would not.
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../../app/static/calc.js");
const T = require("../../app/static/trends.js");
const R = require("../../app/static/cluster.js");

const DAY = 864e5;
const WEEK = 7 * DAY;
const close = (a, b, what, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${what}: ${a} != ${b}`);

// Deterministic pseudo random numbers (LCG), so a failure is reproducible.
function rng(seed) {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

function history(sport, seed) {
  const rnd = rng(seed);
  const runs = [];
  const start = new Date(2024, 5, 3).getTime();
  const end = new Date(2026, 10, 29).getTime();
  let id = 0;
  for (let t = start; t < end; t += DAY) {
    if (rnd() > 0.55) continue; // rest day
    const day = new Date(t);
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 6 + Math.floor(rnd() * 14), Math.floor(rnd() * 60)).getTime();
    const distance = sport === "swim" ? 1 + rnd() * 3 : sport === "bike" ? 20 + rnd() * 80 : 3 + rnd() * 22;
    const pace = sport === "swim" ? 1.8 + rnd() : sport === "bike" ? 22 + rnd() * 12 : 4.5 + rnd() * 2.5;
    const duration = sport === "bike" ? (distance / pace) * 60 : sport === "swim" ? pace * distance * 10 : distance * pace;
    runs.push({
      id: String(++id), t: at, sport, pace, distance, duration,
      hr: 120 + rnd() * 55,
      elevation: rnd() < 0.1 ? null : Math.round(rnd() * distance * 12),
      calories: Math.round(duration * 11),
      maxHr: 160 + rnd() * 30,
      cadence: rnd() < 0.2 ? null : 160 + rnd() * 20,
    });
  }
  return runs;
}

// Independent recount of the Basisdaten for [a, b).
function recount(runs, a, b, inverse) {
  const rs = runs.filter((r) => r.t >= a && r.t < b);
  const s = (f) => rs.reduce((x, r) => x + (f(r) || 0), 0);
  const km = s((r) => r.distance);
  const min = s((r) => r.duration);
  const withElev = rs.filter((r) => r.elevation != null && r.distance > 0);
  const weeks = (b - a) / WEEK;
  const cad = rs.filter((r) => r.cadence != null);
  return {
    count: rs.length,
    kmTotal: km,
    hoursTotal: min / 60,
    elevationTotal: s((r) => r.elevation),
    calories: s((r) => r.calories),
    longest: Math.max(...rs.map((r) => r.distance)),
    kmAvg: km / rs.length,
    durationAvg: min / rs.length,
    // Pace: total time over total distance (by distance); speed: by time.
    paceAvg: inverse ? s((r) => r.pace * r.distance) / km : s((r) => r.pace * r.duration) / min,
    hrAvg: s((r) => r.hr * r.duration) / min,
    climbPerKm: !withElev.length ? null : withElev.reduce((x, r) => x + r.elevation, 0) / withElev.reduce((x, r) => x + r.distance, 0),
    kmWeek: km / weeks,
    sessionsWeek: rs.length / weeks,
    hoursWeek: min / 60 / weeks,
    elevation: s((r) => r.elevation) / weeks,
    maxHrAvg: rs.reduce((x, r) => x + r.maxHr, 0) / rs.length,
    cadence: cad.length ? cad.reduce((x, r) => x + r.cadence, 0) / cad.length : null,
  };
}

const NOW = new Date(2026, 11, 3, 12).getTime();
const END = C.presetEnd(NOW, new Date(2026, 11, 6).getTime()); // 04.12.2026 00:00
const fig = (res, k) => res.groups.flatMap((g) => g.figures).find((f) => f.key === k);

for (const [sport, inverse, seed] of [["run", true, 7], ["bike", false, 11], ["swim", true, 13]]) {
  const runs = history(sport, seed);

  test(`${sport}: strip blocks of every unit add up to the same total`, () => {
    const total = runs.reduce((x, r) => x + r.distance, 0);
    const count = runs.length;
    for (const [name, vol] of [["weeks", R.weeklyVolume], ["months", R.monthlyVolume], ["quarters", R.quarterlyVolume], ["years", R.yearlyVolume]]) {
      const blocks = vol(runs);
      close(blocks.reduce((x, b) => x + b.km, 0), total, `${name} km`);
      assert.equal(blocks.reduce((x, b) => x + b.runs, 0), count, `${name} count`);
      // Gapless and in order: each block starts where the previous one ended.
      for (let i = 1; i < blocks.length; i++) assert.equal(blocks[i].start, blocks[i - 1].end, `${name} gap at ${i}`);
      // Each block's km is a recount of its activities.
      for (const b of blocks) close(b.km, runs.filter((r) => r.t >= b.start && r.t < b.end).reduce((x, r) => x + r.distance, 0), `${name} block`);
    }
  });

  // Every preset the header offers: rolling (up to today) and calendar blocks, stepped back.
  const presets = [];
  for (const unit of ["week", "month", "quarter", "year"]) {
    for (const n of [0, -1, -5]) presets.push({ unit, anchor: [C.shiftUnit(END, unit, -1), END], n, calendar: false });
  }
  for (const [unit, vol] of [["week", R.weeklyVolume], ["month", R.monthlyVolume], ["quarter", R.quarterlyVolume], ["year", R.yearlyVolume]]) {
    const blocks = vol(runs);
    for (const k of [blocks.length - 2, Math.floor(blocks.length / 2)]) {
      presets.push({ unit, anchor: [blocks[k].start, blocks[k].end], n: 0, calendar: true, block: blocks[k] });
    }
  }

  test(`${sport}: Basisdaten of every preset equal a recount, comparison included`, () => {
    for (const p of presets) {
      let [a, b] = C.blockRange(p);
      const what = `${sport} ${C.blockLabel(p)}`;
      const res = T.compute({ runs, window: [a, b], zones: null, sport, inverse, now: NOW, block: p.calendar ? p.unit : null });
      // A window reaching past now counts only up to now (per-week rates included).
      assert.deepEqual(res.current, [a, Math.min(b, NOW)], `${what} window`);
      b = Math.min(b, NOW);
      const want = recount(runs, a, b, inverse);
      assert.equal(res.count, want.count, `${what} count`);
      if (!want.count) {
        // Nothing in the window: no values (tiles show the comparison only).
        for (const f of res.groups.flatMap((g) => g.figures)) if (f.key !== "break" && f.key !== "activeWeeks" && f.key !== "streak") assert.equal(f.value, null, `${what} empty ${f.key}`);
        continue;
      }
      for (const k of Object.keys(want)) {
        const f = fig(res, k);
        if (sport === "swim" && ["elevationTotal", "elevation", "climbPerKm"].includes(k)) { assert.equal(f, undefined, `${what} ${k}`); continue; }
        if (k === "cadence" && sport === "swim") { assert.equal(f, undefined); continue; }
        assert.ok(f, `${what}: ${k} missing`);
        if (want[k] == null) assert.equal(f.value, null, `${what} ${k}`);
        else close(f.value, want[k], `${what} ${k}`);
      }
      // A calendar block in the panel shows what its strip block says.
      if (p.block) {
        close(fig(res, "kmTotal").value, p.block.km, `${what} strip km`);
        assert.equal(fig(res, "count").value, p.block.runs, `${what} strip count`);
      }
      // Totals and their weekly rates describe the same: rate * weeks = total, same verdict.
      const weeks = (b - a) / WEEK;
      close(fig(res, "kmWeek").value * weeks, fig(res, "kmTotal").value, `${what} km rate`);
      close(fig(res, "hoursWeek").value * weeks, fig(res, "hoursTotal").value, `${what} hours rate`);
      close(fig(res, "sessionsWeek").value * weeks, fig(res, "count").value, `${what} count rate`);
      for (const [tot, rate] of [["kmTotal", "kmWeek"], ["hoursTotal", "hoursWeek"], ["count", "sessionsWeek"]]) {
        assert.equal(fig(res, tot).level, fig(res, rate).level, `${what} ${tot} verdict`);
      }
      // Sparkline bins are whole calendar weeks (Monday 00:00) covering the window; sum
      // sparklines are per week and add up to a recount over those weeks (up to now).
      const bins = res.bins;
      assert.equal(bins[0][0], T.weekStart(a), `${what} bins start`);
      assert.ok(bins[bins.length - 1][1] >= b && bins[bins.length - 1][0] < b, `${what} bins end`);
      for (const [x, y] of bins) {
        assert.equal(new Date(x).getDay(), 1, `${what} bin on a Monday`);
        assert.equal(new Date(x).getHours(), 0);
        assert.equal(bins[0][1] - bins[0][0] >= 6.9 * DAY, true);
        assert.ok(y > x);
      }
      for (let i = 1; i < bins.length; i++) assert.equal(bins[i][0], bins[i - 1][1], `${what} bins touch`);
      const k = Math.round((bins[0][1] - bins[0][0]) / WEEK);
      const weekly = recount(runs, bins[0][0], Math.min(bins[bins.length - 1][1], NOW), inverse);
      for (const [key, w] of [["kmTotal", "kmTotal"], ["count", "count"]]) {
        const f = fig(res, key);
        if (f.spark) close(f.spark.reduce((x, v) => x + v, 0) * k, weekly[w], `${what} ${key} spark`);
      }
      // The comparison: same recount over its range (one piece) and comparison bins tile it.
      if (res.comparison) {
        const [p0, p1] = res.previous;
        const prev = recount(runs, Math.max(p0, -Infinity), p1, inverse);
        const span = b - a;
        const onePiece = Math.abs(p1 - p0 - span) < DAY;
        for (const k of ["paceAvg", "hrAvg", "kmAvg", "durationAvg", "kmWeek", "hoursWeek"]) {
          const f = fig(res, k);
          if (f && f.prev != null && !res.comparison.clipped) close(f.prev, prev[k], `${what} prev ${k}`);
        }
        if (onePiece && !res.comparison.clipped) close(fig(res, "kmTotal").prev, prev.kmTotal, `${what} prev kmTotal`);
        // The dashed line: sums at the comparison's weekly average, rates and averages at its value.
        for (const k of ["kmTotal", "hoursTotal", "count", "kmWeek", "hoursWeek", "paceAvg", "hrAvg"]) {
          const f = fig(res, k);
          if (!f.spark || f.prev == null || res.comparison.clipped) continue;
          const want = { kmTotal: prev.kmWeek, hoursTotal: prev.hoursWeek, count: prev.sessionsWeek }[k] ?? prev[k];
          close(f.sparkRef, want, `${what} sparkRef ${k}`);
        }
      }
    }
  });
}

test("hover: every point compares with the comparison's normal level, texts agree with the values", () => {
  const runs = history("run", 7);
  const [a, b] = C.blockRange({ unit: "quarter", anchor: [C.shiftUnit(END, "quarter", -1), END], n: 0 });
  const res = T.compute({ runs, window: [a, b], zones: null, sport: "run", inverse: true, now: NOW });
  const info = { fmt: C.fmtPace, unit: "min/km", inverse: true };
  let checked = 0;
  for (const f of res.groups.flatMap((g) => g.figures)) {
    if (!f.spark) continue;
    res.bins.forEach((bin, i) => {
      const v = f.spark[i];
      const h = C.hoverText(f, v, f.sparkRef, info, "Basis", bin);
      if (v == null || f.sparkRef == null) { assert.equal(h.first, "kein Vergleich"); return; }
      checked++;
      const diff = v - f.sparkRef;
      if (h.first.endsWith("unverändert")) return;
      if (f.format === "metric") assert.match(h.first, diff < 0 ? /schneller$/ : /langsamer$/, `${f.key} ${i}`);
      else assert.ok(h.first.includes(diff > 0 ? "+" : "−"), `${f.key} ${i}: ${h.first}`);
    });
  }
  assert.ok(checked > 50);
});
