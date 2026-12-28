const test = require("node:test");
const assert = require("node:assert/strict");
const { clusterByTime, filterRuns, hrBands, hrSteps, groupZone, bandIndex, clusterByBand, weekStart, isoWeek, weeklyVolume } = require("../../app/static/cluster.js");

// Deliberately unsorted input; t = day index.
const runs = [3, 0, 6, 1, 5, 2, 4].map((t) => ({ t, pace: 6 - t * 0.1, hr: 130 + t, distance: 10 }));

test("group size 1 keeps every run, ordered by time", () => {
  const clusters = clusterByTime(runs, 1);
  assert.equal(clusters.length, 7);
  assert.deepEqual(clusters.map((c) => c.t), [0, 1, 2, 3, 4, 5, 6]);
});

test("groups consecutive runs, keeps the newest group full, merges a small remainder", () => {
  const clusters = clusterByTime(runs, 3);
  // 7 = 1 + 3 + 3: the lone oldest run would be a noisy point of its own, it joins the next block.
  assert.deepEqual(clusters.map((c) => c.n), [4, 3]);
  assert.deepEqual(clusters.map((c) => [c.tMin, c.tMax]), [[0, 3], [4, 6]]);
  const latest = clusters[1];
  assert.equal(latest.t, 5);
  assert.ok(Math.abs(latest.pace - 5.5) < 1e-9);
  // Time weighted: the slower run (longer time) pulls the mean slightly towards its HR.
  const w = [5.6, 5.5, 5.4];
  assert.ok(Math.abs(latest.hr - (134 * w[0] + 135 * w[1] + 136 * w[2]) / (w[0] + w[1] + w[2])) < 1e-9);
  assert.equal(latest.hrMin, 134);
  assert.equal(latest.hrMax, 136);
  assert.equal(latest.distance, 10);
  assert.equal(latest.totalDistance, 30);
});

test("a remainder of at least half a block stays a point of its own", () => {
  assert.deepEqual(clusterByTime(runs, 4).map((c) => c.n), [3, 4]);
  assert.deepEqual(clusterByTime(runs, 5).map((c) => c.n), [7]); // 2 < ceil(5/2) = 3 -> merged
});

test("pace is total time over total distance, HR time weighted", () => {
  const mixed = [
    { t: 1, pace: 6, hr: 140, distance: 20, duration: 120 },
    { t: 2, pace: 4, hr: 160, distance: 5, duration: 20 },
  ];
  const [c] = clusterByTime(mixed, 2);
  assert.ok(Math.abs(c.pace - 140 / 25) < 1e-9); // 5:36, not the plain mean 5:00
  assert.ok(Math.abs(c.hr - (140 * 120 + 160 * 20) / 140) < 1e-9);
});

test("speed is total distance over total time (bike)", () => {
  const rides = [
    { t: 1, pace: 30, hr: 140, distance: 60 }, // 2 h
    { t: 2, pace: 20, hr: 140, distance: 20 }, // 1 h
  ];
  const [c] = clusterByTime(rides, 2, { inverse: false });
  assert.ok(Math.abs(c.pace - 80 / 3) < 1e-9);
});

test("missing distances fall back to plain means", () => {
  const [c] = clusterByTime([{ t: 1, pace: 6, hr: 140, distance: 0 }, { t: 2, pace: 4, hr: 150, distance: 10 }], 2);
  assert.equal(c.pace, 5);
  assert.equal(c.hr, 145);
});

test("groups never span a training break", () => {
  const DAY = 86400000;
  // Every 2 days, then a 60 day break, then every 2 days again.
  const days = [0, 2, 4, 6, 8, 68, 70, 72];
  const rs = days.map((d) => ({ t: d * DAY, pace: 5, hr: 140, distance: 10 }));
  const clusters = clusterByTime(rs, 4);
  assert.deepEqual(clusters.map((c) => c.n), [5, 3]);
  assert.deepEqual(clusters.map((c) => c.gapBefore), [false, true]);
  assert.equal(clusters[0].tMax, 8 * DAY);
  // Every run on its own: no segments, no gaps.
  assert.ok(clusterByTime(rs, 1).every((c) => !c.gapBefore));
});

