const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../../app/static/local.js");

test("zones from max HR follow Garmin's %HRmax floors", () => {
  assert.deepEqual(L.zonesFromMax(190), { method: "HR_MAX", floors: [95, 114, 133, 152, 171], max: 190 });
  assert.deepEqual(L.zonesFromMax("185").floors, [93, 111, 130, 148, 167]);
  assert.equal(L.zonesFromMax(90), null);
  assert.equal(L.zonesFromMax(260), null);
  assert.equal(L.zonesFromMax(""), null);
});

test("settings are validated with sensible defaults", () => {
  assert.deepEqual(L.normalizeSettings(null), { autoSync: true, intervalMin: 30, garminZones: true, maxHr: null, gap: true, units: { week: true, month: true, quarter: true, year: true }, timeline: true, gridLines: false, gridLinesV: false, prognose: "garmin", goalWeight: null });
  assert.equal(L.normalizeSettings({ prognose: "own" }).prognose, "own");
  assert.equal(L.normalizeSettings({ prognose: "x" }).prognose, "garmin");
  assert.deepEqual(
    L.normalizeSettings({ autoSync: false, intervalMin: 60, garminZones: false, maxHr: 188 }),
    { autoSync: false, intervalMin: 60, garminZones: false, maxHr: 188, gap: true, units: { week: true, month: true, quarter: true, year: true }, timeline: true, gridLines: false, gridLinesV: false, prognose: "garmin", goalWeight: null },
  );
  assert.equal(L.normalizeSettings({ intervalMin: 7 }).intervalMin, 30);
  assert.equal(L.normalizeSettings({ autoSync: "yes" }).autoSync, true);
});

test("effective zones: Garmin's when on, from max HR when off", () => {
  const garmin = { floors: [1, 2, 3, 4, 5] };
  assert.equal(L.effectiveZones({ garminZones: true, maxHr: 190 }, garmin), garmin);
  assert.equal(L.effectiveZones({ garminZones: true }, null), null);
  assert.deepEqual(L.effectiveZones({ garminZones: false, maxHr: 190 }, garmin).floors, [95, 114, 133, 152, 171]);
  assert.equal(L.effectiveZones({ garminZones: false, maxHr: null }, garmin), null);
});

test("incremental merge updates by id, full sync replaces", () => {
  const old = [{ id: "1", start: "2026-11-01T07:00:00", name: "a" }, { id: "2", start: "2026-11-03T07:00:00", name: "b" }];
  const inc = [{ id: "2", start: "2026-11-03T07:00:00", name: "b2" }, { id: "3", start: "2026-11-02T07:00:00", name: "c" }];
  assert.deepEqual(L.mergeRuns(old, inc, false).map((r) => [r.id, r.name]), [["1", "a"], ["3", "c"], ["2", "b2"]]);
  assert.deepEqual(L.mergeRuns(old, inc, true).map((r) => r.id), ["3", "2"]);
  assert.deepEqual(L.mergeRuns(old, [{ bad: true }], false).length, 2);
});

test("incremental sync starts three days before the newest run", () => {
  assert.equal(L.syncSince([]), null);
  assert.equal(L.syncSince([{ id: "1", start: "2026-11-10T07:00:00" }, { id: "2", start: "2026-12-02T19:00:00" }]), "2026-11-29");
});

test("sync is due after the interval", () => {
  assert.equal(L.isDue(null, 30, 1000), true);
  assert.equal(L.isDue(0, 30, 29 * 60 * 1000), true); // 0 = never
  assert.equal(L.isDue(1000, 30, 1000 + 29 * 60 * 1000), false);
  assert.equal(L.isDue(1000, 30, 1000 + 30 * 60 * 1000), true);
});

test("stored data is validated", () => {
  assert.deepEqual(L.normalizeData({ v: 1, runs: [{ id: "1", start: "x" }] }), L.emptyData()); // runs-only format
  assert.deepEqual(L.normalizeData({ v: 2, runs: [{ id: "1", start: "x", sport: "run" }] }), L.emptyData()); // without Garmin values
  assert.deepEqual(L.normalizeData({ v: 3, runs: [{ id: "1", start: "x", sport: "run" }] }), L.emptyData()); // without zone times
  assert.deepEqual(L.normalizeData({ v: 4, runs: [{ id: "1", start: "x", sport: "run" }] }), L.emptyData()); // without calories, cadence ...
  const d = L.normalizeData({
    v: 6,
    runs: [{ id: "1", start: "x", sport: "run" }, { id: "3", start: "x", sport: "bike" }, { id: "4", start: "x" }, null, { id: 2 }],
    zones: { run: { floors: [1, 2, 3, 4, 5] } },
    complete: true,
  });
  assert.deepEqual(d.runs.map((r) => r.id), ["1", "3"]);
  assert.deepEqual(d.zones.run.floors, [1, 2, 3, 4, 5]);
  assert.equal(L.normalizeData({ v: 6, zones: { floors: [1, 2, 3, 4, 5] } }).zones, null); // flat zones
  assert.equal(d.complete, true);
  assert.equal(L.keyHint(" abcdef123456 "), "…3456");
});

