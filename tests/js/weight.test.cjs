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
  near(w[1].smooth, 6); // all three runs lie within three weeks
  assert.deepEqual(Weight.pairs(runs, points, null, [T0, T0 + 30 * DAY]), []);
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

test("summary: says how much the weight explains, in every direction", () => {
  const side = (pace, kg) => ({ pace, kg });
  const make = (p0, p1, k0, k1, sure = true) => {
    const weight = Weight.paceAt(p0, k0, k1).map((p) => p - p0);
    return { first: side(p0, k0), last: side(p1, k1), total: p1 - p0, weight, sure };
  };
  const text = (...a) => Weight.summary(make(...a)).join(" ").replace(/\u00a0/g, " ");
  assert.equal(text(8.65, 7.2333, 94.1, 92.1), "85 s/km schneller bei gleichem Puls. Davon kommen rechnerisch nur 7 bis 11 s von 2,0 kg weniger Gewicht. Der Rest kommt von Training und anderem.");
  assert.match(text(6, 5.75, 100, 95), /ganz erklären/);
  assert.match(text(6, 5.95, 100, 90), /^3 s\/km schneller.*Das passt zu 10,0 kg weniger Gewicht/);
  assert.match(text(6, 5.5, 90, 92), /^30 s\/km schneller.*obwohl 2,0 kg mehr Gewicht .* langsamer gemacht hätten/);
  assert.match(text(6, 6.5, 92, 90), /^30 s\/km langsamer.*obwohl 2,0 kg weniger Gewicht .* schneller gemacht hätten/);
  assert.match(text(6, 5.5, 92, 92.2), /fast gleich und erklärt davon nichts/);
  assert.match(text(6, 5.98, 97, 93, false), /^Keine klare Veränderung.*4,0 kg weniger Gewicht hätten/);
  assert.match(text(6, 5.5, 100, 95), /Davon kommen rechnerisch 11 bis 18 s/);
});

test("weightOnly: starts at the first third's pace, lighter is faster", () => {
  const s = { first: { pace: 6, kg: 95 } };
  near(Weight.weightOnly(s, 95), 6);
  assert.ok(Weight.weightOnly(s, 90) < 6);
});
