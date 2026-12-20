const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../../app/static/prognose.js");

const DAY = 864e5;
const T0 = Date.parse("2026-01-05T08:00:00");
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} ${a} vs ${b}`);

// Daniels' published table: VDOT 50 -> 5k 19:57, marathon 3:10:49 (within a few seconds).
test("Daniels: times for a VDOT match the tables", () => {
  near(P.timeForVdot(5, 50), 19 + 57 / 60, 0.1, "5k");
  near(P.timeForVdot(42.195, 50), 190 + 49 / 60, 1, "marathon");
  assert.ok(P.timeForVdot(10, 40) > P.timeForVdot(10, 45));
});

test("VDOT of a run uses the HR reserve and skips unsuited runs", () => {
  const easy = P.vdotOfRun({ gapPace: 6.5, hr: 140, duration: 50, distance: 7.7 }, 190, 55);
  const tempo = P.vdotOfRun({ gapPace: 6, hr: 150, duration: 50, distance: 8.3 }, 190, 55);
  near(easy, tempo, 1.5, "same fitness, different effort");
  assert.equal(P.vdotOfRun({ gapPace: 6, hr: 150, duration: 10, distance: 1.6 }, 190), null); // too short
  assert.equal(P.vdotOfRun({ gapPace: 8, hr: 100, duration: 50, distance: 6 }, 190), null); // too easy
});

test("Tanda: more weekly km and faster training -> faster marathon", () => {
  assert.ok(P.tandaMarathon(60, 330) < P.tandaMarathon(30, 330));
  assert.ok(P.tandaMarathon(40, 300) < P.tandaMarathon(40, 360));
  assert.equal(P.tandaMarathon(5, 330), null);
});

test("physics: more power and less mass -> faster", () => {
  const v = P.speedForPower(200, 85);
  assert.ok(v > 30 && v < 36, String(v));
  assert.ok(P.speedForPower(250, 85) > v && P.speedForPower(200, 70) > v);
});

test("calibration shrinks towards no correction with few races", () => {
  const none = P.calibrate([], 0.05);
  assert.equal(none.factor, 1);
  near(none.spread, 0.05, 1e-9);
  const one = P.calibrate([0.1], 0.05);
  near(Math.log(one.factor), 0.1 / 3, 1e-9, "n/(n+2) of the error");
  const many = P.calibrate(Array(20).fill(0.1), 0.05);
  assert.ok(Math.log(many.factor) > 0.09);
  assert.ok(many.spread < none.spread);
});

test("race detection: Garmin's race flag or a race name at high HR", () => {
  assert.ok(P.isRace({ race: true, name: "x", hr: 120 }, 190));
  assert.ok(P.isRace({ name: "Stadtlauf Köln", hr: 170 }, 190));
  assert.ok(!P.isRace({ name: "Stadtlauf Köln", hr: 130 }, 190));
  assert.ok(!P.isRace({ name: "Marathon Training locker", hr: 170 }, 190));
});

// A runner with steady fitness: 6:00/km at 150 bpm, 4 runs a week for 12 weeks, and a 10 km race.
function runner(raceMinutes) {
  const runs = [];
  for (let d = 0; d < 84; d += 2) runs.push({ id: `r${d}`, sport: "run", t: T0 + d * DAY, hr: 150, gapPace: 6, realPace: 6, pace: 6, distance: 10, duration: 60, name: "Lauf" });
  runs.push({ id: "race", sport: "run", t: T0 + 85 * DAY, hr: 175, gapPace: raceMinutes / 10, realPace: raceMinutes / 10, pace: raceMinutes / 10, distance: 10, duration: raceMinutes, name: "Stadtlauf 10 km", race: true });
  return runs;
}

test("own model: series over time, calibrated by the person's race, band narrows", () => {
  const now = T0 + 100 * DAY;
  const base = P.compute({ runs: runner(52).slice(0, -1), maxHr: { run: 190 }, restHr: 55, source: "own", now });
  const pts = base.events["10k"].points;
  assert.ok(pts.length > 5);
  const raw = pts[pts.length - 1].real;
  // The race is 10 % slower than predicted: later predictions move towards it (1/3 of the error).
  const slow = P.compute({ runs: runner(raw * 1.1), maxHr: { run: 190 }, restHr: 55, source: "own", now });
  const after = slow.events["10k"].points.at(-1);
  near(after.real / raw, Math.exp(Math.log(1.1) / 3), 0.01, "calibrated");
  assert.equal(after.n, 1);
  assert.equal(slow.events["10k"].races.length, 1);
  assert.ok(after.opt < after.real && after.pess > after.real);
  // Before the race nothing is calibrated yet.
  const early = slow.events["10k"].points.find((p) => p.t < T0 + 85 * DAY);
  assert.equal(early.n, 0);
});

test("Garmin source: run predictions from Garmin, own line alongside, fallback without", () => {
  const now = T0 + 100 * DAY;
  const garmin = [{ date: "2026-04-01", "5k": 1480, "10k": 3191, hm: 7265, m: 16155 }];
  const res = P.compute({ runs: runner(52), maxHr: { run: 190 }, source: "garmin", garmin, now });
  const last = res.events["10k"].points.at(-1);
  assert.equal(last.src, "garmin");
  near(last.real, 3191 / 60, 1e-9);
  assert.ok(res.events["10k"].own.length > 0);
  const without = P.compute({ runs: runner(52), maxHr: { run: 190 }, source: "garmin", garmin: [], now });
  assert.equal(without.events["10k"].points.at(-1).src, "own");
});

test("triathlon: legs plus transitions, calibrated per leg by multisport races", () => {
  const runs = runner(50).slice(0, -1);
  for (let d = 0; d < 84; d += 3) {
    runs.push({ id: `b${d}`, sport: "bike", t: T0 + d * DAY + 3600e3, hr: 140, pace: 30, distance: 60, duration: 120, power: 200, name: "Rad" });
    runs.push({ id: `s${d}`, sport: "swim", t: T0 + d * DAY + 7200e3, hr: 130, pace: 2, distance: 2, duration: 40, name: "Becken" });
  }
  const now = T0 + 100 * DAY;
  const res = P.compute({ runs, maxHr: { run: 190, bike: 185, swim: 180 }, source: "own", now });
  const p = res.events.t703.points.at(-1);
  near(p.real, p.parts.swim + p.parts.bike + p.parts.run + p.transitions, 1e-9);
  assert.equal(p.transitions, 7);
  // A 70.3 whose run was much slower than expected: the run leg factor rises, swim and bike stay.
  const race = "m1";
  const t = T0 + 90 * DAY;
  const withRace = runs.concat([
    { id: "x1", sport: "swim", t, hr: 150, pace: 2.1, distance: 1.9, duration: 40, multi: race, name: "Triathlon 70.3" },
    { id: "x2", sport: "bike", t: t + 3e6, hr: 150, pace: 30, distance: 90, duration: 180, multi: race, name: "Triathlon 70.3" },
    { id: "x3", sport: "run", t: t + 14e6, hr: 160, pace: 7.5, gapPace: 7.5, realPace: 7.5, distance: 21.1, duration: 158, multi: race, name: "Triathlon 70.3" },
  ]);
  const cal = P.compute({ runs: withRace, maxHr: { run: 190, bike: 185, swim: 180 }, source: "own", now });
  const q = cal.events.t703.points.at(-1);
  assert.ok(q.parts.run > p.parts.run);
  assert.equal(cal.events.t703.races.length, 1);
});

test("time texts", () => {
  assert.equal(P.timeText(50.7), "50:42");
  assert.equal(P.timeText(125.25), "2:05:15");
  assert.equal(P.deltaText(-1.5), "−1:30");
});
