// Browser-side state: Garmin keys and settings in localStorage (synced runs: datastore.js; signed
// in, account.js keeps both in step with the account and the keys are only references).
// Pure helpers are exported for the Node tests; load/save/remove need a browser.
(function (root) {
  "use strict";

  // Storage contract across releases: "key" and "settings" must survive every redeploy. A new
  // data format only bumps the "data" version (normalizeData then starts empty and the next
  // sync refetches everything); never rename, clear or migrate away "key"/"settings".
  const PREFIX = "laufanalyse.";
  const DAY = 24 * 60 * 60 * 1000;
  const INTERVALS = [15, 30, 60, 120, 240]; // auto-sync choices in minutes
  const ZONE_PCT = [0.5, 0.6, 0.7, 0.8, 0.9]; // Garmin's default %HRmax zone floors
  const MAX_HR_RANGE = [120, 230];
  const OVERLAP_DAYS = 3; // incremental syncs re-read a few days to catch edited runs
  const DEFAULT_SETTINGS = { autoSync: true, intervalMin: 30, garminZones: true, maxHr: null, gap: true, timeline: true, gridLines: false, gridLinesV: false, prognose: "garmin", goalWeight: null };
  // Time units ("granularity"): zoom presets, volume strips and the "earlier" comparisons.
  const UNITS = ["week", "month", "quarter", "year"];

  // Which units are on; at least one always (all on when none or nothing valid is stored).
  function normalizeUnits(raw) {
    const out = {};
    for (const u of UNITS) out[u] = !(raw && typeof raw === "object" && raw[u] === false);
    if (!UNITS.some((u) => out[u])) for (const u of UNITS) out[u] = true;
    return out;
  }
  const SPORTS = ["run", "bike", "swim"];
  // v1: runs only. v2: runs, rides and swims ({sport}), zones per sport ({run, bike, swim}).
  // v3: plus Garmin's VO2max, training effect, training load and elevation per activity.
  // v4: plus Garmin's seconds per HR zone (zone_s) for the intensity distribution.
  const DATA_VERSION = 6; // 5: calories, max HR, cadence, stride, power, SWOLF; 6: multisport race parts (one full re-sync)
  // New fields the server reads from Garmin's activity list. A store from before gets one full
  // sync (its data stays shown and the Leistungszustand stays; see mergeRuns) instead of being
  // emptied like a DATA_VERSION change. 2: temperature and ground contact time.
  const FIELDS = 5; // 5: rough start place for the weather; 3: activity type, race flag and multisport race id (race prediction); 4: race parts whose ids only the race's details list

  // Full sync: never done, or the stored activities lack fields added since (incremental syncs
  // only fetch the last days, so older activities would never get them).
  function needsFullSync(data) {
    return !data || !data.complete || (Number(data.fields) || 1) < FIELDS;
  }

  // Next activities without an air temperature that have a place (outdoor runs and rides), one
  // place at a time and in time order, so one call needs few weather requests; the place of the
  // newest activity first. skip: ids already asked for in this session without a result.
  function airMissing(runs, skip, limit) {
    const open = (runs || []).filter((r) => isRun(r) && Array.isArray(r.place) && !Number.isFinite(r.air) && !(skip && skip.has(r.id)));
    if (!open.length) return [];
    const newest = open.reduce((a, b) => (b.start > a.start ? b : a));
    return open
      .filter((r) => r.place.join() === newest.place.join())
      .sort((a, b) => (a.start < b.start ? 1 : -1))
      .slice(0, limit);
  }

  function validMaxHr(value) {
    const n = Math.round(Number(value));
    return Number.isFinite(n) && n >= MAX_HR_RANGE[0] && n <= MAX_HR_RANGE[1] ? n : null;
  }

  function zonesFromMax(maxHr) {
    const max = validMaxHr(maxHr);
    if (!max) return null;
    return { method: "HR_MAX", floors: ZONE_PCT.map((p) => Math.round(max * p)), max };
  }

  // Target weight in kg (one decimal) for the pace estimate in "Entwicklung"; null: none.
  function validWeight(value) {
    const n = Math.round(Number(value) * 10) / 10;
    return Number.isFinite(n) && n >= 30 && n <= 250 ? n : null;
  }

  function normalizeSettings(raw) {
    const s = raw && typeof raw === "object" ? raw : {};
    return {
      autoSync: typeof s.autoSync === "boolean" ? s.autoSync : DEFAULT_SETTINGS.autoSync,
      intervalMin: INTERVALS.includes(s.intervalMin) ? s.intervalMin : DEFAULT_SETTINGS.intervalMin,
      garminZones: typeof s.garminZones === "boolean" ? s.garminZones : DEFAULT_SETTINGS.garminZones,
      maxHr: validMaxHr(s.maxHr),
      // Running: grade adjusted pace (Garmin's GAP) instead of the real pace. Added later: older
      // settings without it keep the previous behaviour (GAP).
      gap: typeof s.gap === "boolean" ? s.gap : DEFAULT_SETTINGS.gap,
      // Added later as well: older settings get all units.
      units: normalizeUnits(s.units),
      // The strips below the plot (the whole time axis of weeks … years); added later, default on.
      timeline: typeof s.timeline === "boolean" ? s.timeline : DEFAULT_SETTINGS.timeline,
      // Clearly visible horizontal lines at the values of the y axis; added later, default off.
      gridLines: typeof s.gridLines === "boolean" ? s.gridLines : DEFAULT_SETTINGS.gridLines,
      // The same for time: lines at the starts of weeks, months, quarters or years.
      gridLinesV: typeof s.gridLinesV === "boolean" ? s.gridLinesV : DEFAULT_SETTINGS.gridLinesV,
      // Race prediction: Garmin's run predictions (falls back to the own model where Garmin has none)
      // or always the own model.
      prognose: s.prognose === "own" ? "own" : DEFAULT_SETTINGS.prognose,
      goalWeight: validWeight(s.goalWeight),
    };
  }

  // Zones the chart uses: Garmin's (when wanted and known), else the ones from the max HR.
  function effectiveZones(settings, garminZones) {
    if (settings.garminZones) return garminZones || null;
    return zonesFromMax(settings.maxHr);
  }

  function isRun(r) {
    return r && typeof r === "object" && typeof r.id === "string" && typeof r.start === "string";
  }

  // Fetched per activity after the sync (Leistungszustand; pc_none: Garmin has none; air: air
  // temperature from weather data).
  const DETAIL_KEYS = ["pc", "pc_end", "pc_none", "air"];

  // A full sync replaces everything (runs deleted in Garmin disappear); otherwise merge by id.
  function mergeRuns(existing, incoming, full) {
    const byId = new Map();
    if (!full) for (const r of existing || []) if (isRun(r)) byId.set(r.id, r);
    // Values fetched per activity afterwards (Leistungszustand) stay when the activity comes again.
    const kept = new Map();
    for (const r of existing || []) if (isRun(r) && DETAIL_KEYS.some((k) => k in r)) kept.set(r.id, r);
    for (const r of incoming || []) {
      if (!isRun(r)) continue;
      const old = kept.get(r.id);
      if (old) for (const k of DETAIL_KEYS) if (k in old && !(k in r)) r[k] = old[k];
      byId.set(r.id, r);
    }
    return Array.from(byId.values()).sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  }

  // Start date (YYYY-MM-DD) for an incremental sync; null means "fetch everything".
  function syncSince(runs) {
    let latest = null;
    for (const r of runs || []) if (isRun(r) && (!latest || r.start > latest)) latest = r.start;
    if (!latest) return null;
    const d = new Date(`${latest.slice(0, 10)}T12:00:00Z`);
    if (Number.isNaN(d.getTime())) return null;
    return new Date(d.getTime() - OVERLAP_DAYS * DAY).toISOString().slice(0, 10);
  }

  function isDue(lastAttempt, intervalMin, now) {
    return !lastAttempt || now - lastAttempt >= intervalMin * 60 * 1000;
  }

  function keyHint(key) {
    return key ? `…${String(key).trim().slice(-4)}` : "";
  }

  // `runs` holds every activity (each with its sport); `zones` are Garmin's per sport; `device` is
  // the watch's name (optional, added without a version bump: older data simply has none yet).
  function emptyData() {
    return { v: DATA_VERSION, runs: [], zones: null, device: null, complete: false, lastSuccess: null, lastAttempt: null, lastError: null };
  }

  function normalizeData(raw) {
    if (!raw || typeof raw !== "object" || raw.v !== DATA_VERSION) return emptyData();
    const runs = Array.isArray(raw.runs) ? raw.runs.filter((r) => isRun(r) && SPORTS.includes(r.sport)) : [];
    const zones = raw.zones && typeof raw.zones === "object" && !Array.isArray(raw.zones.floors) ? raw.zones : null;
    const device = typeof raw.device === "string" && raw.device ? raw.device.slice(0, 60) : null;
    return Object.assign(emptyData(), raw, { runs, zones, device });
  }

  // ---- accounts: several Garmin keys, each with an alias and its own personal settings ----
  // The first account ("main") keeps its key in "key" and its settings in "settings" (storage
  // contract above); further ones live in "accounts" as {id, alias, key, personal}. "main" has an
  // entry there too (alias only). Global settings (sync) always come from "settings".
  const PERSONAL = ["garminZones", "maxHr", "gap"];
  const MAX_ACCOUNTS = 20;
  const ALIAS_MAX = 30;

  function cleanAlias(alias, fallback) {
    const a = typeof alias === "string" ? alias.replace(/\s+/g, " ").trim().slice(0, ALIAS_MAX) : "";
    return a || fallback;
  }

  function personalOf(settings) {
    const n = normalizeSettings(settings);
    const out = {};
    for (const k of PERSONAL) out[k] = n[k];
    return out;
  }

  // Valid account list. mainKey: the key stored under "key" (null: no main account).
  function normalizeAccounts(raw, mainKey) {
    const list = [];
    const ids = new Set();
    for (const a of Array.isArray(raw) ? raw : []) {
      if (!a || typeof a !== "object" || typeof a.id !== "string" || !/^[a-z0-9]{1,16}$/.test(a.id) || ids.has(a.id)) continue;
      if (a.id === "main") {
        if (!mainKey) continue;
        list.push({ id: "main", alias: cleanAlias(a.alias, "Mein Konto"), key: mainKey, personal: null });
      } else {
        const key = typeof a.key === "string" ? a.key.trim() : "";
        if (!key) continue;
        list.push({ id: a.id, alias: cleanAlias(a.alias, `Konto ${list.length + 1}`), key, personal: personalOf(a.personal) });
      }
      ids.add(a.id);
      if (list.length >= MAX_ACCOUNTS) break;
    }
    if (mainKey && !ids.has("main")) list.unshift({ id: "main", alias: "Mein Konto", key: mainKey, personal: null });
    return list;
  }

  // What goes to storage under "accounts": no key for "main" (that one stays under "key").
  function serializeAccounts(list) {
    return list.map((a) => (a.id === "main" ? { id: "main", alias: a.alias } : { id: a.id, alias: a.alias, key: a.key, personal: a.personal }));
  }

  function newAccountId(list, random) {
    const ids = new Set(list.map((a) => a.id));
    for (;;) {
      const id = `k${Math.floor((random ? random() : Math.random()) * 36 ** 6).toString(36)}`;
      if (!ids.has(id)) return id;
    }
  }

  // Settings in effect: the global ones plus the account's personal ones ("main": from settings).
  function accountSettings(globalSettings, account) {
    const base = normalizeSettings(globalSettings);
    return account && account.personal ? Object.assign(base, personalOf(account.personal)) : base;
  }

  // ---- storage (browser only); every access may throw in private mode or with blocked storage ----

  function load(name) {
    try {
      const raw = root.localStorage.getItem(PREFIX + name);
      return raw == null ? null : JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  function save(name, value) {
    try {
      root.localStorage.setItem(PREFIX + name, JSON.stringify(value));
      if (root.Account) root.Account.changed(name); // signed in: goes to the account as well
      return true;
    } catch (e) {
      return false;
    }
  }

  function remove(name) {
    try { root.localStorage.removeItem(PREFIX + name); } catch (e) { /* nothing stored */ }
    if (root.Account) root.Account.changed(name);
  }

  const api = {
    INTERVALS, ZONE_PCT, MAX_HR_RANGE, DEFAULT_SETTINGS, SPORTS, DATA_VERSION,
    validMaxHr, validWeight, zonesFromMax, normalizeSettings, effectiveZones, mergeRuns, syncSince, isDue, keyHint,
    emptyData, normalizeData, load, save, remove, needsFullSync, FIELDS, airMissing,
    UNITS, normalizeUnits, PERSONAL, MAX_ACCOUNTS, ALIAS_MAX, cleanAlias, personalOf, normalizeAccounts, serializeAccounts, newAccountId, accountSettings,
  };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.Local = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
