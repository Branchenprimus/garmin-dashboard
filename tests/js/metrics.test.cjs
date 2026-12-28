const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../../app/static/metrics.js");
const { clusterByTime } = require("../../app/static/cluster.js");
const { parseRuns, computeBounds } = require("../../app/static/calc.js");
const { airMissing, mergeRuns, needsFullSync, emptyData, normalizeData, FIELDS } = require("../../app/static/local.js");

const RUN = { label: "Laufen", one: "Lauf", many: "Läufe", metric: "Pace", unit: "min/km", inverse: true, fmt: String, axisFmt: String, step: 0.25, pad: 0.1, slowPad: 0.75, minSpan: 0.25, weekRef: 5 };

test("the sport's own metric comes first; every listed metric has a button and an icon", () => {
  for (const sport of ["run", "bike", "swim", "tri"]) {
    const keys = M.list(sport);
    assert.equal(keys[0], "speed");
    for (const k of keys) {
      const b = M.button(k, sport);
      assert.ok(b.label && b.short && b.icon, `${sport}/${k}`);
    }
  }
  assert.equal(M.button("speed", "run").label, "Pace");
  assert.equal(M.button("speed", "bike").label, "Tempo");
  assert.ok(M.list("run").includes("pc") && !M.list("bike").includes("pc"));
});

test("click picks one metric, Shift adds or removes (bar order, last one stays, at most four)", () => {
  assert.deepEqual(M.select(["speed", "hr"], "temp", false, "run"), ["temp"]);
  assert.deepEqual(M.select(["temp"], "speed", true, "run"), ["speed", "temp"]);
  assert.deepEqual(M.select(["speed", "temp"], "speed", true, "run"), ["temp"]);
  assert.deepEqual(M.select(["temp"], "temp", true, "run"), ["temp"]);
  assert.deepEqual(M.select(["speed", "hr", "stride", "cadence"], "temp", true, "run"), ["speed", "hr", "stride", "cadence"]);
  assert.deepEqual(M.select(["speed"], "swolf", true, "run"), ["speed"]); // not a running metric
});

test("saved selections are cleaned per sport; triathlon keeps one metric", () => {
  assert.deepEqual(M.normalize(["hr", "bogus", "speed"], "run"), ["speed", "hr"]);
  assert.deepEqual(M.normalize(null, "bike"), ["speed"]);
  assert.deepEqual(M.normalize(["stride"], "bike"), ["speed"]);
  assert.deepEqual(M.normalize(["hr", "temp"], "tri"), ["hr"]);
});

test("info keeps the sport's names and swaps axis, unit and direction", () => {
  assert.equal(M.info("speed", "run", RUN), RUN);
  const gct = M.info("gct", "run", RUN);
  assert.equal(gct.many, "Läufe");
  assert.equal(gct.unit, "ms");
  assert.equal(gct.inverse, true);
  assert.equal(M.info("cadence", "bike", RUN).unit, "rpm");
  assert.equal(M.info("hr", "run", RUN).inverse, false);
  assert.equal(M.fmtDuration(95), "1:35");
  assert.equal(M.DEFS.pc.fmt(2.5), "+2,5");
  assert.equal(M.DEFS.pc.fmt(-3), "−3,0");
});

test("withValue copies activities with the metric as pace and skips missing values", () => {
  const runs = [{ id: "a", t: 1, pace: 5, hr: 140, temp: 0 }, { id: "b", t: 2, pace: 6, hr: 150, temp: null }];
  const out = M.withValue(runs, "temp", "temp");
  assert.equal(out.length, 1);
  assert.equal(out[0].pace, 0); // 0 °C is a value
  assert.equal(out[0].base, runs[0]);
  assert.equal(out[0].lane, "temp");
  assert.equal(runs[0].pace, 5); // originals untouched
  assert.deepEqual(M.counts(runs, "run").temp, 1);
  assert.deepEqual(M.counts(runs, "run").speed, 2);
});

test("clusters of other metrics: by time or plain mean, not the pace weighting", () => {
  const rs = [{ t: 0, pace: 100, hr: 140, distance: 10, duration: 30 }, { t: 1, pace: 200, hr: 150, distance: 5, duration: 90 }];
  assert.equal(clusterByTime(rs, 2, { inverse: false, weight: "time" })[0].pace, 175);
  assert.equal(clusterByTime(rs, 2, { inverse: false, weight: "mean" })[0].pace, 150);
  assert.equal(clusterByTime(rs, 2, { inverse: false, weight: "mean" })[0].hr, 147.5); // HR still by time
});

