const { test } = require("node:test");
const assert = require("node:assert/strict");
const Weight = require("../../app/static/weight.js");

const DAY = 864e5;
const T0 = new Date(2026, 0, 5, 12).getTime(); // a Monday
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const row = (d, weight) => ({ t: T0 + d * DAY, weight });

test("trend: mean of the readings within 3 days on both sides, days without weight skipped", () => {
  const t = Weight.trend([row(4, 88), row(0, 90), row(1, null), row(2, 92), row(20, 80)]);
  assert.deepEqual(t.map((p) => (p[0] - T0) / DAY), [0, 2, 4, 20]);
  near(t[0][1], 91);
  near(t[1][1], 90);
  near(t[2][1], 90);
  near(t[3][1], 80);
  assert.deepEqual(Weight.trend([row(0, null)]), []);
});

test("weight of a run: between two readings, nothing across long gaps or far outside", () => {
  const p = [[T0, 90], [T0 + 10 * DAY, 88], [T0 + 60 * DAY, 80]];
  near(Weight.at(p, T0 + 5 * DAY), 89);
  assert.equal(Weight.at(p, T0 + 30 * DAY), null);
  near(Weight.at(p, T0 - 6 * DAY), 90);
  assert.equal(Weight.at(p, T0 - 8 * DAY), null);
  assert.equal(Weight.at(p, T0 + 68 * DAY), null);
  assert.equal(Weight.at([], T0), null);
});

test("range: visible readings, at least 4 kg high, all readings when none is visible", () => {
  const p = [[0, 90], [10, 89], [20, 80]];
  assert.deepEqual(Weight.range(p, [0, 10]), [87.5, 91.5]);
  assert.deepEqual(Weight.range(p, [0, 20]), [79, 91]);
  assert.deepEqual(Weight.range(p, [100, 200]), [79, 91]);
  assert.equal(Weight.range([], [0, 1]), null);
});

test("pairs and weeks: only runs in the HR band and window, one point per calendar week", () => {
  const points = [[T0, 90], [T0 + 14 * DAY, 88]];
  const run = (d, hr, pace) => ({ t: T0 + d * DAY, hr, pace });
  const runs = [run(8, 145, 5.8), run(1, 140, 6), run(2, 149, 6.2), run(3, 150, 5), run(40, 145, 5)];
  const list = Weight.pairs(runs, points, { lo: 140, hi: 150 }, [T0, T0 + 30 * DAY]);
  assert.deepEqual(list.map((r) => r.pace), [6, 6.2, 5.8]);
  const w = Weight.weeks(list);
  assert.deepEqual(w.map((x) => x.n), [2, 1]);
  near(w[0].pace, 6.1);
  assert.deepEqual(Weight.pairs(runs, points, null, [T0, T0 + 30 * DAY]), []);
});

test("correlation: 1 on a line, null without spread or with too few weeks", () => {
  near(Weight.correlation([{ kg: 90, pace: 6 }, { kg: 88, pace: 5.8 }, { kg: 86, pace: 5.6 }]), 1);
  assert.equal(Weight.correlation([{ kg: 90, pace: 6 }, { kg: 88, pace: 5.8 }]), null);
  assert.equal(Weight.correlation([{ kg: 90, pace: 6 }, { kg: 90, pace: 5.8 }, { kg: 90, pace: 5 }]), null);
});

test("split: weight and rest add up to the change, lighter is faster, small changes are not sure", () => {
  const list = Array.from({ length: 9 }, (_, i) => ({ t: i, pace: i < 3 ? 6 : 5.7, kg: i < 3 ? 100 : 95 }));
  const s = Weight.split(list);
  assert.equal(s.n, 3);
  near(s.total, -0.3);
  near(s.weight[1], -0.3); // 5 % lighter, 1 : 1
  assert.ok(s.weight[0] < 0 && s.weight[0] > s.weight[1]);
  s.weight.forEach((w, i) => near(w + s.rest[i], s.total));
  assert.equal(s.sure, true);
  const noisy = Weight.split(list.map((r, i) => ({ ...r, pace: 6 + (i % 3) * 0.5 })));
  assert.equal(noisy.sure, false);
  assert.equal(Weight.split(list.slice(0, 8)), null);
});

test("paceAt: goal weight, both ends of the range", () => {
  const [small, large] = Weight.paceAt(6, 92, 87.4);
  near(large, 5.7);
  assert.ok(small > large && small < 6);
});
