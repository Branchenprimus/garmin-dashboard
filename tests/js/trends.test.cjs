const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../../app/static/trends.js");

const DAY = 864e5;
const MON = new Date(2026, 0, 5).getTime(); // a Monday, local time
const run = (day, extra = {}) => Object.assign({ t: MON + day * DAY + 8 * 36e5, hr: 140, pace: 6, distance: 10, duration: 60 }, extra);

const fig = (res, k) => res.groups.flatMap((g) => g.figures).find((f) => f.key === k);
const ZONES = { floors: [100, 130, 150, 160, 170] };

test("short window without enough history falls back to the period before", () => {
  const runs = [run(0, { pace: 6.1 }), run(2, { pace: 6 }), run(7, { pace: 5.9 }), run(14, { pace: 5 }), run(16, { pace: 5.1 }), run(21, { pace: 5 })];
  const res = T.compute({ runs, window: [MON + 14 * DAY, MON + 28 * DAY], zones: ZONES, sport: "run", inverse: true });
  // The 6-week base would lie mostly before the first activity.
  assert.equal(res.comparison.kind, "prev");
  assert.equal(res.comparison.fallback, true);
  assert.equal(res.count, 3);
  assert.equal(res.prevCount, 3);
  assert.equal(fig(res, "kmWeek").value, 15);
  assert.equal(T.change(fig(res, "kmWeek")).level, true); // same km
  assert.equal(T.change(fig(res, "zonePace")).good, true); // clearly faster at Z2
  assert.equal(fig(res, "activeWeeks").value, 100);
  assert.equal(res.groups.find((g) => g.key === "garmin"), undefined); // no Garmin values, no group
});

test("short window with history compares with a base three times as long", () => {
  const runs = [];
  for (let d = 0; d < 56; d += 2) runs.push(run(d));
  const res = T.compute({ runs, window: [MON + 42 * DAY, MON + 56 * DAY], zones: ZONES, sport: "run", inverse: true });
  assert.equal(res.comparison.kind, "base");
  assert.deepEqual(res.comparison.range, [MON, MON + 42 * DAY]);
  assert.equal(res.comparison.label, "6 Wochen davor");
  // Per-week figures stay comparable: 3.5 runs a week in both.
  assert.equal(fig(res, "sessionsWeek").value, fig(res, "sessionsWeek").prev);
  // Longest break: the base is compared window by window, not as one long period.
  assert.equal(fig(res, "break").prev, 2);
});

test("long windows and seasonal sports compare with the year before", () => {
  const runs = [];
  for (let d = 0; d < 800; d += 3) runs.push(run(d));
  const now = MON + 800 * DAY;
  const long = T.compute({ runs, window: [MON + 500 * DAY, MON + 800 * DAY], zones: null, sport: "run", inverse: true, now });
  assert.equal(long.comparison.kind, "yoy");
  // Over a year the year before would overlap the window itself: only the period before.
  const huge = T.compute({ runs, window: [MON + 300 * DAY, MON + 800 * DAY], zones: null, sport: "run", inverse: true, now });
  assert.equal(huge.comparison.kind, "prev");
  assert.equal(T.compute({ runs, window: [MON, MON + 800 * DAY], zones: null, sport: "run", inverse: true, now }).comparison, null);
  const t0 = MON + 600 * DAY;
  const bike = T.compute({ runs, window: [t0, t0 + 90 * DAY], zones: null, sport: "bike", inverse: false, now });
  assert.equal(bike.comparison.kind, "yoy");
  const d = new Date(t0);
  d.setFullYear(d.getFullYear() - 1);
  assert.equal(bike.comparison.range[0], d.getTime());
  const run3 = T.compute({ runs, window: [t0, t0 + 90 * DAY], zones: null, sport: "run", inverse: true, now });
  assert.equal(run3.comparison.kind, "prev");
});

test("no comparison without enough activities anywhere", () => {
  const res = T.compute({ runs: [run(0), run(20)], window: [MON + 14 * DAY, MON + 28 * DAY], zones: null, sport: "run", inverse: true });
  assert.equal(res.comparison, null);
  assert.equal(fig(res, "kmWeek").prev, null);
});

