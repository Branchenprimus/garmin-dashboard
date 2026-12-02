const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../../app/static/trends.js");

const DAY = 864e5;
const MON = new Date(2026, 0, 5).getTime(); // a Monday, local time
const run = (day, extra = {}) => Object.assign({ t: MON + day * DAY + 8 * 36e5, hr: 140, pace: 6, distance: 10, duration: 60 }, extra);

test("window is compared with the equally long period before", () => {
  const runs = [run(0), run(2), run(7, { pace: 5.5 }), run(14), run(16, { pace: 5 }), run(21, { pace: 5 })];
  const res = T.compute({ runs, window: [MON + 14 * DAY, MON + 28 * DAY], zones: { floors: [100, 130, 150, 160, 170] }, sport: "run", inverse: true });
  assert.equal(res.count, 3);
  assert.equal(res.prevCount, 3);
  const fig = (k) => res.groups.flatMap((g) => g.figures).find((f) => f.key === k);
  assert.equal(fig("kmWeek").value, 15);
  assert.equal(fig("kmWeek").prev, 15);
  assert.ok(Math.abs(fig("zonePace").value - 16 / 3) < 1e-9);
  assert.equal(T.change(fig("zonePace")).good, true); // faster pace at Z2 is better
  assert.equal(T.change(fig("kmWeek")).level, true);
  assert.equal(fig("activeWeeks").value, 100);
  assert.equal(res.groups.find((g) => g.key === "garmin"), undefined); // no Garmin values, no group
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
  const runs = [run(0, { pace: 25, vo2max: 50, load: 80 }), run(10, { pace: 28, vo2max: 52, load: 90 })];
  const res = T.compute({ runs, window: [MON + 7 * DAY, MON + 14 * DAY], zones: null, sport: "bike", inverse: false });
  const figs = res.groups.flatMap((g) => g.figures);
  const vo2 = figs.find((f) => f.key === "vo2max");
  assert.deepEqual([vo2.value, vo2.prev], [52, 50]);
  assert.equal(T.change(vo2).good, true);
  assert.ok(figs.some((f) => f.key === "load"));
  assert.ok(!figs.some((f) => f.key === "elevation"));
});
