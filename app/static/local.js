// Browser-side data: the Garmin key, synced runs and settings live only in localStorage.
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
  const DEFAULT_SETTINGS = { autoSync: true, intervalMin: 30, garminZones: true, maxHr: null, gap: true };
  const SPORTS = ["run", "bike", "swim"];
  // v1: runs only. v2: runs, rides and swims ({sport}), zones per sport ({run, bike, swim}).
  // v3: plus Garmin's VO2max, training effect, training load and elevation per activity.
  const DATA_VERSION = 3;

  function validMaxHr(value) {
    const n = Math.round(Number(value));
    return Number.isFinite(n) && n >= MAX_HR_RANGE[0] && n <= MAX_HR_RANGE[1] ? n : null;
  }

  function zonesFromMax(maxHr) {
    const max = validMaxHr(maxHr);
    if (!max) return null;
    return { method: "HR_MAX", floors: ZONE_PCT.map((p) => Math.round(max * p)), max };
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

  // A full sync replaces everything (runs deleted in Garmin disappear); otherwise merge by id.
  function mergeRuns(existing, incoming, full) {
    const byId = new Map();
    if (!full) for (const r of existing || []) if (isRun(r)) byId.set(r.id, r);
    for (const r of incoming || []) if (isRun(r)) byId.set(r.id, r);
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
      return true;
    } catch (e) {
      return false;
    }
  }

  function remove(name) {
    try { root.localStorage.removeItem(PREFIX + name); } catch (e) { /* nothing stored */ }
  }

  const api = {
    INTERVALS, ZONE_PCT, MAX_HR_RANGE, DEFAULT_SETTINGS, SPORTS, DATA_VERSION,
    validMaxHr, zonesFromMax, normalizeSettings, effectiveZones, mergeRuns, syncSince, isDue, keyHint,
    emptyData, normalizeData, load, save, remove,
  };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.Local = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
