// Golden values for the chart's and the panel's calculations (calc.js): every number here is
// worked out by hand, so a drifting helper fails loudly.
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../../app/static/calc.js");
const T = require("../../app/static/trends.js");

const DAY = 864e5;
const d = (y, m, day, h = 0) => new Date(y, m - 1, day, h).getTime(); // local time
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const closeAll = (a, b) => { assert.equal(a.length, b.length); a.forEach((v, i) => close(v, b[i])); };

const RUN = { step: 0.25, pad: 0.1, slowPad: 0.75, inverse: true };
const BIKE = { step: 1, pad: 0.5, slowPad: 4, inverse: false };
const SWIM = { step: 1 / 12, pad: 0.05, slowPad: 0.3, inverse: true };

test("pace format: minutes and rounded seconds, 59.5 s rolls over", () => {
  assert.equal(C.fmtPace(5.75), "5:45");
  assert.equal(C.fmtPace(4), "4:00");
  assert.equal(C.fmtPace(5.9999), "6:00");
  assert.equal(C.fmtPace(0.1333), "0:08");
  assert.equal(C.fmtPace(NaN), "–");
  assert.equal(C.fmtPace(Infinity), "–");
});

test("zoom windows: percent <-> values, clamped", () => {
  assert.deepEqual(C.windowValues([25, 75], [100, 300]), [150, 250]);
  assert.deepEqual(C.windowValues([0, 100], [100, 300]), [100, 300]);
  assert.equal(C.pctOf(150, [100, 300]), 25);
  assert.equal(C.pctOf(50, [100, 300]), 0);
  assert.equal(C.pctOf(400, [100, 300]), 100);
});

test("quantile: nearest rank, ends clamped", () => {
  const v = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(C.quantile(v, 0.95), 10); // index round(8.55) = 9
  assert.equal(C.quantile(v, 0.5), 6); // index round(4.5) = 5
  assert.equal(C.quantile(v, 0), 1);
  assert.equal(C.quantile(v, 2), 10);
  assert.equal(C.quantile([7], 0.95), 7);
});

test("strip references: 95 % of the non-empty blocks, at least the sport's floor", () => {
  // 20 weeks of 10..29 km plus empty weeks: sorted index round(0.95 * 19) = 18 -> 28 km.
  const weeks = [0, 0, ...Array.from({ length: 20 }, (_, i) => 10 + i)];
  assert.equal(C.stripRef(weeks, 5), 28);
  // One huge outlier week does not become the reference.
  assert.equal(C.stripRef([...Array(30).fill(20), 300], 5), 20);
  assert.equal(C.stripRef([1, 2], 5), 5); // floor
  assert.equal(C.stripRef([0, 0], 5), null);
  assert.equal(C.stripRef([], 5), null);
  // Years: the maximum, at least the floor.
  assert.equal(C.yearRef([800, 1200, 0], 240), 1200);
  assert.equal(C.yearRef([100], 240), 240);
  assert.equal(C.yearRef([0], 240), null);
  assert.equal(C.yearRef([], 240), null);
});

test("bounds (run): one week margin, HR over all sports, slow outliers cut off", () => {
  const t0 = d(2026, 3, 1, 8);
  const runs = Array.from({ length: 60 }, (_, i) => ({ t: t0 + i * DAY, hr: 140 + (i % 10), pace: 5.5 }));
  runs.push({ t: t0 + 60 * DAY, hr: 150, pace: 20 }); // a walk
  const all = runs.concat([{ t: t0, hr: 101.4, pace: 30 }, { t: t0, hr: 171.2, pace: 25 }]);
  const b = C.computeBounds(runs, all, RUN);
  assert.deepEqual(b.t, [t0 - 7 * DAY, t0 + 67 * DAY]);
  assert.deepEqual(b.hr, [100, 173]); // floor(101.4) - 1, ceil(171.2) + 1
  // 98 % quantile 5.5 + 0.75 = 6.25 < 20; [down(5.4), up(6.35)] on the 0:15 grid
  closeAll(b.pace, [5.25, 6.5]);
});

test("bounds round on the step without float drift", () => {
  // 5.1 - 0.1 is 4.999999…: it must stay 5:00, not drop a whole step to 4:45.
  const runs = [5.1, 5.5, 6.0].map((pace, i) => ({ t: i * DAY, hr: 140, pace }));
  closeAll(C.computeBounds(runs, runs, RUN).pace, [5, 6.25]);
  // Swim on a 5 s grid: down(1.95) = 23/12, up(2.55) = 31/12.
  const swims = [2, 2.5].map((pace, i) => ({ t: i * DAY, hr: 130, pace }));
  closeAll(C.computeBounds(swims, swims, SWIM).pace, [23 / 12, 31 / 12]);
});