test("the break threshold follows the band's usual rhythm", () => {
  const DAY = 86400000;
  // A band trained every 14 days: a 30 day gap is normal there (3 x 14 = 42 days), no break.
  const rs = [0, 14, 28, 42, 72, 86].map((d) => ({ t: d * DAY, pace: 5, hr: 170, distance: 8 }));
  assert.ok(clusterByTime(rs, 3).every((c) => !c.gapBefore));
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
  assert.equal(bandIndex(NaN, bands), -1); // no HR: in no band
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

test("yearly volume covers every calendar year and sums km", () => {
  const { yearlyVolume } = require("../../app/static/cluster.js");
  const at = (y, m, d) => new Date(y, m, d, 12).getTime();
  const years = yearlyVolume([
    { t: at(2026, 11, 31), distance: 10 },
    { t: at(2024, 0, 1), distance: 5 },
    { t: at(2026, 0, 1), distance: 8 },
  ]);
  assert.equal(years.length, 3);
  assert.deepEqual(years.map((y) => y.km), [5, 0, 18]);
  assert.deepEqual(years.map((y) => y.runs), [1, 0, 2]);
  assert.equal(years[0].start, new Date(2024, 0, 1).getTime());
  assert.equal(years[2].end, new Date(2027, 0, 1).getTime());
  assert.deepEqual(yearlyVolume([]), []);
});

test("quarterly volume: calendar quarters, empty ones included", () => {
  const { quarterlyVolume } = require("../../app/static/cluster.js");
  const q = quarterlyVolume([
    { t: new Date(2025, 10, 20).getTime(), distance: 10 },
    { t: new Date(2026, 4, 2).getTime(), distance: 5 },
    { t: new Date(2026, 5, 30, 20).getTime(), distance: 7 },
  ]);
  assert.deepEqual(q.map((x) => [new Date(x.start).getMonth(), new Date(x.start).getFullYear(), x.km, x.runs]),
    [[9, 2025, 10, 1], [0, 2026, 0, 0], [3, 2026, 12, 2]]);
  assert.equal(q[2].end, new Date(2026, 6, 1).getTime());
  assert.deepEqual(quarterlyVolume([]), []);
});

test("volume blocks widen to a given span (sparse sources keep the strips under the whole plot)", () => {
  const { monthlyVolume, yearlyVolume } = require("../../app/static/cluster.js");
  const t = (y, m, d) => new Date(y, m, d, 12).getTime();
  const runs = [{ t: t(2024, 5, 10), distance: 2000 }];
  const months = monthlyVolume(runs, [t(2022, 1, 25), t(2024, 5, 10)]);
  assert.equal(new Date(months[0].start).getFullYear(), 2022);
  assert.equal(new Date(months[0].start).getMonth(), 1);
  assert.equal(months.at(-1).km, 2000);
  assert.equal(months.filter((m) => m.runs).length, 1);
  assert.equal(yearlyVolume([], [t(2022, 1, 1), t(2023, 1, 1)]).length, 2);
  assert.deepEqual(yearlyVolume([]), []);
});

test("HR steps: equal widths from multiples of the width, every HR in exactly one", () => {
  assert.deepEqual(hrSteps(5, 142, 151).map((b) => b.label), ["140–144", "145–149", "150–154"]);
  assert.deepEqual(hrSteps(1, 142, 143).map((b) => b.label), ["142", "143"]);
  for (const w of [1, 2, 3, 5, 8, 13, 21]) {
    const steps = hrSteps(w, 118, 187);
    for (let hr = 118; hr <= 187; hr += 0.5) assert.equal(steps.filter((b) => hr >= b.lo && hr < b.hi).length, 1, `${w}: ${hr}`);
  }
});

test("a group across two zones takes its mean's zone, or a shown one if that is hidden", () => {
  const zones = [{ lo: 0, hi: 140 }, { lo: 140, hi: 150 }, { lo: 150, hi: Infinity }];
  const c = { hr: 145, members: [{ hr: 138 }, { hr: 151 }] };
  assert.equal(groupZone(c, zones, () => false), 1);
  assert.equal(groupZone(c, zones, (z) => z === 1), 2); // 151 is closer to 145 than 138
});
