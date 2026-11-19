const test = require("node:test");
const assert = require("node:assert/strict");
const { clusterByTime, filterRuns, hrBands, bandIndex, clusterByBand } = require("../../app/static/cluster.js");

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
