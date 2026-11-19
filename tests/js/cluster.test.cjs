const test = require("node:test");
const assert = require("node:assert/strict");
const { clusterByTime, filterRuns } = require("../../app/static/cluster.js");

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