test("small changes within the normal scatter count as unchanged", () => {
  // Pace differs by 2 s/km, the runs scatter by 30 s/km: no real change.
  const noisy = [6, 5.5, 6.5, 6, 5.5, 6.5].map((p, i) => run(i * 2, { pace: p }))
    .concat([6.03, 5.53, 6.53, 6.03, 5.53, 6.53].map((p, i) => run(14 + i * 2, { pace: p })));
  const res = T.compute({ runs: noisy, window: [MON + 14 * DAY, MON + 28 * DAY], zones: ZONES, sport: "run", inverse: true });
  assert.equal(res.comparison.kind, "prev");
  assert.equal(T.change(fig(res, "zonePace")).level, true);
  assert.equal(T.change(fig(res, "zonePace")).good, null);
  assert.equal(T.significant({ minChange: { abs: 1 } }, 52, 51), true);
  assert.equal(T.significant({ minChange: { abs: 1 } }, 51.5, 51), false);
});

test("a window reaching into the future only counts up to now", () => {
  const runs = [run(0), run(2), run(4), run(7), run(9), run(11)];
  const res = T.compute({ runs, window: [MON + 7 * DAY, MON + 21 * DAY], zones: null, sport: "run", inverse: true, now: MON + 14 * DAY });
  assert.equal(res.current[1], MON + 14 * DAY);
  assert.equal(fig(res, "kmWeek").value, 30); // one week, not diluted over two
});

test("efficiency band falls back to HR quantiles without zones", () => {
  const runs = [120, 130, 140, 150, 160].map((hr, i) => run(i, { hr }));
  assert.deepEqual(T.efficiencyBand(null, runs), { lo: 130, hi: 141, zone: null });
  assert.deepEqual(T.efficiencyBand({ floors: [1, 2, 3, 4, 5] }, runs), { lo: 2, hi: 3, zone: "Z2" });
});

test("streak skips an empty last week, breaks count the open end", () => {
  const runs = [run(0), run(7), run(14)];
  assert.equal(T.streak(runs, MON, MON + 28 * DAY), 3); // empty last week (in progress) doesn't break it
  assert.equal(T.streak(runs, MON, MON + 35 * DAY), 0); // two empty weeks do
  assert.equal(T.streak(runs, MON, MON + 21 * DAY), 3);
  assert.equal(T.longestBreak(runs, MON, MON + 21 * DAY), 7);
});

test("bike: higher speed is better, Garmin figures only with values", () => {
  const runs = [run(0, { pace: 25, vo2max: 50, load: 80 }), run(2, { pace: 25 }), run(4, { pace: 26 }), run(8, { pace: 28, vo2max: 52, load: 90 })];
  const res = T.compute({ runs, window: [MON + 7 * DAY, MON + 14 * DAY], zones: null, sport: "bike", inverse: false });
  const figs = res.groups.flatMap((g) => g.figures);
  const vo2 = figs.find((f) => f.key === "vo2max");
  assert.deepEqual([vo2.value, vo2.prev], [52, 50]);
  assert.equal(T.change(vo2).good, true);
  assert.ok(figs.some((f) => f.key === "load"));
  assert.ok(!figs.some((f) => f.key === "elevation"));
});

test("a chosen preset is used even with little data, marked thin", () => {
  const runs = [];
  for (let d = 0; d < 56; d += 2) runs.push(run(d));
  const w = [MON + 42 * DAY, MON + 56 * DAY];
  const prev = T.compute({ runs, window: w, zones: null, sport: "run", inverse: true, compare: { mode: "prev" } });
  assert.equal(prev.comparison.kind, "prev");
  assert.equal(prev.comparison.reason, "von dir gewählt");
  assert.deepEqual(prev.comparison.range, [MON + 28 * DAY, MON + 42 * DAY]);
  const yoy = T.compute({ runs, window: w, zones: null, sport: "run", inverse: true, compare: { mode: "yoy" } });
  assert.equal(yoy.comparison.kind, "yoy");
  assert.equal(yoy.comparison.thin, true);
  assert.equal(yoy.comparison.count, 0);
});