test("bounds (bike): faster on top, slow end from the 2 % quantile, never below 0", () => {
  const rides = [20, 25, 30].map((pace, i) => ({ t: i * DAY, hr: 130, pace }));
  closeAll(C.computeBounds(rides, rides, BIKE).pace, [19, 31]);
  const slow = [{ t: 0, hr: 120, pace: 1 }];
  assert.equal(C.computeBounds(slow, slow, BIKE).pace[0], 0);
});

test("rebased windows keep their dates, edges stay pinned", () => {
  assert.deepEqual(C.rebaseWindow([25, 75], [0, 100], [0, 200]), [12.5, 37.5]);
  assert.deepEqual(C.rebaseWindow([50, 100], [0, 100], [0, 200]), [75, 100]); // pinned right, same width
  assert.deepEqual(C.rebaseWindow([0, 50], [0, 100], [0, 200]), [0, 25]); // pinned left
  assert.deepEqual(C.rebaseWindow([0, 100], [0, 100], [50, 300]), [0, 100]);
  assert.deepEqual(C.rebaseWindow([10, 20], [0, 100], [100, 200]), [0, 100]); // outside: everything
});

test("pace choice: GAP or real as set, each falling back to the other", () => {
  assert.equal(C.pickPace(6, 5.5, true), 5.5);
  assert.equal(C.pickPace(6, 5.5, false), 6);
  assert.equal(C.pickPace(6, NaN, true), 6);
  assert.equal(C.pickPace(6, 0, true), 6);
  assert.equal(C.pickPace(NaN, 5.5, false), 5.5);
  assert.equal(C.optionalNumber(null), null);
  assert.equal(C.optionalNumber(undefined), null);
  assert.equal(C.optionalNumber("12.5"), 12.5);
  assert.equal(C.optionalNumber("x"), null);
  assert.equal(C.optionalNumber(0), 0);
});

test("API activities map to the chart's values per sport", () => {
  const sports = { run: { one: "Lauf" }, bike: { one: "Fahrt" }, swim: { one: "Einheit" } };
  const payload = {
    runs: [
      { id: "1", sport: "run", start: "2026-11-10T07:00:00", avg_hr: 140, pace_min_km: 6, gap_min_km: 5.5, distance_km: 10, duration_min: 60,
        vo2max: 52, zone_s: [60, 120, 600, 1200, 0], calories: 600, max_hr: 171, cadence: 168, stride_m: 1.12, power_w: 280 },
      { id: "2", sport: "bike", start: "2026-11-11T07:00:00", avg_hr: 130, speed_kmh: 30, distance_km: 60, duration_min: 120, cadence: 88, zone_s: [1, 2, 3] },
      { id: "3", sport: "swim", start: "2026-11-12T07:00:00", avg_hr: 120, pace_min_100m: 2, distance_km: 2, duration_min: 40, swolf: 42, name: "Becken" },
      { id: "4", sport: "yoga", start: "2026-11-13T07:00:00", avg_hr: 100, pace_min_km: 7 }, // unknown sport: shown as a run
      { id: "5", sport: "run", start: "2026-11-13T07:00:00", avg_hr: null, pace_min_km: 6 }, // no HR
      { id: null, sport: "run", start: "2026-11-13T07:00:00", avg_hr: 140, pace_min_km: 6 }, // no id
      { id: "7", sport: "run", start: "kaputt", avg_hr: 140, pace_min_km: 6 }, // no time
      { id: "8", sport: "run", start: "2026-11-13T07:00:00", avg_hr: 140 }, // no pace
    ],
  };
  const [run, bike, swim, yoga, ...rest] = C.parseRuns(payload, sports, true);
  assert.equal(rest.length, 0);
  assert.equal(run.t, d(2026, 11, 10, 7));
  assert.equal(run.pace, 5.5); // GAP
  assert.equal(run.realPace, 6);
  assert.equal(run.gapPace, 5.5);
  assert.equal(run.name, "Lauf");
  assert.deepEqual(run.zoneS, [60, 120, 600, 1200, 0]);
  assert.deepEqual([run.vo2max, run.calories, run.maxHr, run.cadence, run.stride, run.power, run.swolf, run.load], [52, 600, 171, 168, 1.12, 280, null, null]);
  assert.equal(C.parseRuns(payload, sports, false)[0].pace, 6);
  assert.equal(bike.pace, 30);
  assert.equal(bike.zoneS, null); // not five zones
  assert.equal(bike.name, "Fahrt");
  assert.deepEqual([swim.pace, swim.swolf, swim.name, swim.distance, swim.duration], [2, 42, "Becken", 2, 40]);
  assert.deepEqual([yoga.sport, yoga.pace, yoga.distance, yoga.duration], ["run", 7, 0, 0]);
});

