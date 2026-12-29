// View helpers: cluster levels, window pan/zoom in percent and the saved view (localStorage).
// Windows are [start, end] in percent of the axis bounds, like the ECharts dataZoom.
(function (root) {
  "use strict";

  const LEVELS = [1, 2, 3, 4, 5, 6, 8, 10, 15, 20];
  const VERSION = 1;
  const EDGE_PCT = 0.01; // a window this close to an edge stays pinned to it
  const EDGE_BPM = 0.5;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const finite = (...values) => values.every((v) => typeof v === "number" && Number.isFinite(v));

  // Closest level; ties go to the smaller one (7 -> 6).
  function nearestLevel(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return LEVELS[0];
    let best = LEVELS[0];
    for (const level of LEVELS) {
      if (Math.abs(level - v) < Math.abs(best - v)) best = level;
    }
    return best;
  }

  // Shift a window by deltaPct, keeping its width, inside [0, 100].
  function panWindow(pct, deltaPct) {
    const width = pct[1] - pct[0];
    const start = clamp(pct[0] + deltaPct, 0, 100 - width);
    return [start, start + width];
  }

  // Scale a window by factor around anchor (0..1 of the window), width within [minSpanPct, 100].
  function zoomWindow(pct, factor, anchor, minSpanPct) {
    const width = pct[1] - pct[0];
    const next = clamp(width * factor, Math.min(100, minSpanPct || 0), 100);
    const a = clamp(anchor, 0, 1);
    const start = clamp(pct[0] + a * width - a * next, 0, 100 - next);
    return [start, start + next];
  }

  function toValues(pct, b) {
    return [b[0] + (pct[0] / 100) * (b[1] - b[0]), b[0] + (pct[1] / 100) * (b[1] - b[0])];
  }

  // A full-range HR selection (ends at the bounds) means "no filter".
  function normalizeHr(range, bounds) {
    if (!range) return null;
    const lo = Math.max(bounds[0], range[0]);
    const hi = Math.min(bounds[1], range[1]);
    if (!(hi > lo)) return null;
    if (lo <= bounds[0] + EDGE_BPM && hi >= bounds[1] - EDGE_BPM) return null;
    return [lo, hi];
  }

  function encodeWindow(pct, b) {
    const [lo, hi] = toValues(pct, b);
    return { lo, hi, pinLo: pct[0] <= EDGE_PCT, pinHi: pct[1] >= 100 - EDGE_PCT };
  }

  function decodeWindow(w, b) {
    if (!w || !finite(w.lo, w.hi)) return [0, 100];
    const span = b[1] - b[0];
    const toPct = (v) => clamp(((v - b[0]) / span) * 100, 0, 100);
    const start = w.pinLo ? 0 : toPct(w.lo);
    const end = w.pinHi ? 100 : toPct(w.hi);
    return end - start > EDGE_PCT ? [start, end] : [0, 100];
  }

  const SPORTS = ["run", "bike", "swim"];
  const VIEWS = SPORTS.concat("tri"); // tri: the three sports in lanes, no y window of its own
  const zoneList = (z) => (Array.isArray(z) ? z.filter((i) => Number.isInteger(i) && i >= 0 && i <= 5) : []);

  function validWindow(w) {
    return w && typeof w === "object" && finite(w.lo, w.hi) ? { lo: w.lo, hi: w.hi, pinLo: Boolean(w.pinLo), pinHi: Boolean(w.pinHi) } : null;
  }

  // bounds: { t, pace, hr } as used by the chart (pace = the current sport's y metric); values are
  // stored absolute so new data keeps the view. Time, HR filter, cluster and zones are shared by all
  // sports; the y window is kept per sport in `ys` (view.yWindows holds the other sports' windows).
  function encodeView(view, bounds) {
    const hr = normalizeHr(view.hrRange, bounds.hr);
    const sport = VIEWS.includes(view.sport) ? view.sport : "run";
    const y = encodeWindow(view.yPct, bounds.pace);
    const ys = {};
    for (const k of SPORTS) {
      const w = k === sport ? y : validWindow(view.yWindows && view.yWindows[k]);
      if (w) ys[k] = w;
    }
    return {
      v: VERSION,
      sport,
      ys,
      x: encodeWindow(view.xPct, bounds.t),
      y,
      hr: hr && {
        lo: hr[0],
        hi: hr[1],
        pinLo: hr[0] <= bounds.hr[0] + EDGE_BPM,
        pinHi: hr[1] >= bounds.hr[1] - EDGE_BPM,
      },
      group: nearestLevel(view.group),
      hidden: Array.from(view.hiddenBands || []).filter((k) => typeof k === "string"),
      zonesOff: zoneList(Array.from(view.zonesOff || [])), // triathlon: zones filtered out (0 = below Z1)
    };
  }

  function decodeView(raw, bounds) {
    let data = raw;
    if (typeof raw === "string") {
      try { data = JSON.parse(raw); } catch (e) { return null; }
    }
    if (!data || typeof data !== "object" || data.v !== VERSION) return null;
    let hrRange = null;
    if (data.hr && finite(data.hr.lo, data.hr.hi)) {
      hrRange = normalizeHr([
        data.hr.pinLo ? bounds.hr[0] : data.hr.lo,
        data.hr.pinHi ? bounds.hr[1] : data.hr.hi,
      ], bounds.hr);
    }
    // Views saved before sports existed: the run view.
    const sport = VIEWS.includes(data.sport) ? data.sport : "run";
    const yWindows = {};
    for (const k of SPORTS) {
      const w = validWindow(data.ys && data.ys[k]) || (k === sport ? validWindow(data.y) : null);
      if (w) yWindows[k] = w;
    }
    return {
      sport,
      yWindows,
      xPct: decodeWindow(data.x, bounds.t),
      yPct: decodeWindow(yWindows[sport], bounds.pace),
      hrRange,
      group: nearestLevel(data.group),
      hiddenBands: Array.isArray(data.hidden) ? data.hidden.filter((k) => typeof k === "string") : [],
      zonesOff: zoneList(data.zonesOff),
    };
  }

  // Right bar "Analyse" (saved per browser/account): lines on, grouped by zone, unless stored otherwise.
  const HR_WIDTHS = [1, 2, 3, 5, 8, 13, 21]; // Fibonacci, bpm
  function normalizeAnalysis(raw) {
    const a = raw && typeof raw === "object" ? raw : {};
    return { lines: a.lines !== false, hr: a.hr === true, hrWidth: HR_WIDTHS.includes(a.hrWidth) ? a.hrWidth : 5, trend: Boolean(a.trend), weight: a.weight === true };
  }

  const api = { HR_WIDTHS, normalizeAnalysis, LEVELS, nearestLevel, panWindow, zoomWindow, normalizeHr, encodeWindow, decodeWindow, encodeView, decodeView };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.RunView = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