test("a custom period keeps its dates and may have another length", () => {
  const runs = [];
  for (let d = 0; d < 70; d += 2) runs.push(run(d, { distance: d < 28 ? 8 : 12 }));
  const custom = { mode: "custom", range: [MON, MON + 28 * DAY] };
  const a = T.compute({ runs, window: [MON + 56 * DAY, MON + 70 * DAY], zones: null, sport: "run", inverse: true, compare: custom });
  const b = T.compute({ runs, window: [MON + 49 * DAY, MON + 63 * DAY], zones: null, sport: "run", inverse: true, compare: custom });
  assert.deepEqual(a.comparison.range, custom.range);
  assert.deepEqual(b.comparison.range, custom.range); // moving the window doesn't move it
  assert.equal(a.comparison.kind, "custom");
  // Per-week figures are comparable across lengths: 7 runs of 8 km in two weeks = 28 km/week.
  assert.equal(fig(a, "kmWeek").prev, 28);
  // 4 weeks against a 2-week window: two window-long pieces, exact, not approximate.
  assert.equal(fig(a, "longest").approx, false);
  const odd = T.compute({ runs, window: [MON + 56 * DAY, MON + 70 * DAY], zones: null, sport: "run", inverse: true, compare: { mode: "custom", range: [MON, MON + 35 * DAY] } });
  assert.equal(fig(odd, "longest").approx, true); // 5 weeks in 2 pieces of 2.5 weeks
});

test("pieces cut a period into window-long parts", () => {
  assert.equal(T.pieces([0, 3 * DAY * 14], 14 * DAY).list.length, 3);
  assert.equal(T.pieces([0, 3 * DAY], 14 * DAY).approx, true); // much shorter than the window
});

test("weeks before the first activity don't dilute per-week figures", () => {
  const runs = [];
  for (let d = 28; d < 70; d += 2) runs.push(run(d)); // first activity on day 28
  const res = T.compute({ runs, window: [MON + 56 * DAY, MON + 70 * DAY], zones: null, sport: "run", inverse: true, compare: { mode: "custom", range: [MON, MON + 42 * DAY] } });
  assert.equal(res.comparison.clipped, true);
  assert.equal(fig(res, "kmWeek").prev, fig(res, "kmWeek").value); // 35 km a week in both, not diluted
});

test("intensity: shares of Garmin's zone time in three levels, hidden with own zones", () => {
  const T = require("../../app/static/trends.js");
  assert.equal(T.intensity([{ zoneS: null }, {}]), null);
  const i = T.intensity([{ zoneS: [60, 540, 300, 60, 40] }, { zoneS: [0, 0, 0, 0, 0] }, { zoneS: null }]);
  assert.equal(Math.round(i.easy), 60);
  assert.equal(Math.round(i.mid), 30);
  assert.equal(Math.round(i.hard), 10);
  assert.equal(i.seconds, 1000);

  const DAY = 864e5;
  const now = Date.UTC(2026, 10, 30);
  const runs = [];
  for (let d = 0; d < 120; d += 2) {
    const easy = d < 60 ? 900 : 1500; // more easy time in the recent half
    runs.push({ t: now - (120 - d) * DAY, hr: 140, pace: 5.5, distance: 10, duration: 55, zoneS: [100, easy, 1500 - easy, 200, 0] });
  }
  const res = T.compute({ runs, window: [now - 56 * DAY, now], zones: null, sport: "run", inverse: true, now, compare: { mode: "prev" } });
  const g = res.groups.find((x) => x.key === "intensity");
  assert.deepEqual(g.figures.map((f) => f.key), ["easyShare", "midShare", "hardShare"]);
  const easy = g.figures[0];
  assert.ok(easy.value > easy.prev && easy.level === false); // a clear, significant shift
  assert.equal(res.intensity.hidden, null);
  assert.equal(res.intensity.withZones, res.count);
  assert.ok(res.intensity.bins.length >= 1);

  const own = T.compute({ runs, window: [now - 56 * DAY, now], zones: null, sport: "run", inverse: true, now, garminZones: false });
  assert.equal(own.intensity.hidden, "own-zones");
  assert.ok(!own.groups.some((x) => x.key === "intensity"));
  const none = T.compute({ runs: runs.map((r) => Object.assign({}, r, { zoneS: null })), window: [now - 56 * DAY, now], zones: null, sport: "run", inverse: true, now });
  assert.equal(none.intensity.hidden, "no-data");
});