test("strip rows: heights by scale, at least 4 px, switched-off units leave no gap", () => {
  const strips = [{ unit: "week", h: 24 }, { unit: "month", h: 14 }, { unit: "quarter", h: 11 }, { unit: "year", h: 9 }];
  const all = () => true;
  assert.deepEqual(C.stripRows(strips, all, 1, 10, 3), {
    week: { y: 10, h: 24 }, month: { y: 37, h: 14 }, quarter: { y: 54, h: 11 }, year: { y: 68, h: 9 }, below: 77,
  });
  assert.deepEqual(C.stripRows(strips, (u) => u !== "month", 2, 10, 3), {
    week: { y: 10, h: 48 }, quarter: { y: 61, h: 22 }, year: { y: 86, h: 18 }, below: 104,
  });
  assert.deepEqual(C.stripRows(strips, (u) => u === "year", 0.1, 10, 3), { year: { y: 10, h: 4 }, below: 14 });
  assert.deepEqual(C.stripRows(strips, () => false, 1, 10, 3), { below: 7 });
});

test("colours: strips by km over the reference, HR ramp clamped", () => {
  const ramp = ["#000000", "#ffffff"];
  assert.deepEqual(C.hexToRgb("#c08cff"), [192, 140, 255]);
  assert.deepEqual(C.volumeColor(10, 20, ramp), [128, 128, 128]);
  assert.deepEqual(C.volumeColor(40, 20, ramp), [255, 255, 255]); // above the reference: full colour
  assert.deepEqual(C.volumeColor(0.5, 0, ramp), [128, 128, 128]); // no reference: 1 km
  assert.equal(C.volumeColor(0, 20, ramp), null);
  assert.equal(C.volumeColor(NaN, 20, ramp), null);
  const three = ["#000000", "#ff0000", "#ffffff"];
  assert.deepEqual(C.rampAt(three, 0.75), [255, 128, 128]);
  assert.deepEqual(C.rampAt(three, -1), [0, 0, 0]);
  assert.deepEqual(C.rampAt(three, 2), [255, 255, 255]);
  assert.equal(C.symbolSize([0, 0, 1]), 9);
  close(C.symbolSize([0, 0, 5]), 9 + 3.4 * 2);
  assert.equal(C.symbolSize([0, 0, 1000]), 36);
});

test("presets: units shift by calendar, across DST and month ends", () => {
  // Week across the start of summer time (29.03.2026): still Monday 00:00.
  assert.equal(C.shiftUnit(d(2026, 3, 23), "week", 1), d(2026, 3, 30));
  assert.equal(C.shiftUnit(d(2026, 12, 1), "month", -1), d(2026, 11, 1));
  assert.equal(C.shiftUnit(d(2026, 10, 1), "quarter", 1), d(2027, 1, 1));
  assert.equal(C.shiftUnit(d(2026, 12, 4), "year", -1), d(2025, 12, 4));
  const b = { unit: "month", anchor: [d(2026, 11, 1), d(2026, 12, 1)], n: -2 };
  assert.deepEqual(C.blockRange(b), [d(2026, 9, 1), d(2026, 10, 1)]);
  assert.deepEqual(C.blockRange(b, 1), [d(2026, 12, 1), d(2027, 1, 1)]);
});

test("presets end today (or at the axis end) and step only while they touch the data", () => {
  const now = d(2026, 12, 3, 14);
  assert.equal(C.presetEnd(now, d(2026, 12, 20)), d(2026, 12, 4));
  assert.equal(C.presetEnd(now, d(2026, 11, 10, 15)), d(2026, 11, 10));
  const end = d(2026, 12, 4);
  const month = { unit: "month", anchor: [d(2026, 11, 1), d(2026, 12, 1)], n: 0 };
  assert.equal(C.canStep(month, 1, d(2026, 1, 1), end), true); // December has begun
  assert.equal(C.canStep(Object.assign({}, month, { n: 1 }), 1, d(2026, 1, 1), end), false); // January not yet
  assert.equal(C.canStep(month, -1, d(2026, 10, 1), end), true); // October ends after the axis start
  assert.equal(C.canStep(month, -1, d(2026, 11, 1), end), false); // October lies before the data
});

test("preset labels: calendar names and rolling ranges", () => {
  const cal = (unit, a, z) => C.blockLabel({ unit, anchor: [a, z], n: 0, calendar: true });
  assert.equal(cal("week", d(2026, 11, 30), d(2026, 12, 7)), "KW 49 · 26");
  assert.equal(cal("week", d(2026, 12, 28), d(2027, 1, 4)), "KW 53 · 26"); // ISO year of the Thursday
  assert.equal(cal("month", d(2026, 12, 1), d(2027, 1, 1)), "Dez 2026");
  assert.equal(cal("quarter", d(2026, 10, 1), d(2027, 1, 1)), "Q4 2026");
  assert.equal(cal("year", d(2026, 1, 1), d(2027, 1, 1)), "2026");
  const week = { unit: "week", anchor: [d(2026, 11, 27), d(2026, 12, 4)], n: 0, calendar: false };
  assert.equal(C.blockLabel(week), "27.11.–03.12.");
  assert.equal(C.blockLabelShort(week), null);
  const year = { unit: "year", anchor: [d(2025, 12, 4), d(2026, 12, 4)], n: 0, calendar: false };
  assert.equal(C.blockLabel(year), "04.12.25–03.12.26");
  assert.equal(C.blockLabelShort(year), "Dez 25–Dez 26");
  assert.equal(C.blockLabel(Object.assign({}, year, { n: -1 })), "04.12.24–03.12.25");
  assert.equal(C.quarterName(d(2026, 2, 15), true), "Q1 26");
});

