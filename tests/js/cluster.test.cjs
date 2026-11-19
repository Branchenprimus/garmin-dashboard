const test = require("node:test");
const assert = require("node:assert/strict");
const { clusterByHr, filterWindow } = require("../../app/static/cluster.js");

const runs = [150, 120, 140, 130, 160, 125, 145].map((hr, i) => ({ t: i * 1000, hr, distance: 10 }));

test("group size 1 keeps every run as its own point", () => {
  const clusters = clusterByHr(runs, 1);
  assert.equal(clusters.length, runs.length);
  assert.deepEqual(clusters.map((c) => c.hr), [120, 125, 130, 140, 145, 150, 160]);
});

test("group size 2 merges neighbours by heart rate", () => {
  const clusters = clusterByHr(runs, 2);
  assert.deepEqual(clusters.map((c) => c.n), [2, 2, 2, 1]);
  assert.equal(clusters[0].hr, 122.5);
  assert.equal(clusters[0].hrMin, 120);
  assert.equal(clusters[0].hrMax, 125);
});

test("group size 3 merges three runs", () => {
  assert.deepEqual(clusterByHr(runs, 3).map((c) => c.n), [3, 3, 1]);
});

test("filterWindow keeps runs inside both windows", () => {
  const visible = filterWindow(runs, 1000, 5000, 125, 150);
  assert.deepEqual(visible.map((r) => r.hr), [120, 140, 130, 160, 125].filter((hr) => hr >= 125 && hr <= 150));
});