test("earlier presets: calendar shifts, availability and Auto on calendar blocks", () => {
  const L = (y, m, d) => new Date(y, m, d).getTime();
  assert.equal(T.calendarBlock(L(2026, 8, 1), L(2026, 9, 1)), "mom");
  assert.equal(T.calendarBlock(L(2026, 8, 7), L(2026, 8, 14)), "wow"); // Monday
  assert.equal(T.calendarBlock(L(2026, 8, 8), L(2026, 8, 15)), null); // Tuesday
  assert.equal(T.calendarBlock(L(2026, 6, 1), L(2026, 9, 1)), "qoq");
  assert.equal(T.calendarBlock(L(2025, 0, 1), L(2026, 0, 1)), "yoy");
  assert.equal(T.calendarBlock(L(2026, 8, 2), L(2026, 9, 2)), null);
  // no overlap: a week fits Vorwoche, a month does not
  assert.ok(T.earlierAvailable("wow", L(2026, 8, 7), L(2026, 8, 14)));
  assert.ok(!T.earlierAvailable("wow", L(2026, 8, 1), L(2026, 9, 1)));
  assert.ok(T.earlierAvailable("mom", L(2026, 1, 1), L(2026, 2, 1))); // 28-day February
  assert.ok(T.earlierAvailable("yoy", L(2020, 0, 1), L(2026, 0, 1))); // always offered
  const runs = [];
  for (let t = L(2025, 0, 1); t < L(2026, 10, 30); t += 2 * DAY) runs.push({ t: t + 8 * 36e5 });
  const month = [L(2026, 8, 1), L(2026, 9, 1)];
  const auto = T.chooseComparison(runs, month[0], month[1], "run", { mode: "auto" }, month);
  assert.equal(auto.kind, "mom");
  assert.deepEqual(auto.range, [L(2026, 7, 1), L(2026, 8, 1)]);
  // without the calendar block (e.g. 2–31 Sept) Auto keeps its usual rule (base for short windows)
  assert.equal(T.chooseComparison(runs, L(2026, 8, 2), L(2026, 9, 1), "run", { mode: "auto" }, [L(2026, 8, 2), L(2026, 9, 1)]).kind, "base");
  // chosen Vorwoche on a month window: overlap, so Auto decides and says why
  const fb = T.chooseComparison(runs, month[0], month[1], "run", { mode: "wow" }, month);
  assert.equal(fb.mode, "auto");
  assert.match(fb.reason, /Vorwoche: Fenster länger als eine Woche/);
  // month shift keeps the day, clamped to the month's end
  const q = T.chooseComparison(runs, L(2026, 2, 31), L(2026, 3, 1), "run", { mode: "mom" });
  assert.deepEqual(q.range, [L(2026, 1, 28), L(2026, 2, 1)]);
  assert.equal(q.mode, "mom");
});

test("switched-off time units: no calendar comparison, no manual choice, no Vorjahr in Auto", () => {
  const L = (y, m, d) => new Date(y, m, d).getTime();
  const runs = [];
  for (let t = L(2024, 0, 1); t < L(2026, 10, 30); t += 2 * DAY) runs.push({ t: t + 8 * 36e5 });
  const month = [L(2026, 8, 1), L(2026, 9, 1)];
  const noMonth = { week: true, month: false, quarter: true, year: true };
  assert.notEqual(T.chooseComparison(runs, month[0], month[1], "run", { mode: "auto" }, month, noMonth).kind, "mom");
  const chosen = T.chooseComparison(runs, month[0], month[1], "run", { mode: "mom" }, month, noMonth);
  assert.equal(chosen.mode, "auto");
  assert.notEqual(chosen.kind, "mom");
  // a half-year window: Auto would take Vorjahr first, without the year it takes "davor"
  const half = [L(2026, 3, 1), L(2026, 9, 1)];
  assert.equal(T.chooseComparison(runs, half[0], half[1], "run", { mode: "auto" }, half).kind, "yoy");
  const noYear = { week: true, month: true, quarter: true, year: false };
  assert.equal(T.chooseComparison(runs, half[0], half[1], "run", { mode: "auto" }, half, noYear).kind, "prev");
});

