const test = require("node:test");
const assert = require("node:assert/strict");
const B = require("../../app/static/body.js");
const M = require("../../app/static/metrics.js");
const T = require("../../app/static/trends.js");

test("parse: one row per day at noon, values checked, later entries fill gaps", () => {
  const rows = B.parse({ days: [
    { date: "2026-12-02", kcal: 2400, protein_g: 150 },
    { date: "2026-12-01", weight_kg: 92.4, body_fat_pct: "20,5" },
    { date: "2026-12-02", weight_kg: 92.1 },
    { date: "2026-12-03", weight_kg: 5000 }, // implausible: dropped, nothing else -> no row
    { date: "kaputt", kcal: 2000 },
  ] });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, "body-2026-12-01");
  assert.equal(new Date(rows[0].t).getHours(), 12);
  assert.equal(rows[0].bodyFat, 20.5);
  assert.equal(rows[1].weight, 92.1);
  assert.equal(rows[1].pace, 92.1);
  assert.equal(rows[1].kcal, 2400);
  assert.equal(rows[1].sport, "body");
  // A day with only kcal has no weight ("speed") but a kcal value.
  const [k] = B.parse([{ date: "2026-12-05", kcal: 1800 }]);
  assert.equal(M.value(k, "speed"), null);
  assert.equal(M.value(k, "kcal"), 1800);
});

test("source: https or a home address, token required, no credentials in the URL", () => {
  assert.deepEqual(B.normalizeSource({ url: " https://health.example.org/health/data ", token: " t " }), { url: "https://health.example.org/health/data", token: "t" });
  assert.ok(B.normalizeSource({ url: "http://192.168.178.38:8790/health/data", token: "t" }));
  assert.equal(B.normalizeSource({ url: "http://evil.example/x", token: "t" }), null);
  assert.equal(B.normalizeSource({ url: "https://u:p@health.example.org/", token: "t" }), null);
  assert.equal(B.normalizeSource({ url: "https://health.example.org/", token: "" }), null);
  assert.equal(B.normalizeSource(null), null);
});

test("body metrics: buttons, weight is the tab's own metric, plain means in clusters", () => {
  for (const k of M.list("body")) assert.ok(M.button(k, "body").icon, k);
  assert.equal(M.button("speed", "body").label, "Gewicht");
  assert.equal(M.weight("speed", "body"), "mean");
  assert.equal(M.weight("speed", "run"), null);
});

test("Entwicklung for the body tab: weight and food figures from the days", () => {
  const rows = B.parse(B.demo(new Date(2026, 11, 18, 12).getTime(), 120));
  const now = new Date(2026, 11, 18, 18).getTime();
  const res = T.compute({ runs: rows, window: [now - 28 * 864e5, now], sport: "body", inverse: false, now, compare: "prev" });
  const figs = new Map(res.groups.flatMap((g) => g.figures.map((f) => [f.key, f])));
  const inWin = rows.filter((r) => r.t >= now - 28 * 864e5 && r.weight != null);
  assert.ok(figs.has("weightAvg") && figs.has("kcalAvg") && figs.has("logDays"));
  const mean = inWin.reduce((a, r) => a + r.weight, 0) / inWin.length;
  assert.ok(Math.abs(figs.get("weightAvg").value - mean) < 0.05);
  assert.equal(figs.get("weightAvg").better, "down");
  assert.ok(figs.get("weighDays").value > 0 && figs.get("weighDays").value <= 100);
});
