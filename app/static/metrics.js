// Metrics of the left bar ("Kennzahlen"): what the main chart's y axis can show per activity.
// One metric: the plot shows it; several (Shift+click): one lane per metric under each other.
// "speed" is the sport's own y metric (run pace, bike km/h, swim pace), the others come from
// Garmin's activity values (Calc.parseRuns). No DOM here, so the Node tests can check it.
(function (root) {
  "use strict";

  const MAX_LANES = 4;
  const n0 = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });
  const n1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const n2 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const f0 = (v) => n0.format(v);
  const f1 = (v) => n1.format(v);
  const f2 = (v) => n2.format(v);
  const signed = (fmt) => (v) => (v > 0 ? `+${fmt(v)}` : v < 0 ? `−${fmt(-v)}` : fmt(0));

  // 95 min -> "1:35"
  function fmtDuration(min) {
    if (!Number.isFinite(min)) return "–";
    const total = Math.round(min);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }

  const positive = (v) => (Number.isFinite(v) && v > 0 ? v : null);
  const finite = (v) => (Number.isFinite(v) ? v : null);

  // Icons (24x24, stroked in currentColor).
  const ICONS = {
    speed: '<path d="M4.5 17a8 8 0 1 1 15 0"/><path d="M12 15l4-5"/><circle cx="12" cy="15.2" r="1.3" class="fill"/>',
    hr: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.2 4.2 0 0 1 12 7.4a4.2 4.2 0 0 1 7.5 2.4C19.5 15.4 12 20 12 20z"/><path d="M6 12.5h3l1.4-2.4 2.2 4.4 1.4-2h4"/>',
    stride: '<path d="M7 5.5c1.8 0 2.4 2 2.1 4.2-.3 1.8-1.3 2.6-2.4 2.6S4.9 11.4 5 9.6C5 7.4 5.3 5.5 7 5.5z"/><path d="M6.3 14.8h2.4"/><path d="M17 9.5c1.8 0 2.4 2 2.1 4.2-.3 1.8-1.3 2.6-2.4 2.6s-1.8-.9-1.7-2.7c0-2.2.3-4.1 2-4.1z"/><path d="M16.3 18.8h2.4"/>',
    cadence: '<path d="M8.5 20h7L13.6 4h-3.2z"/><path d="M12 15.5 16.5 7"/><circle cx="16.5" cy="7" r="1.2" class="fill"/>',
    power: '<path d="M13.5 3 6 13.5h5.5L10.5 21 18 10.5h-5.5z"/>',
    pc: '<path d="M3.5 12h3l2-4 3 8 2-4h7"/><path d="M17 4.5v4M15 6.5h4"/>',
    gct: '<path d="M6 16.5c0-3 1.5-5 3.5-7.5L11 6.5l3.5 1-1 3.5 3.5 2.2c1.2.8 1.6 2.2 1.2 3.3H6z"/><path d="M3.5 19.5h17"/>',
    distance: '<circle cx="6" cy="17.5" r="2"/><circle cx="18" cy="6.5" r="2"/><path d="M7.8 16.6c4-1.4 1.3-5.2 5-6.2 1.8-.5 2.6-1.4 3.6-2.6"/>',
    duration: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.8 1.8M10 3.5h4"/>',
    elevation: '<path d="M2.5 19.5 9 8.5l3.5 5.5 2.5-3.5 6.5 9z"/><path d="M7.4 11.2l1.6 1 1.4-.8"/>',
    temp: '<path d="M10 14.2V5.5a2 2 0 0 1 4 0v8.7a4 4 0 1 1-4 0z"/><circle cx="12" cy="17.3" r="1.6" class="fill"/><path d="M12 15.7V9"/>',
    load: '<path d="M4.5 19.5h15"/><path d="M6.5 19.5v-5M10.2 19.5v-8M13.8 19.5v-6M17.5 19.5V7.5"/>',
    swolf: '<path d="M3 15c1.5 0 1.5-1 3-1s1.5 1 3 1 1.5-1 3-1 1.5 1 3 1 1.5-1 3-1 1.5 1 3 1"/><path d="M3 19c1.5 0 1.5-1 3-1s1.5 1 3 1 1.5-1 3-1 1.5 1 3 1 1.5-1 3-1 1.5 1 3 1"/><path d="M8.5 10V4.5h3M8.5 7.3h2.4M14.5 4.5V10h3"/>',
  };

  // weight: how a cluster of several activities averages the value ("time": weighted by
  // duration, "mean": plain mean per activity). inverse: smaller is better and goes on top.
  // trend: how the trend label writes the change per month (default: the metric's unit, one
  // decimal, with the relative change): unit, scale (unit conversion), rel: false = no percent
  // (values around zero or on an interval scale like °C).
  const DEFS = {
    hr: {
      label: "Herzfrequenz", short: "HF", metric: "Ø HF", unit: "bpm", axis: "Ø Herzfrequenz (bpm)",
      get: (r) => positive(r.hr), fmt: f0, axisFmt: f0, inverse: false, weight: "time",
      step: 5, pad: 2, slowPad: 15, minSpan: 6,
    },
    stride: {
      label: "Schrittlänge", short: "Schritt", metric: "Schrittlänge", unit: "m", axis: "Schrittlänge (m)",
      get: (r) => positive(r.stride), fmt: f2, axisFmt: f2, inverse: false, weight: "time",
      step: 0.05, pad: 0.02, slowPad: 0.15, minSpan: 0.06,
      trend: { unit: "cm", scale: 100 },
    },
    cadence: {
      label: "Kadenz", short: "Kadenz", metric: "Kadenz",
      unitBy: { run: "spm", bike: "rpm" }, axisBy: { run: "Kadenz (Schritte/min)", bike: "Trittfrequenz (U/min)" },
      get: (r) => positive(r.cadence), fmt: f0, axisFmt: f0, inverse: false, weight: "time",
      step: 2, pad: 1, slowPad: 10, minSpan: 4,
    },
    power: {
      label: "Leistung", short: "Leistung", metric: "Ø Leistung", unit: "W", axis: "Ø Leistung (W)",
      get: (r) => positive(r.power), fmt: f0, axisFmt: f0, inverse: false, weight: "time",
      step: 10, pad: 5, slowPad: 40, minSpan: 10,
    },
    pc: {
      label: "Relative Leistung", short: "Relativ", metric: "Leistungszustand", unit: "", axis: "Leistungszustand (Garmin)",
      title: "Relative Leistung: Garmins Leistungszustand, Ø über den Lauf (−20 … +20 gegenüber deinem VO2max-Niveau)",
      get: (r) => finite(r.pc), fmt: signed(f1), axisFmt: signed(f0), inverse: false, weight: "time",
      step: 1, pad: 0.5, slowPad: 3, minSpan: 2,
      trend: { unit: "Pkt.", rel: false },
    },
    gct: {
      label: "Bodenkontaktzeit", short: "Kontakt", metric: "Bodenkontakt", unit: "ms", axis: "Bodenkontaktzeit (ms)",
      get: (r) => positive(r.gct), fmt: f0, axisFmt: f0, inverse: true, weight: "time",
      step: 5, pad: 3, slowPad: 20, minSpan: 10,
    },
    swolf: {
      label: "SWOLF", short: "SWOLF", metric: "SWOLF", unit: "", axis: "SWOLF (Züge + Sekunden je Bahn)",
      title: "SWOLF (Swim Golf): Züge plus Sekunden je Bahn, kleiner ist besser",
      get: (r) => positive(r.swolf), fmt: f0, axisFmt: f0, inverse: true, weight: "time",
      step: 1, pad: 1, slowPad: 6, minSpan: 3,
      trend: { unit: "Pkt." },
    },
    distance: {
      label: "Distanz", short: "Distanz", metric: "Distanz", unit: "km", axis: "Distanz (km)",
      get: (r) => positive(r.distance), fmt: f1, axisFmt: f0, inverse: false, weight: "mean",
      step: 1, pad: 0.2, slowPad: 3, minSpan: 1,
    },
    duration: {
      label: "Dauer", short: "Dauer", metric: "Dauer", unit: "h", axis: "Dauer (h:mm)",
      get: (r) => positive(r.duration), fmt: fmtDuration, axisFmt: fmtDuration, inverse: false, weight: "mean",
      steps: [5, 10, 15, 30, 60, 120, 240], step: 5, pad: 2, slowPad: 20, minSpan: 10,
      trend: { unit: "min" },
    },
    elevation: {
      label: "Höhenmeter", short: "Höhe", metric: "Höhenmeter", unit: "m", axis: "Höhenmeter (m)",
      get: (r) => finite(r.elevation), fmt: f0, axisFmt: f0, inverse: false, weight: "mean",
      step: 10, pad: 5, slowPad: 80, minSpan: 20,
    },
    temp: {
      label: "Temperatur", short: "Temp.", metric: "Temperatur", unit: "°C", axis: "Temperatur (°C, Uhrsensor)",
      title: "Temperatur: Mittel aus Min und Max des Uhrsensors (am Handgelenk oft etwas zu warm)",
      get: (r) => finite(r.temp), fmt: f1, axisFmt: f0, inverse: false, weight: "mean",
      step: 1, pad: 1, slowPad: 5, minSpan: 3,
      trend: { rel: false },
    },
    load: {
      label: "Trainingsbelastung", short: "Last", metric: "Belastung", unit: "", axis: "Trainingsbelastung",
      get: (r) => positive(r.load), fmt: f0, axisFmt: f0, inverse: false, weight: "mean",
      step: 5, pad: 3, slowPad: 40, minSpan: 10,
      trend: { unit: "Pkt." },
    },
  };

  // Per sport, top to bottom; the sport's own metric always first.
  const BY_SPORT = {
    run: ["speed", "hr", "stride", "cadence", "power", "pc", "gct", "distance", "duration", "elevation", "temp", "load"],
    bike: ["speed", "hr", "power", "cadence", "distance", "duration", "elevation", "temp", "load"],
    swim: ["speed", "hr", "swolf", "distance", "duration", "temp", "load"],
    tri: ["speed", "hr", "distance", "duration", "elevation", "temp", "load"],
  };

  function list(sport) {
    return BY_SPORT[sport] || BY_SPORT.run;
  }

  // Axis and format of `key` for a sport: speed = the sport's own (`base`, the app's SPORTS
  // entry); others keep the sport's names (one, many ...) and replace the metric's parts.
  function info(key, sport, base) {
    if (key === "speed" || !DEFS[key]) return base;
    const d = DEFS[key];
    return Object.assign({}, base, {
      metric: d.metric,
      unit: d.unitBy ? d.unitBy[sport] || "" : d.unit,
      axis: d.axisBy ? d.axisBy[sport] || d.label : d.axis,
      fmt: d.fmt, axisFmt: d.axisFmt, inverse: d.inverse,
      step: d.step, pad: d.pad, slowPad: d.slowPad, minSpan: d.minSpan, steps: d.steps || null,
      metricKey: key,
      trend: Object.assign({ unit: d.unitBy ? d.unitBy[sport] || "" : d.unit, scale: 1, rel: true }, d.trend || {}),
    });
  }

  // Label and icon of a button; speed is named after the sport (Pace / Tempo).
  function button(key, sport) {
    if (key === "speed") {
      const pace = sport === "run" || sport === "swim";
      return {
        label: pace ? "Pace" : "Tempo", short: pace ? "Pace" : "Tempo", icon: ICONS.speed,
        title: sport === "tri" ? "Tempo je Sportart (Pace bzw. km/h)" : pace ? "Pace" : "Geschwindigkeit",
      };
    }
    const d = DEFS[key];
    return { label: d.label, short: d.short, icon: ICONS[key], title: d.title || d.label };
  }

  // Value of `key` for an activity (speed: r.pace, the sport's metric); null when missing.
  function value(r, key) {
    if (key === "speed") return Number.isFinite(r.pace) && r.pace > 0 ? r.pace : null;
    const d = DEFS[key];
    return d ? d.get(r) : null;
  }

  // How clusters average the value: speed keeps the pace / speed weighting (null).
  function weight(key) {
    return key === "speed" || !DEFS[key] ? null : DEFS[key].weight;
  }

  // Activities of `runs` with a value for `key`, as copies whose `pace` holds that value (the
  // chart, clusters and bounds all read `pace`); `base` is the activity itself.
  function withValue(runs, key, lane) {
    const out = [];
    for (const r of runs) {
      const v = value(r, key);
      if (v == null) continue;
      out.push(Object.assign({}, r, { pace: v, base: r.base || r, lane, metric: key }));
    }
    return out;
  }

  // How many of `runs` have a value for each of the sport's metrics.
  function counts(runs, sport) {
    const out = {};
    for (const k of list(sport)) out[k] = 0;
    for (const r of runs) for (const k of list(sport)) if (value(r, k) != null) out[k] += 1;
    return out;
  }

  // Click on a metric. plain: only this one. additive (Shift): add it (up to MAX_LANES) or take it
  // away (the last one stays). The result keeps the bar's order (lanes top to bottom).
  function select(current, key, additive, sport) {
    const order = list(sport);
    if (!order.includes(key)) return current.slice();
    if (!additive) return [key];
    const set = new Set(current.filter((k) => order.includes(k)));
    if (set.has(key)) {
      if (set.size > 1) set.delete(key);
    } else if (set.size < MAX_LANES) {
      set.add(key);
    }
    return order.filter((k) => set.has(k));
  }

  // Saved selection -> valid one for the sport (unknown keys dropped, at least speed; triathlon:
  // one metric only).
  function normalize(saved, sport) {
    const order = list(sport);
    let keys = Array.isArray(saved) ? order.filter((k) => saved.includes(k)) : [];
    if (sport === "tri") keys = keys.slice(0, 1);
    keys = keys.slice(0, MAX_LANES);
    return keys.length ? keys : ["speed"];
  }

  const api = { MAX_LANES, DEFS, ICONS, BY_SPORT, list, info, button, value, weight, withValue, counts, select, normalize, fmtDuration };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.Metrics = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