test("Basisdaten: totals, weighted averages, Garmin extras only when present", () => {
  // two weeks: 10 km in 60 min and 5 km in 20 min (pace 6 and 4), then the window of two weeks
  const runs = [];
  for (let d = 0; d < 28; d += 7) {
    runs.push(run(d, { pace: 6, distance: 10, duration: 60, hr: 140, elevation: 50, calories: 600, cadence: 170 }));
    runs.push(run(d + 2, { pace: 4, distance: 5, duration: 20, hr: 160, elevation: 10, calories: 300, cadence: 176 }));
  }
  const res = T.compute({ runs, window: [MON + 14 * DAY, MON + 28 * DAY], zones: ZONES, sport: "run", inverse: true, now: MON + 28 * DAY });
  assert.equal(fig(res, "kmTotal").value, 30);
  assert.equal(fig(res, "hoursTotal").value, 160 / 60);
  assert.equal(fig(res, "count").value, 4);
  assert.equal(fig(res, "elevationTotal").value, 120);
  assert.equal(fig(res, "calories").value, 1800);
  assert.equal(fig(res, "kmAvg").value, 7.5);
  assert.equal(fig(res, "durationAvg").value, 40);
  // pace weighted by distance: (6*10 + 4*5) / 15; HR by time: (140*60 + 160*20) / 80
  assert.ok(Math.abs(fig(res, "paceAvg").value - 80 / 15) < 1e-9);
  assert.equal(fig(res, "hrAvg").value, 145);
  assert.equal(fig(res, "climbPerKm").value, 4);
  assert.equal(fig(res, "cadence").value, 173);
  assert.equal(fig(res, "cadence").unit, "spm");
  // no stride, power or SWOLF values: no tiles; totals agree with their per-week rate
  assert.equal(fig(res, "stride"), undefined);
  assert.equal(fig(res, "power"), undefined);
  assert.equal(fig(res, "kmTotal").level, fig(res, "kmWeek").level);
  assert.equal(fig(res, "kmTotal").sameAs, undefined);
  // bike: speed weighted by time, no stride; swim: no elevation figures
  const bike = T.compute({ runs: runs.map((r) => Object.assign({}, r, { pace: r.pace * 5 })), window: [MON + 14 * DAY, MON + 28 * DAY], zones: ZONES, sport: "bike", inverse: false, now: MON + 28 * DAY });
  assert.ok(Math.abs(fig(bike, "paceAvg").value - (30 * 60 + 20 * 20) / 80) < 1e-9);
  assert.equal(fig(bike, "cadence").unit, "rpm");
  const swim = T.compute({ runs, window: [MON + 14 * DAY, MON + 28 * DAY], zones: ZONES, sport: "swim", inverse: true, now: MON + 28 * DAY });
  assert.equal(fig(swim, "elevationTotal"), undefined);
  assert.equal(fig(swim, "climbPerKm"), undefined);
});