test("figure values: format and unit per figure", () => {
  const run = { fmt: C.fmtPace, unit: "min/km", inverse: true };
  assert.deepEqual(C.show({ format: "metric" }, 5.25, run), ["5:15", "min/km"]);
  assert.deepEqual(C.show({ format: "km" }, 12.34, run), ["12,3", "km"]);
  assert.deepEqual(C.show({ format: "km" }, 1234.5, run), ["1.235", "km"]);
  assert.deepEqual(C.show({ format: "hours" }, 3.25, run), ["3,3", "h"]);
  assert.deepEqual(C.show({ format: "pct" }, 42.4, run), ["42", "%"]);
  assert.deepEqual(C.show({ format: "weeks" }, 1, run), ["1", "Woche"]);
  assert.deepEqual(C.show({ format: "weeks" }, 3, run), ["3", "Wochen"]);
  assert.deepEqual(C.show({ format: "days" }, 1, run), ["1", "Tag"]);
  assert.deepEqual(C.show({ format: "min" }, 47.6, run), ["48", "min"]);
  assert.deepEqual(C.show({ format: "num2", unit: "m" }, 1.125, run), ["1,13", "m"]);
  assert.deepEqual(C.show({ format: "num1", unit: "spm" }, 168.44, run), ["168,4", "spm"]);
  assert.deepEqual(C.show({ format: "num0", unit: "W" }, 279.6, run), ["280", "W"]);
  assert.deepEqual(C.show({ format: "ef" }, 1.234, run), ["1,23", "m"]);
  assert.deepEqual(C.show({ key: "elevation" }, 1234, run), ["1.234", "m"]);
  assert.deepEqual(C.show({ key: "load" }, 80, run), ["80", ""]);
  assert.deepEqual(C.show({ key: "count", unit: "kcal" }, 600, run), ["600", "kcal"]);
});

test("change texts: signs, pace words, percent and the rounding to 'unverändert'", () => {
  const run = { fmt: C.fmtPace, unit: "min/km", inverse: true };
  const bike = { fmt: (v) => String(v), unit: "km/h", inverse: false };
  const ch = (value, prev, better = "up", level = false) => T.change({ value, prev, better, level });
  assert.equal(C.changeText({ format: "metric" }, ch(5.5, 5.6333, "down", false), run), "0:08 schneller");
  assert.equal(C.changeText({ format: "metric" }, ch(6, 5.75, "down", false), run), "0:15 langsamer");
  assert.equal(C.changeText({ format: "metric" }, ch(31.3, 30, "up", false), bike), "+1,3 km/h");
  assert.equal(C.changeText({ format: "km", delta: "pct" }, ch(53.1, 50), run), "+6,2 %");
  assert.equal(C.changeText({ format: "km", delta: "pct" }, ch(40, 50), run), "−20,0 %");
  assert.equal(C.changeText({ format: "km" }, ch(12.5, 10), run), "+2,5 km");
  assert.equal(C.changeText({ format: "pct" }, ch(45, 40), run), "+5 Pkt.");
  assert.equal(C.changeText({ format: "num1", unit: "spm" }, ch(170, 168.5), run), "+1,5 spm");
  assert.equal(C.changeText({ format: "num1" }, ch(50, 51.5), run), "−1,5");
  assert.equal(C.changeText({ format: "min" }, ch(45, 50), run), "−5 min");
  assert.equal(C.changeText({ key: "elevation" }, ch(500, 300), run), "+200 m");
  // Rounds to zero in its own format: unchanged. Within the scatter (level): the size still shows.
  assert.equal(C.changeText({ format: "km" }, ch(10.04, 10, "up", false), run), "unverändert");
  assert.equal(C.changeText({ format: "metric" }, ch(5.5, 5.505, "down", false), run), "unverändert");
  assert.equal(C.changeText({ format: "km" }, ch(20, 10, "up", true), run), "+10,0 km");
});