test("goal weight: kg with one decimal, nonsense means none", () => {
  assert.equal(L.normalizeSettings({ goalWeight: "87.46" }).goalWeight, 87.5);
  for (const v of [null, "", 5, 900, "x"]) assert.equal(L.normalizeSettings({ goalWeight: v }).goalWeight, null);
});

test("a new data format drops only the run copy, never key or settings", () => {
  const store = new Map([
    ["laufanalyse.key", JSON.stringify("abc-key-123")],
    ["laufanalyse.settings", JSON.stringify({ autoSync: false, intervalMin: 60, garminZones: false, maxHr: 188 })],
    ["laufanalyse.data", JSON.stringify({ v: 1, runs: [{ id: "1", start: "x" }] })],
  ]);
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try {
    assert.equal(L.load("key"), "abc-key-123");
    assert.deepEqual(L.normalizeSettings(L.load("settings")), { autoSync: false, intervalMin: 60, garminZones: false, maxHr: 188, gap: true, units: { week: true, month: true, quarter: true, year: true }, timeline: true, gridLines: false, gridLinesV: false, prognose: "garmin", goalWeight: null });
    assert.deepEqual(L.normalizeData(L.load("data")), L.emptyData()); // unknown format -> resync
    assert.ok(store.has("laufanalyse.key") && store.has("laufanalyse.settings")); // loading never deletes
  } finally {
    delete globalThis.localStorage;
  }
});

test("the watch name is kept with the data, without a version bump", () => {
  const { normalizeData, emptyData } = require("../../app/static/local.js");
  assert.equal(emptyData().device, null);
  const raw = Object.assign(emptyData(), { device: "Jans Forerunner" });
  assert.equal(normalizeData(raw).device, "Jans Forerunner");
  assert.equal(normalizeData(Object.assign(emptyData(), { device: 42 })).device, null);
  const old = emptyData();
  delete old.device; // stored before the field existed
  assert.equal(normalizeData(old).device, null);
});

test("GAP setting defaults to on and survives older settings without it", () => {
  const { normalizeSettings } = require("../../app/static/local.js");
  assert.equal(normalizeSettings(null).gap, true);
  assert.equal(normalizeSettings({ autoSync: false, intervalMin: 60, garminZones: true, maxHr: null }).gap, true);
  assert.equal(normalizeSettings({ gap: false }).gap, false);
  assert.equal(normalizeSettings({ gap: "nein" }).gap, true);
});

test("accounts: the classic key becomes 'main', the list keeps further keys", () => {
  const L = require("../../app/static/local.js");
  assert.deepEqual(L.normalizeAccounts(null, null), []);
  // Older versions: only "key" -> one main account, its key read from "key".
  const only = L.normalizeAccounts(null, "abc");
  assert.equal(only.length, 1);
  assert.deepEqual(only[0], { id: "main", alias: "Mein Konto", key: "abc", personal: null });
  const list = L.normalizeAccounts([
    { id: "main", alias: "  Jan  " },
    { id: "k1", alias: "Anna", key: " xyz ", personal: { maxHr: 190, garminZones: false } },
    { id: "k1", alias: "dup", key: "q" }, // duplicate id
    { id: "k2", alias: "", key: "" }, // no key
    { id: "BAD ID", key: "z" },
  ], "abc");
  assert.deepEqual(list.map((a) => [a.id, a.alias, a.key]), [["main", "Jan", "abc"], ["k1", "Anna", "xyz"]]);
  assert.deepEqual(list[1].personal, { garminZones: false, maxHr: 190, gap: true });
  // Main entry without a key under "key" is dropped (key removed), others stay.
  assert.deepEqual(L.normalizeAccounts([{ id: "main" }, { id: "k1", key: "x" }], null).map((a) => a.id), ["k1"]);
});