test("sparklines: sums per week, compared with the comparison's weekly average", () => {
  // 10 km every Monday, the last two weeks 20 km; window = last 2 weeks, base = the 6 weeks before
  const runs = [];
  for (let w = 0; w < 12; w++) runs.push(run(w * 7, { distance: w >= 10 ? 20 : 10, pace: w >= 10 ? 5 : 6 }));
  const res = T.compute({ runs, window: [MON + 70 * DAY, MON + 84 * DAY], zones: ZONES, sport: "run", inverse: true, now: MON + 84 * DAY });
  assert.equal(res.comparison.kind, "base");
  const km = fig(res, "kmTotal");
  assert.equal(km.spark.length, res.bins.length);
  assert.deepEqual(km.spark, [20, 20]);
  // the base is three times as long: 60 km in 6 weeks -> 10 km per week, whatever its length
  assert.equal(km.sparkRef, 10);
  assert.equal(fig(res, "kmWeek").sparkRef, 10);
  assert.equal(fig(res, "count").sparkRef, 1);
  // the longest activity per point compares with the typical longest per week, not the overall one
  assert.equal(fig(res, "longest").sparkRef, 10);
  assert.equal(fig(res, "longest").refWeekly, true);
  assert.equal(fig(res, "paceAvg").refWeekly, false);
  // averages compare with the comparison's own value (the tile's "davor")
  assert.equal(fig(res, "paceAvg").sparkRef, fig(res, "paceAvg").prev);
  assert.equal(fig(res, "paceAvg").sparkRef, 6);
  assert.equal(km.prevSpark, undefined);
});

test("sparklines of long windows: bins of two weeks, sums still per week", () => {
  const runs = [];
  for (let w = 0; w < 120; w++) runs.push(run(w * 7, { distance: 10 }));
  const res = T.compute({ runs, window: [MON + 68 * 7 * DAY, MON + 120 * 7 * DAY], zones: ZONES, sport: "run", inverse: true, now: MON + 120 * 7 * DAY });
  assert.equal(res.bins.length, 26);
  assert.equal(res.bins[0][1] - res.bins[0][0], 14 * DAY);
  assert.ok(fig(res, "kmTotal").spark.every((v) => Math.abs(v - 10) < 1e-9));
  assert.ok(fig(res, "count").spark.every((v) => Math.abs(v - 1) < 1e-9));
  assert.ok(fig(res, "kmWeek").spark.every((v) => Math.abs(v - 10) < 1e-9));
  // the year before holds 52 Mondays in 363 days: about 10 km per week
  assert.ok(Math.abs(fig(res, "kmTotal").sparkRef - 10) < 0.05);
});

test("triathlon: sport mix, hours and km per sport, pace at each sport's own Z2, weeks with all sports", () => {
  const runs = [];
  // Weeks 0-5: swim Mon (30 min), bike Wed (90 min), run Fri (60 min); week 6-7: only runs.
  for (let w = 0; w < 8; w++) {
    if (w < 6) {
      runs.push(run(w * 7, { sport: "swim", pace: 2, hr: 125, distance: 1.5, duration: 30 }));
      runs.push(run(w * 7 + 2, { sport: "bike", pace: 28, hr: 120, distance: 42, duration: 90 }));
    }
    runs.push(run(w * 7 + 4, { sport: "run", pace: 5.5, hr: 140, distance: 10, duration: 60 }));
  }
  const laneZones = { swim: { floors: [90, 110, 130, 145, 160] }, bike: { floors: [95, 115, 130, 148, 165] }, run: ZONES };
  const res = T.compute({ runs, window: [MON, MON + 6 * 7 * DAY], sport: "tri", compare: { mode: "prev" }, laneZones, now: MON + 100 * DAY });
  // Mix: 30 + 90 + 60 minutes a week.
  assert.equal(Math.round(res.mix.current.swim), 17);
  assert.equal(Math.round(res.mix.current.bike), 50);
  assert.equal(Math.round(res.mix.current.run), 33);
  assert.equal(res.mix.current.hours, 18);
  assert.equal(res.mix.bins.length, 6);
  assert.equal(fig(res, "tri-hoursWeek").value, 3);
  assert.equal(fig(res, "tri-km-bike").value, 6 * 42);
  assert.equal(fig(res, "tri-kmWeek-swim").value, 1.5);
  assert.equal(fig(res, "tri-sessions-run").value, 1);
  // Each sport with its own Z2: swim 110-129, bike 115-129, run 130-149.
  const swim = fig(res, "tri-zonePace-swim");
  assert.equal(swim.sport, "swim");
  assert.equal(swim.value, 2);
  assert.equal(swim.label, "bei Z2 (110–129 bpm)");
  assert.equal(fig(res, "tri-zonePace-bike").value, 28);
  assert.equal(fig(res, "tri-zonePace-run").value, 5.5);
  assert.equal(fig(res, "tri-allWeeks").value, 100);
  // No single-sport figures in triathlon.
  assert.equal(fig(res, "kmWeek"), undefined);
  assert.equal(res.groups.find((g) => g.key === "garmin"), undefined);
  // Later window: runs only -> no week with all sports, the swim break grows.
  const late = T.compute({ runs, window: [MON + 6 * 7 * DAY, MON + 8 * 7 * DAY], sport: "tri", compare: { mode: "prev" }, laneZones, now: MON + 8 * 7 * DAY });
  assert.equal(fig(late, "tri-allWeeks").value, 0);
  assert.equal(late.mix.current.run, 100);
  assert.ok(fig(late, "tri-break-swim").value >= 14);
  assert.equal(T.mix([]), null);
});

