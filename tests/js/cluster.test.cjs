const test = require("node:test");
const assert = require("node:assert/strict");
const { clusterByTime, filterRuns, hrBands, bandIndex, clusterByBand, weekStart, isoWeek, weeklyVolume } = require("../../app/static/cluster.js");

// Deliberately unsorted input; t = day index.
const runs = [3, 0, 6, 1, 5, 2, 4].map((t) => ({ t, pace: 6 - t * 0.1, hr: 130 + t, distance: 10 }));

test("group size 1 keeps every run, ordered by time", () => {
  const clusters = clusterByTime(runs, 1);
  assert.equal(clusters.length, 7);
  assert.deepEqual(clusters.map((c) => c.t), [0, 1, 2, 3, 4, 5, 6]);
});

test("groups consecutive runs and keeps the newest group full", () => {
  const clusters = clusterByTime(runs, 3);
  assert.deepEqual(clusters.map((c) => c.n), [1, 3, 3]);
  assert.deepEqual(clusters.map((c) => [c.tMin, c.tMax]), [[0, 0], [1, 3], [4, 6]]);
  const latest = clusters[2];
  assert.equal(latest.t, 5);
  assert.ok(Math.abs(latest.pace - 5.5) < 1e-9);
  assert.equal(latest.hr, 135);
  assert.equal(latest.hrMin, 134);
  assert.equal(latest.hrMax, 136);
  assert.equal(latest.distance, 10);
  assert.equal(latest.totalDistance, 30);
});

test("group size larger than the run count gives one point", () => {
  const clusters = clusterByTime(runs, 50);
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].n, 7);
});

test("filterRuns applies date, pace and heart-rate windows together", () => {
  const visible = filterRuns(runs, { t: [1, 5], pace: [5.55, 6], hr: [131, 140] });
  assert.deepEqual(visible.map((r) => r.t).sort(), [1, 2, 3, 4]);
});

test("hrBands builds Garmin zone bands with open ends", () => {
  const bands = hrBands({ floors: [95, 114, 133, 152, 171] }, 110, 175);
  assert.deepEqual(bands.map((b) => b.label), ["unter Z1", "Z1", "Z2", "Z3", "Z4", "Z5"]);
  assert.equal(bandIndex(94, bands), 0);
  assert.equal(bandIndex(133, bands), 3); // a zone floor belongs to that zone
  assert.equal(bandIndex(132.9, bands), 2);
  assert.equal(bandIndex(200, bands), 5);
});

test("hrBands falls back to 10 bpm bands without zones", () => {
  const bands = hrBands(null, 118, 141);
  assert.deepEqual(bands.map((b) => [b.lo, b.hi]), [[110, 120], [120, 130], [130, 140], [140, 150]]);
});

test("clusterByBand groups in time within each band only", () => {
  const bands = hrBands({ floors: [95, 114, 133, 152, 171] }, 0, 0);
  const mixed = [
    { t: 1, hr: 120, pace: 6.0, distance: 10 },
    { t: 2, hr: 140, pace: 5.0, distance: 10 },
    { t: 3, hr: 121, pace: 5.8, distance: 10 },
    { t: 4, hr: 141, pace: 4.9, distance: 10 },
    { t: 5, hr: 122, pace: 5.6, distance: 10 },
  ];
  const perBand = clusterByBand(mixed, bands, 2);
  const z2 = perBand[2];
  const z3 = perBand[3];
  assert.deepEqual(z2.map((c) => c.n), [1, 2]);
  assert.deepEqual(z2[1].members.map((r) => r.t), [3, 5]);
  assert.deepEqual(z3.map((c) => c.n), [2]);
  assert.ok(perBand.every((band, i) => i === 2 || i === 3 || band.length === 0));
});

const at = (y, m, d, h = 7) => new Date(y, m - 1, d, h).getTime();

test("weekStart is Monday 00:00 local time", () => {
  assert.equal(weekStart(at(2026, 11, 19)), new Date(2026, 10, 16).getTime()); // Thu -> Mon 16.11.
  assert.equal(weekStart(at(2026, 11, 22, 23)), new Date(2026, 10, 16).getTime()); // Sun evening
  assert.equal(weekStart(at(2026, 11, 23, 0)), new Date(2026, 10, 23).getTime()); // Mon midnight
});

test("isoWeek handles year boundaries", () => {
  assert.deepEqual(isoWeek(at(2026, 11, 19)), { week: 47, year: 2026 });
  assert.deepEqual(isoWeek(at(2027, 1, 1)), { week: 53, year: 2026 });
  assert.deepEqual(isoWeek(at(2025, 12, 29)), { week: 1, year: 2026 });
});

test("weeklyVolume sums km per week and keeps empty weeks", () => {
  const weeks = weeklyVolume([
    { t: at(2026, 3, 24), distance: 10 }, // across the DST switch on 29.03.
    { t: at(2026, 3, 26), distance: 5.5 },
    { t: at(2026, 4, 9), distance: 12 },
  ]);
  assert.deepEqual(weeks.map((w) => [new Date(w.start).getDate(), w.km, w.runs]), [[23, 15.5, 2], [30, 0, 0], [6, 12, 1]]);
  assert.ok(weeks.every((w, i) => i === 0 || w.start === weeks[i - 1].end));
  assert.equal(new Date(weeks[1].start).getHours(), 0); // still midnight after DST
});

test("monthly volume covers every calendar month and sums km", () => {
  const { monthlyVolume } = require("../../app/static/cluster.js");
  const at = (y, m, d) => new Date(y, m, d, 12).getTime();
  const months = monthlyVolume([
    { t: at(2026, 0, 31), distance: 10 },
    { t: at(2026, 0, 2), distance: 5 },
    { t: at(2026, 2, 1), distance: 8 },
  ]);
  assert.equal(months.length, 3);
  assert.deepEqual(months.map((m) => m.km), [15, 0, 8]);
  assert.deepEqual(months.map((m) => m.runs), [2, 0, 1]);
  assert.equal(months[0].start, new Date(2026, 0, 1).getTime());
  assert.equal(months[2].end, new Date(2026, 3, 1).getTime());
});