test("hover: bin text, per-week note and the comparison's normal level", () => {
  assert.equal(C.binText([d(2026, 12, 1), d(2026, 12, 2)]), "01.12.");
  assert.equal(C.binText([d(2026, 11, 30), d(2026, 12, 7)]), "30.11.–06.12.");
  const run = { fmt: C.fmtPace, unit: "min/km", inverse: true };
  const week = [d(2026, 11, 30), d(2026, 12, 7)];
  const twoWeeks = [d(2026, 11, 23), d(2026, 12, 7)];
  const km = { format: "km", sum: true, better: "up" };
  assert.deepEqual(C.hoverText(km, 42, 35, run, "Basis", week),
    { first: "▲ +7,0 km", second: "30.11.–06.12. · Basis Ø 35,0 je Woche", cls: "is-good" });
  assert.deepEqual(C.hoverText(km, 30, 35, run, "Basis", twoWeeks),
    { first: "▼ −5,0 km", second: "23.11.–06.12. (je Woche) · Basis Ø 35,0 je Woche", cls: "is-bad" });
  const pace = { format: "metric", better: "down" };
  assert.deepEqual(C.hoverText(pace, 5.5, 5.75, run, "Vorjahr", twoWeeks),
    { first: "▲ 0:15 schneller", second: "23.11.–06.12. · Vorjahr 5:45", cls: "is-good" });
  assert.deepEqual(C.hoverText({ format: "num0", unit: "bpm", better: "none" }, 150, 150.2, run, "davor", week),
    { first: "= unverändert", second: "30.11.–06.12. · davor 150", cls: "is-neutral" });
  assert.deepEqual(C.hoverText(km, 42, null, run, "Basis", week), { first: "kein Vergleich", second: "30.11.–06.12.", cls: "is-neutral" });
  assert.equal(C.hoverText(km, null, 35, run, "Basis", week).first, "kein Vergleich");
  assert.equal(C.hoverText({ format: "num0", sum: true, better: "up" }, 5, 3.6, run, "davor", week).second, "30.11.–06.12. · davor Ø 3,6 je Woche");
  assert.equal(C.hoverText({ format: "km", better: "up", refWeekly: true }, 18, 21.25, run, "davor", week).second, "30.11.–06.12. · davor Ø 21,3 je Woche");
});

test("triathlon: lanes share the plot, hours per sport per block", () => {
  assert.deepEqual(C.lanes(64, 136, 800, 3, 16), [{ top: 64, height: 189.33333333333334 }, { top: 269.33333333333337, height: 189.33333333333334 }, { top: 474.6666666666667, height: 189.33333333333334 }]);
  const l = C.lanes(64, 136, 800, 3, 16);
  assert.ok(Math.abs(l[2].top + l[2].height - (800 - 136)) < 1e-9); // the last lane ends where the strips start
  assert.equal(C.lanes(64, 136, 200, 3, 16)[0].height, 24); // never thinner than 24 px
  const blocks = [{ start: 0, end: 10 }, { start: 10, end: 20 }, { start: 20, end: 30 }];
  const runs = [
    { t: 0, sport: "run", duration: 60 }, { t: 9.9, sport: "bike", duration: 90 }, { t: 10, sport: "swim", duration: 30 },
    { t: 25, sport: "run", duration: 45 }, { t: 25, sport: "yoga", duration: 60 }, { t: 35, sport: "run", duration: 60 }, { t: 5, sport: "run", duration: 0 },
  ];
  assert.deepEqual(C.sportHours(blocks, runs, ["swim", "bike", "run"]), [
    { swim: 0, bike: 1.5, run: 1 }, { swim: 0.5, bike: 0, run: 0 }, { swim: 0, bike: 0, run: 0.75 },
  ]);
  assert.deepEqual([C.hoursText(6.54), C.hoursText(12.4), C.hoursText(0)], ["6,5", "12", "0"]);
});

test("hueRamp: stops kept, blue to yellow over green instead of grey", () => {
  const stops = ["#3358ff", "#4cb8ff", "#ffd83a", "#ff5f1f", "#d61c2c"];
  const r = C.hueRamp(stops, 4);
  assert.equal(r.length, 4 * 5 + 1);
  for (let i = 0; i < stops.length; i++) assert.equal(r[i * 5], stops[i].toLowerCase());
  // Midway between light blue and yellow: clearly coloured (green), not a grey.
  const [cr, cg, cb] = C.hexToRgb(r[7]);
  assert.ok(cg > cr && cg > cb, r[7]);
  assert.ok(Math.max(cr, cg, cb) - Math.min(cr, cg, cb) > 80, r[7]);
  // Plain RGB blending would be greyish there.
  const [mr, mg, mb] = C.rampAt(stops, 0.375);
  assert.ok(Math.max(mr, mg, mb) - Math.min(mr, mg, mb) < 110);
});