test("comparison switched off: none, and comparisonFor agrees with compute", () => {
  const T2 = require("../../app/static/trends.js");
  const day = 864e5;
  const runs = Array.from({ length: 60 }, (_, i) => ({ t: Date.UTC(2026, 0, 1) + i * 3 * day, hr: 140, pace: 5.5, distance: 10, duration: 55 }));
  const window = [Date.UTC(2026, 3, 1), Date.UTC(2026, 4, 1)];
  const now = Date.UTC(2026, 6, 1);
  assert.equal(T2.comparisonFor({ runs, window, sport: "run", now, compare: { mode: "off" } }), null);
  const res = T2.compute({ runs, window, sport: "run", inverse: true, now, compare: { mode: "auto" } });
  const c = T2.comparisonFor({ runs, window, sport: "run", now, compare: { mode: "auto" } });
  assert.deepEqual(c.range, res.comparison.range);
});

test("lineFigures: last third against first third, scatter rule and missing data", () => {
  const { lineFigures, change } = require("../../app/static/trends.js");
  const day = 864e5;
  // 12 runs, unsorted input: faster along the way, the same distance, cadence only on two runs.
  const runs = Array.from({ length: 12 }, (_, i) => ({
    t: i * day, pace: 6 - i * 0.05 + (i % 2) * 0.01, distance: 10, duration: 60, hr: 145, stride: 1 + (i % 3) * 0.05, cadence: i > 9 ? 170 : null,
  })).reverse();
  const res = lineFigures({ runs, sport: "run", inverse: true, metric: "speed" });
  assert.equal(res.count, 12);
  assert.equal(res.part, 4);
  const by = Object.fromEntries(res.figures.map((f) => [f.key, f]));
  assert.ok(Math.abs(by.paceAvg.value - (6 - 9.5 * 0.05 + 0.005)) < 1e-9); // the four newest
  assert.ok(Math.abs(by.paceAvg.prev - (6 - 1.5 * 0.05 + 0.005)) < 1e-9); // the four oldest
  assert.equal(change(by.paceAvg).good, true);
  assert.equal(change(by.kmAvg).diff, 0);
  assert.equal(change(by.stride).level, true); // within the scatter
  assert.equal(change(by.cadence), null); // a value, but nothing to compare with
  assert.equal(by.gct, undefined);
});

test("lineFigures: few activities give values without a change, the plotted metric is listed", () => {
  const { lineFigures, change } = require("../../app/static/trends.js");
  const runs = Array.from({ length: 8 }, (_, i) => ({ t: i, pace: 6 - i * 0.1, distance: 10, duration: 60, hr: 140 + i }));
  const res = lineFigures({ runs, sport: "run", inverse: true, metric: "hr" });
  assert.equal(res.part, 0);
  assert.deepEqual(res.figures.map((f) => f.key), ["paceAvg", "kmAvg", "hrAvg"]);
  assert.ok(res.figures.every((f) => change(f) === null));
  assert.deepEqual(lineFigures({ runs: [], sport: "swim", inverse: true }).figures, []);
});