test("parseRuns reads temperature, ground contact and Leistungszustand", () => {
  const sports = { run: { one: "Lauf" } };
  const [r] = parseRuns({ runs: [{ id: "1", sport: "run", start: "2026-11-10T07:00:00", avg_hr: 140, pace_min_km: 5.5, temp_min: -1, temp_max: 7, air: 3, gct_ms: 250, pc: 2.5, pc_end: -1 }] }, sports, true);
  assert.equal(r.temp, 3);
  assert.equal(r.gct, 250);
  assert.equal(r.pc, 2.5);
  assert.equal(r.pcEnd, -1);
  const [n] = parseRuns({ runs: [{ id: "2", sport: "run", start: "2026-11-10T07:00:00", avg_hr: 140, pace_min_km: 5.5 }] }, sports, true);
  assert.equal(n.temp, null);
  assert.equal(n.pc, null);
});

test("bounds of a metric lane come from its values", () => {
  const rs = M.withValue([{ t: 0, pace: 5, hr: 140, gct: 240 }, { t: 1e9, pace: 6, hr: 150, gct: 260 }], "gct", "gct");
  const b = computeBounds(rs, rs, M.info("gct", "run", RUN));
  assert.ok(b.pace[0] <= 240 && b.pace[1] >= 260);
});

test("a full sync keeps the Leistungszustand fetched before", () => {
  const old = [{ id: "1", start: "2026-11-10", pc: 2, pc_end: 1 }, { id: "2", start: "2026-11-11", pc_none: true }];
  const merged = mergeRuns(old, [{ id: "1", start: "2026-11-10" }, { id: "2", start: "2026-11-11" }, { id: "3", start: "2026-11-12" }], true);
  assert.deepEqual(merged.map((r) => [r.id, r.pc, r.pc_none]), [["1", 2, undefined], ["2", undefined, true], ["3", undefined, undefined]]);
});

test("trend units: points for scores, minutes for duration; no percent for temperature and Leistungszustand", () => {
  assert.equal(M.info("pc", "run", RUN).trendUnit, "Pkt.");
  assert.equal(M.info("pc", "run", RUN).relative, false);
  assert.equal(M.info("temp", "run", RUN).relative, false);
  assert.equal(M.info("duration", "run", RUN).trendUnit, "min");
  assert.equal(M.info("power", "run", RUN).relative, true);
});

test("stores from before temperature and ground contact get one full sync", () => {
  assert.equal(needsFullSync(emptyData()), true); // never synced
  assert.equal(needsFullSync({ complete: true }), true); // synced before the new fields
  assert.equal(needsFullSync(normalizeData(Object.assign(emptyData(), { complete: true }))), true); // as read back from storage
  assert.equal(needsFullSync({ complete: true, fields: FIELDS }), false);
});

test("temperature: weather data for runs and rides, the watch only in open water; shown in whole degrees", () => {
  const sports = { run: { one: "Lauf" }, swim: { one: "Schwimmen" } };
  const base = { start: "2026-11-10T07:00:00", avg_hr: 140, pace_min_km: 5.5, pace_min_100m: 2, temp_min: 20, temp_max: 24 };
  const [run, swim, cold] = parseRuns({ runs: [{ id: "1", sport: "run", ...base }, { id: "2", sport: "swim", ...base }, { id: "3", sport: "run", ...base, air: 0 }] }, sports, true);
  assert.equal(run.temp, null);
  assert.equal(swim.temp, 22);
  assert.equal(cold.temp, 0);
  assert.equal(M.info("temp", "run", RUN).fmt(12.6), "13");
});

test("missing air temperatures: one place at a time, the newest activity's first; full syncs keep them", () => {
  const run = (id, day, place, more) => ({ id, start: `2026-11-${day}T07:00:00`, place, ...more });
  const runs = [run("1", "01", [50.9, 7]), run("2", "02", [48.1, 11.6]), run("3", "03", [50.9, 7]), run("4", "04", undefined), run("5", "05", [48.1, 11.6], { air: 0 })];
  assert.deepEqual(airMissing(runs, new Set(), 50).map((r) => r.id), ["3", "1"]);
  assert.deepEqual(airMissing(runs, new Set(), 1).map((r) => r.id), ["3"]);
  assert.deepEqual(airMissing(runs, new Set(["1", "3"]), 50).map((r) => r.id), ["2"]);
  assert.deepEqual(airMissing(runs, new Set(["1", "2", "3"]), 50), []);
  assert.equal(mergeRuns(runs, [run("5", "05", [48.1, 11.6])], true)[0].air, 0);
});