test("accounts: serialize keeps main's key out of the list", () => {
  const L = require("../../app/static/local.js");
  const list = L.normalizeAccounts([{ id: "k1", alias: "Anna", key: "xyz" }], "abc");
  const out = L.serializeAccounts(list);
  assert.deepEqual(out[0], { id: "main", alias: "Mein Konto" });
  assert.equal(out[1].key, "xyz");
  assert.deepEqual(L.normalizeAccounts(out, "abc"), list);
});

test("accounts: settings = global plus the account's personal ones", () => {
  const L = require("../../app/static/local.js");
  const global = { autoSync: false, intervalMin: 60, garminZones: true, maxHr: null, gap: true, units: { week: true, month: false, quarter: true, year: true }, timeline: true, gridLines: false, gridLinesV: false, prognose: "garmin", goalWeight: null };
  assert.deepEqual(L.accountSettings(global, { id: "main", personal: null }), global);
  const s = L.accountSettings(global, { id: "k1", personal: { garminZones: false, maxHr: 185, gap: false } });
  assert.deepEqual(s, { autoSync: false, intervalMin: 60, garminZones: false, maxHr: 185, gap: false, units: global.units, timeline: true, gridLines: false, gridLinesV: false, prognose: "garmin", goalWeight: null });
});

test("accounts: aliases are trimmed and capped, ids unique", () => {
  const L = require("../../app/static/local.js");
  assert.equal(L.cleanAlias("  a   b ", "x"), "a b");
  assert.equal(L.cleanAlias("   ", "x"), "x");
  assert.equal(L.cleanAlias("y".repeat(50), "x").length, L.ALIAS_MAX);
  let n = 0;
  const seq = [0.5, 0.5, 0.25];
  const id = L.newAccountId([{ id: `k${Math.floor(0.5 * 36 ** 6).toString(36)}` }], () => seq[n++]);
  assert.equal(id, `k${Math.floor(0.25 * 36 ** 6).toString(36)}`);
});

test("time units: all on by default, at least one stays on", () => {
  assert.deepEqual(L.normalizeUnits(undefined), { week: true, month: true, quarter: true, year: true });
  assert.deepEqual(L.normalizeUnits({ week: false, quarter: false }), { week: false, month: true, quarter: false, year: true });
  assert.deepEqual(L.normalizeUnits({ week: false, month: false, quarter: false, year: false }), { week: true, month: true, quarter: true, year: true });
  assert.deepEqual(L.normalizeSettings({ units: { year: false } }).units, { week: true, month: true, quarter: true, year: false });
});

test("storage keeps the 'laufanalyse.' names (key and settings survive every release)", () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  try {
    assert.equal(L.save("key", "abc"), true);
    assert.equal(L.save("settings", { gap: false }), true);
    assert.deepEqual([...store.keys()], ["laufanalyse.key", "laufanalyse.settings"]);
    assert.equal(L.load("key"), "abc");
    assert.deepEqual(L.load("settings"), { gap: false });
    assert.equal(L.load("missing"), null);
    store.set("laufanalyse.broken", "{not json");
    assert.equal(L.load("broken"), null);
    L.remove("key");
    assert.equal(L.load("key"), null);
    // Storage blocked (private mode): nothing throws.
    globalThis.localStorage = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
    assert.equal(L.load("key"), null);
    assert.equal(L.save("key", "abc"), false);
    L.remove("key");
  } finally {
    delete globalThis.localStorage;
  }
});

test("timeline (strips below the plot): on by default, can be switched off", () => {
  assert.equal(L.normalizeSettings({}).timeline, true);
  assert.equal(L.normalizeSettings({ timeline: false }).timeline, false);
  assert.equal(L.normalizeSettings({ timeline: "no" }).timeline, true);
});

test("gridLines (horizontal lines at the axis values): off by default, can be switched on", () => {
  assert.equal(L.normalizeSettings({}).gridLines, false);
  assert.equal(L.normalizeSettings({ gridLines: true }).gridLines, true);
  assert.equal(L.normalizeSettings({ gridLines: "yes" }).gridLines, false);
});

test("gridLinesV (vertical lines at period starts): off by default, can be switched on", () => {
  assert.equal(L.normalizeSettings({}).gridLinesV, false);
  assert.equal(L.normalizeSettings({ gridLinesV: true }).gridLinesV, true);
});