test("month ticks: every month, labels thinned to fit, January shows the year", () => {
  const t0 = d(2024, 11, 20);
  const t1 = d(2026, 2, 10);
  // 15 months on 600 px: 40 px a month, every month labelled.
  const wide = C.monthTicks(t0, t1, 600);
  assert.deepEqual(wide.map((k) => k.label), ["2024", "Dez", "2025", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez", "2026", "Feb"].map((l, i) => (i === 1 ? null : l)));
  assert.equal(wide[0].pinned, true); // start year at the left edge, "Dez" right next to it dropped
  // 15 months on 200 px: ~13 px a month -> every 3rd month labelled, ticks for all.
  const narrow = C.monthTicks(t0, t1, 200);
  // The first January is close to the left edge: no pinned year, the "Dez" before it dropped.
  assert.equal(narrow.length, 15);
  assert.deepEqual(narrow.filter((k) => k.label).map((k) => k.label), ["2025", "Apr", "Jul", "Okt", "2026"]);
  assert.deepEqual(C.monthTicks(t1, t0, 200), []);
});

test("pill layout: centred over the band, kept inside, pushed apart evenly", () => {
  assert.deepEqual(C.pillLayout([{ center: 50, w: 40 }, { center: 200, w: 40 }], 300), [30, 180]);
  // Overlapping wishes (both at 150): split evenly around the middle, 8 px apart.
  assert.deepEqual(C.pillLayout([{ center: 150, w: 100 }, { center: 150, w: 100 }], 400), [46, 154]);
  // At the right edge the left one gives way.
  assert.deepEqual(C.pillLayout([{ center: 280, w: 100 }, { center: 290, w: 100 }], 300), [92, 200]);
  assert.deepEqual(C.pillLayout([{ center: 0, w: 100 }], 300), [0]);
  assert.equal(C.pillLayout([{ center: 0, w: 200 }, { center: 0, w: 200 }], 300), null);
});

test("range text: the year once when both ends share it", () => {
  assert.equal(C.rangeText(d(2026, 5, 26), d(2026, 8, 26)), "26.05.–26.08.26");
  assert.equal(C.rangeText(d(2025, 11, 20), d(2026, 1, 6)), "20.11.25–06.01.26");
});

test("span text: range plus its length in weeks", () => {
  assert.equal(C.spanText(d(2026, 4, 21), d(2026, 12, 8)), "21.04.–08.12.26 (33 Wochen)");
  assert.equal(C.weeksText(d(2026, 12, 1), d(2026, 12, 8)), "1 Woche");
  assert.equal(C.weeksText(d(2026, 12, 5), d(2026, 12, 8)), "3 Tage");
  assert.equal(C.weeksText(d(2026, 12, 7), d(2026, 12, 8)), "1 Tag");
});

test("main chart view: window (and comparison) plus 5 % each side, inside the axis", () => {
  assert.deepEqual(C.viewRange([100, 200], null, [0, 1000]), [95, 205]);
  assert.deepEqual(C.viewRange([100, 200], [0, 100], [-50, 1000]), [-10, 210]);
  assert.deepEqual(C.viewRange([0, 200], null, [0, 1000]), [0, 210]);
  assert.deepEqual(C.viewRange([100, 200], null, [0, 1000], 0.05, 0.12), [95, 212]);
  assert.deepEqual(C.axisRange([0, 1000]), [-50, 1120]);
  // Years of data: never more than 8 weeks of empty future.
  assert.equal(C.axisRange([0, 2000 * C.DAY])[1], 2056 * C.DAY);
  // Panned by 10 and zoomed out to twice the span around the view's start.
  assert.deepEqual(C.followView([100, 200], [90, 210], [100, 340]), [120, 320]);
});

test("view set by hand: follows the window just far enough", () => {
  assert.deepEqual(C.keepVisible([100, 200], [120, 180], [0, 1000]), [100, 200]);
  assert.deepEqual(C.keepVisible([100, 200], [150, 250], [0, 1000]), [150, 250]);
  assert.deepEqual(C.keepVisible([100, 200], [50, 120], [0, 1000]), [50, 150]);
  assert.deepEqual(C.keepVisible([100, 200], [50, 300], [0, 1000]), [50, 300]);
  assert.deepEqual(C.keepVisible([100, 200], [-50, 20], [0, 1000]), [0, 100]);
});

test("analysis: Theil-Sen ignores an outlier, rolling median, slope texts", () => {
  const pts = [0, 1, 2, 3, 4, 5, 6].map((i) => [i * DAY, 6 - i * 0.01]);
  pts[3] = [3 * DAY, 9]; // one outlier
  const line = C.theilSen(pts);
  close(line.slope * DAY, -0.01, 1e-9);
  close(line.at(0), 6, 1e-9);
  assert.equal(C.theilSen(pts.slice(0, 2)), null);
  // Rolling median on Mondays; a gap of 6 weeks breaks the curve.
  const mon = d(2026, 11, 2); // a Monday
  const runs = [[mon, 6], [mon + DAY, 5], [mon + 2 * DAY, 7], [mon + 50 * DAY, 5], [mon + 51 * DAY, 5.5]];
  const curve = C.rollingMedian(runs);
  assert.equal(curve[0][0], mon);
  assert.equal(curve[0][1], 6);
  assert.ok(curve.some((p) => p[1] == null));
  assert.equal(curve[curve.length - 1][1], 5.25);
  // -4 s/km per month for pace, +0,3 km/h for speed.
  assert.equal(C.slopeText(-4 / 60 / (30 * DAY), true, "min/km"), "−4 s/km pro Monat");
  assert.equal(C.slopeText(0.3 / (30 * DAY), false, "km/h"), "+0,3 km/h pro Monat");
  assert.equal(C.slopeText(0, true, "min/100 m"), "±0 s/100 m pro Monat");
  assert.equal(C.slopeText(-3 / (30 * DAY), true, "ms"), "−3,0 ms pro Monat"); // smaller is better, not a pace
  assert.equal(C.slopeText(1 / (30 * DAY), false, ""), "+1,0 pro Monat");
  assert.equal(C.slopeText(0.5 / (30 * DAY), false, "W", 250), "+0,5 W · +0,2 % pro Monat");
  assert.equal(C.slopeText(-6 / 60 / (30 * DAY), true, "min/km", 6), "−6 s/km · −1,7 % pro Monat");
  assert.equal(C.slopeText(0, false, "km", 10), "±0,0 km · ±0,0 % pro Monat");
});

test("fitRange pads 5 % at the visual top and 10 % at the bottom", () => {
  const C = require("../../app/static/calc.js");
  // pace (inverse): small values on top
  assert.deepStrictEqual(C.fitRange([4, 6], true).map((v) => +v.toFixed(3)), [3.9, 6.2]);
  // speed: large values on top
  assert.deepStrictEqual(C.fitRange([20, 30], false).map((v) => +v.toFixed(3)), [19, 30.5]);
  assert.deepStrictEqual(C.fitRange([4, 6], true, [3.95, 6.1]), [3.95, 6.1]);
  assert.deepStrictEqual(C.fitRange([], true, [1, 2]), [1, 2]);
  const one = C.fitRange([5], true, null, 1);
  assert.ok(one[0] < 5 && one[1] > 5);
});

test("fitTrend: linear, parabola and saturation fit their own shapes", () => {
  const D = 864e5;
  const xs = Array.from({ length: 20 }, (_, i) => i * 7 * D);
  const lin = C.fitTrend(xs.map((t) => [t, 6 - t / (100 * D)]), "linear");
  assert.ok(Math.abs(lin.at(70 * D) - 5.3) < 1e-9);
  const span = xs[xs.length - 1];
  const quad = C.fitTrend(xs.map((t) => [t, 5 + 2 * (t / span) ** 2]), "quad");
  assert.ok(Math.abs(quad.at(span / 2) - 5.5) < 1e-6);
  assert.ok(quad.slopeAt(span) > quad.slopeAt(0));
  const log = C.fitTrend(xs.map((t) => [t, 6 - 0.3 * Math.log(1 + t / (30 * D))]), "log");
  assert.ok(Math.abs(log.at(50 * D) - (6 - 0.3 * Math.log(1 + 50 / 30))) < 1e-6);
  assert.ok(Math.abs(log.slopeAt(0)) > Math.abs(log.slopeAt(span))); // flattens
});

test("forecast: optimistic is the better slope (smaller on an inverse axis)", () => {
  const D = 864e5;
  const pts = Array.from({ length: 30 }, (_, i) => [i * 3 * D, 6 - i * 0.01 + (i % 3 ? 0.05 : -0.05)]);
  const f = C.forecast(pts, 90 * D, true);
  assert.ok(f.slope.opt <= f.slope.real && f.slope.real <= f.slope.pess);
  const g = C.forecast(pts, 90 * D, false);
  assert.ok(g.slope.opt >= g.slope.real && g.slope.real >= g.slope.pess);
});

test("hueRamp: a grey stop (Garmin Z1) only gains colour towards its neighbour", () => {
  const r = C.hueRamp(["#a7acb2", "#2f9bff"], 4);
  for (const c of r.slice(1, -1)) {
    const [cr, cg, cb] = C.hexToRgb(c);
    assert.ok(cb >= cg && cg >= cr, c); // on the way to blue, never over red/magenta
  }
});

test("outliers: a watch left running is dropped, easy and fast days stay", () => {
  const paces = [5.5, 5.8, 6.0, 6.2, 5.2, 6.8, 7.3, 4.6, 5.9, 6.1, 36.08];
  const runs = paces.map((pace, i) => ({ id: i, sport: "run", pace }));
  runs.push(...[22, 25, 28, 30, 27, 26, 24, 29].map((pace, i) => ({ id: `b${i}`, sport: "bike", pace })));
  const out = C.outliers(runs);
  assert.deepEqual([...out].map((r) => r.pace), [36.08]);
});

test("outliers: too few activities of a sport are left alone", () => {
  const runs = [2.0, 2.1, 9.0].map((pace, i) => ({ id: i, sport: "swim", pace }));
  assert.equal(C.outliers(runs).size, 0);
});

test("bar double click: half around the clicked day, again = back; moved = old length at the middle", () => {
  const B = [0, 1000 * DAY];
  const z = C.zoomBar([100 * DAY, 500 * DAY], 200 * DAY, null, B, 7 * DAY);
  closeAll(z.range, [150 * DAY, 350 * DAY]); // 200 stays at a quarter of the bar
  closeAll(C.zoomBar(z.range, 0, z.memo, B, 7 * DAY).range, [100 * DAY, 500 * DAY]);
  const moved = C.shiftBar(z.range, 700 * DAY, B); // length kept, stops at the end
  closeAll(moved, [800 * DAY, 1000 * DAY]);
  const out = C.zoomBar(moved, 0, z.memo, B, 7 * DAY);
  closeAll(out.range, [600 * DAY, 1000 * DAY]);
  assert.equal(out.memo, null);
  // Resized since: zooms in again; at the minimum nothing happens.
  const again = C.zoomBar([0, 100 * DAY], 50 * DAY, z.memo, B, 7 * DAY);
  closeAll(again.range, [25 * DAY, 75 * DAY]);
  closeAll(C.zoomBar([0, 7 * DAY], 3 * DAY, null, B, 7 * DAY).range, [0, 7 * DAY]);
  closeAll(C.zoomBar([0, 10 * DAY], 0, null, B, 7 * DAY).range, [0, 7 * DAY]);
});

test("bar double click: out to the whole range, again back", () => {
  const B = [0, 1000 * DAY];
  const all = C.wholeBar([100 * DAY, 200 * DAY], null, B);
  closeAll(all.range, B);
  const back = C.wholeBar(all.range, all.memo, B);
  closeAll(back.range, [100 * DAY, 200 * DAY]);
  assert.equal(back.memo, null);
  closeAll(C.wholeBar(B, null, B).range, B); // nothing to go back to
});

test("bar wheel: a bar as long as the lane stays put", () => {
  closeAll(C.shiftBar([0, 10], 5, [0, 10]), [0, 10]);
  closeAll(C.shiftBar([2, 4], -5, [0, 10]), [0, 2]);
});

test("every HR zone has its own gradient around its colour", () => {
  const stops = ["#5f656b", "#a7acb2", "#2f9bff", "#4cc35a", "#ff9a1f", "#ff3b4a"];
  const ramps = C.zoneRamps(stops);
  assert.equal(ramps.length, 6);
  ramps.forEach((r, i) => {
    assert.equal(r[1], stops[i]);
    assert.equal(new Set(r).size, 3);
    for (const c of r) assert.match(c, /^#[0-9a-f]{6}$/);
  });
  assert.equal(new Set(ramps.flat()).size, 18); // no colour shared by two zones
});

test("position of an HR inside its zone, open zones as wide as their neighbour", () => {
  const bands = [
    { lo: -Infinity, hi: 100 }, { lo: 100, hi: 120 }, { lo: 120, hi: 140 }, { lo: 140, hi: Infinity },
  ];
  assert.equal(C.zonePos(bands, 1, 110), 0.5);
  assert.equal(C.zonePos(bands, 0, 90), 0.5);
  assert.equal(C.zonePos(bands, 0, 40), 0);
  assert.equal(C.zonePos(bands, 3, 150), 0.5);
  assert.equal(C.zonePos(bands, 3, 200), 1);
});

test("lineAt: closest line within the tolerance, a point under the pointer wins", () => {
  const { lineAt } = require("../../app/static/calc.js");
  const lines = [
    { id: "a", pts: [[0, 0, 4], [100, 0, 4]] },
    { id: "b", pts: [[0, 50, 4], [50, 6, 8], [100, 50, 4]] },
  ];
  assert.deepEqual(lineAt(lines, 20, 3, 5), { id: "a", onPoint: false });
  assert.equal(lineAt(lines, 20, 12, 5), null);
  assert.deepEqual(lineAt(lines, 50, 0, 5), { id: "b", onPoint: true }); // on a's line, but inside b's point
  assert.equal(lineAt(lines, 120, 0, 5), null); // beyond the end
  assert.equal(lineAt([], 0, 0, 5), null);
});

test("gridUnit: finest unit with room, else the coarsest unless too dense", () => {
  const all = ["week", "month", "quarter", "year"];
  const perDay = (px) => px / C.DAY;
  assert.equal(C.gridUnit(all, perDay(10), 28), "week");
  assert.equal(C.gridUnit(all, perDay(1.2), 28), "month");
  assert.equal(C.gridUnit(all, perDay(0.4), 28), "quarter");
  assert.equal(C.gridUnit(all, perDay(0.1), 28), "year");
  assert.equal(C.gridUnit(["week"], perDay(1.2), 28), "week");
  assert.equal(C.gridUnit(["week"], perDay(0.5), 28), null);
  assert.equal(C.gridUnit([], perDay(1), 28), null);
});
