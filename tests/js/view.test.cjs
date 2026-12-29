const test = require("node:test");
const assert = require("node:assert/strict");
const { LEVELS, normalizeAnalysis, nearestLevel, panWindow, zoomWindow, normalizeHr, encodeView, decodeView } = require("../../app/static/view.js");

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const nearPair = (a, b) => { near(a[0], b[0]); near(a[1], b[1]); };
const bounds = { t: [0, 1000], pace: [4, 8], hr: [120, 180] };

test("ten cluster levels, old values snap to the nearest one", () => {
  assert.deepEqual(LEVELS, [1, 2, 3, 4, 5, 6, 8, 10, 15, 20]);
  assert.equal(nearestLevel(7), 6); // tie -> smaller
  assert.equal(nearestLevel(9), 8);
  assert.equal(nearestLevel(13), 15);
  assert.equal(nearestLevel(50), 20);
  assert.equal(nearestLevel(0), 1);
  assert.equal(nearestLevel("x"), 1);
});

test("panning keeps the width and stops at the edges", () => {
  nearPair(panWindow([20, 40], 10), [30, 50]);
  nearPair(panWindow([20, 40], -50), [0, 20]);
  nearPair(panWindow([70, 90], 30), [80, 100]);
});

test("zooming keeps the anchor under the cursor and respects the minimum span", () => {
  // anchor in the middle: 30 +- 10 -> 30 +- 5
  nearPair(zoomWindow([20, 40], 0.5, 0.5, 1), [25, 35]);
  // anchor at the left edge stays put
  nearPair(zoomWindow([20, 40], 2, 0, 1), [20, 60]);
  // minimum span
  nearPair(zoomWindow([20, 40], 0.01, 0.5, 5), [27.5, 32.5]);
  // zoom out beyond the full range
  nearPair(zoomWindow([20, 40], 100, 0.5, 1), [0, 100]);
  // pushed back inside when growing over an edge
  nearPair(zoomWindow([80, 100], 2, 1, 1), [60, 100]);
});

test("y anchor maps grid top to window start (inverted pace axis)", () => {
  // Cursor at the top (anchor 0) keeps the fast end fixed while zooming in.
  nearPair(zoomWindow([10, 50], 0.5, 0, 1), [10, 30]);
  // Positive scroll delta moves toward slower pace (higher percent).
  assert.ok(panWindow([10, 50], 5)[0] > 10);
});

test("a full-range HR selection means no filter", () => {
  assert.equal(normalizeHr(null, bounds.hr), null);
  assert.equal(normalizeHr([120, 180], bounds.hr), null);
  assert.equal(normalizeHr([120.3, 179.8], bounds.hr), null);
  assert.deepEqual(normalizeHr([130, 180], bounds.hr), [130, 180]);
  assert.equal(normalizeHr([150, 150], bounds.hr), null);
});

test("view round-trips through storage", () => {
  const view = { xPct: [20, 60], yPct: [10, 90], hrRange: [130, 160], group: 8, hiddenBands: new Set(["z1"]) };
  const back = decodeView(JSON.stringify(encodeView(view, bounds)), bounds);
  nearPair(back.xPct, [20, 60]);
  nearPair(back.yPct, [10, 90]);
  nearPair(back.hrRange, [130, 160]);
  assert.equal(back.group, 8);
  assert.deepEqual(back.hiddenBands, ["z1"]);
});

test("windows at an edge stay pinned when new data widens the bounds", () => {
  const view = { xPct: [50, 100], yPct: [0, 100], hrRange: [150, 180], group: 1, hiddenBands: [] };
  const stored = encodeView(view, bounds);
  const wider = { t: [0, 2000], pace: [3.5, 9], hr: [110, 190] };
  const back = decodeView(stored, wider);
  // left edge stays at t=500, right edge follows the newest run
  nearPair(back.xPct, [25, 100]);
  nearPair(back.yPct, [0, 100]);
  // upper HR end was at the bound -> follows the new maximum
  nearPair(back.hrRange, [150, 190]);
});

test("a full HR range is stored as no filter", () => {
  const stored = encodeView({ xPct: [0, 100], yPct: [0, 100], hrRange: [120, 180], group: 1 }, bounds);
  assert.equal(stored.hr, null);
});

test("broken or foreign data gives the default view", () => {
  assert.equal(decodeView("{not json", bounds), null);
  assert.equal(decodeView(JSON.stringify({ v: 99 }), bounds), null);
  assert.equal(decodeView(null, bounds), null);
  const back = decodeView({ v: 1, x: { lo: "a", hi: 3 }, y: { lo: 900, hi: 100 }, group: 7, hidden: [1, "z2"] }, bounds);
  assert.deepEqual(back.xPct, [0, 100]);
  assert.deepEqual(back.yPct, [0, 100]);
  assert.equal(back.hrRange, null);
  assert.equal(back.group, 6);
  assert.deepEqual(back.hiddenBands, ["z2"]);
});

test("y window is kept per sport; old views open as the run view", () => {
  const bounds = { t: [0, 1000], pace: [4, 8], hr: [100, 180] };
  const bike = { lo: 20, hi: 30, pinLo: false, pinHi: true };
  const stored = encodeView({ sport: "swim", xPct: [10, 90], yPct: [25, 75], hrRange: null, group: 2, yWindows: { bike, swim: { lo: 0, hi: 1 } } }, bounds);
  assert.equal(stored.sport, "swim");
  assert.deepEqual(stored.ys.bike, bike);
  assert.deepEqual(stored.ys.swim, stored.y); // the current sport's window wins over the stale one
  const back = decodeView(JSON.stringify(stored), bounds);
  assert.equal(back.sport, "swim");
  assert.deepEqual(back.yWindows.bike, bike);
  assert.deepEqual(back.yPct.map(Math.round), [25, 75]);
  const old = decodeView({ v: 1, x: { lo: 0, hi: 1000 }, y: { lo: 5, hi: 6 }, group: 1 }, bounds);
  assert.equal(old.sport, "run");
  assert.deepEqual(old.yWindows.run, { lo: 5, hi: 6, pinLo: false, pinHi: false });
});

test("triathlon view: kept as a sport, with the zones filtered out", () => {
  const bounds = { t: [0, 1000], pace: [4, 8], hr: [100, 190] };
  const view = { sport: "tri", xPct: [10, 90], yPct: [0, 100], hrRange: null, group: 1, hiddenBands: [], yWindows: {}, zonesOff: new Set([0, 5]) };
  const back = decodeView(JSON.stringify(encodeView(view, bounds)), bounds);
  assert.equal(back.sport, "tri");
  assert.deepEqual(back.zonesOff, [0, 5]);
  assert.deepEqual(back.xPct, [10, 90]);
  assert.deepEqual(decodeView(JSON.stringify(Object.assign(encodeView(view, bounds), { zonesOff: [9, "x", 2] })), bounds).zonesOff, [2]);
});

test("analysis buttons: lines on and per zone by default, stored choices survive, bad widths fall back", () => {
  assert.deepEqual(normalizeAnalysis(null), { lines: true, hr: false, hrWidth: 5, trend: false, weight: false });
  assert.deepEqual(normalizeAnalysis({ trend: true }), { lines: true, hr: false, hrWidth: 5, trend: true, weight: false });
  assert.deepEqual(normalizeAnalysis({ lines: false, hr: true, hrWidth: 21 }), { lines: false, hr: true, hrWidth: 21, trend: false, weight: false });
  assert.equal(normalizeAnalysis({ hrWidth: 7 }).hrWidth, 5);
  assert.equal(normalizeAnalysis({ weight: true }).weight, true);
});
