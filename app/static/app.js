(function () {
  "use strict";

  // Pure calculations live in calc.js (unit tested).
  const { fmtPace, windowValues, hexToRgb, symbolSize, quarterName } = Calc;

  const STORAGE_KEY = "laufanalyse.view";
  const SAVE_DELAY_MS = 300;
  const WHEEL_ZOOM_RATE = 0.01; // zoom factor = exp(delta * rate)
  const WHEEL_ZOOM_MAX = 12; // per frame: one mouse-wheel notch (~100) zooms ~1.13x; pinch stays smooth
  const GARMIN_ACTIVITY_URL = "https://connect.garmin.com/app/activity/";
  const OPEN_ALL_WITHOUT_ASKING = 10;
  const SYNC_CHECK_MS = 60 * 1000; // how often the page checks whether an auto-sync is due
  const DAY = 24 * 60 * 60 * 1000;
  const MONTHS = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
  const dayFormat = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });
  const shortDate = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit" });
  const dayMonth = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit" });
  const timeFormat = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const number1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const KCAL = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });
  const BODY_STRIP_NAMES = { week: "Woche", month: "Monat", quarter: "Quartal", year: "Jahr" };

  // Per sport: y metric (state.runs[].pace holds it), its axis and the strip's reference volumes.
  // inverse: smaller is faster and goes on top (paces); bike speed is not inverted (faster on top too).
  const SPORTS = {
    run: {
      label: "Laufen", one: "Lauf", many: "Läufe", each: "jeder Lauf", slug: "laufen",
      get axis() { return useGap() ? "Pace (min/km, höhenbereinigt)" : "Pace (min/km)"; },
      metric: "Pace", unit: "min/km", inverse: true,
      fmt: fmtPace, axisFmt: fmtPace, step: 0.25, pad: 0.1, slowPad: 0.75, minSpan: 0.25,
      weekRef: 5, monthRef: 20, quarterRef: 60, yearRef: 240, kmDigits: 0,
    },
    bike: {
      label: "Radfahren", one: "Fahrt", many: "Fahrten", each: "jede Fahrt", slug: "radfahren",
      axis: "Ø Geschwindigkeit (km/h)", metric: "Tempo", unit: "km/h", inverse: false,
      fmt: (v) => number1.format(v), axisFmt: (v) => String(Math.round(v)), step: 1, pad: 0.5, slowPad: 4, minSpan: 1,
      weekRef: 30, monthRef: 120, quarterRef: 360, yearRef: 1500, kmDigits: 0,
    },
    swim: {
      label: "Schwimmen", one: "Einheit", many: "Einheiten", each: "jede Einheit", slug: "schwimmen",
      axis: "Pace (min/100 m)", metric: "Pace", unit: "min/100 m", inverse: true,
      fmt: fmtPace, axisFmt: fmtPace, step: 1 / 12, pad: 0.05, slowPad: 0.3, minSpan: 0.1,
      weekRef: 1, monthRef: 4, quarterRef: 12, yearRef: 50, kmDigits: 1,
    },
    // Multisport: the three sports in lanes (LANES), volume in hours (refs in h).
    tri: {
      label: "Triathlon", one: "Einheit", many: "Einheiten", each: "jede Einheit", slug: "triathlon",
      axis: "", metric: "Tempo", unit: "", inverse: true,
      fmt: (v) => number1.format(v), axisFmt: (v) => String(v), step: 1, pad: 0, slowPad: 0, minSpan: 1,
      weekRef: 6, monthRef: 25, quarterRef: 75, yearRef: 300, kmDigits: 1,
    },
    // Body: a row per day (Body.parse), y = weight; the strips show Ø kcal per logged day.
    body: {
      label: "Körper", one: "Tag", many: "Tage", each: "jeder Tag", slug: "koerper",
      axis: "Gewicht (kg)", metric: "Gewicht", unit: "kg", inverse: false,
      fmt: (v) => number1.format(v), axisFmt: (v) => number1.format(v), step: 0.5, pad: 0.3, slowPad: 2, minSpan: 1,
      weekRef: 1500, monthRef: 1500, quarterRef: 1500, yearRef: 1500, kmDigits: 0,
    },
  };
  const SPORT_KEYS = ["run", "bike", "swim"];
  const TRI = "tri";
  const LANES = ["swim", "bike", "run"]; // top to bottom, in race order
  const LANE_GAP = 18;
  const ZONE_NAMES = ["<Z1", "Z1", "Z2", "Z3", "Z4", "Z5"];
  const isTri = () => state.sport === TRI;
  const BODY = "body";
  const isBody = () => state.sport === BODY;
  // The body tab has no heart rate: one band, one colour (the tab's), no zone key.
  const BODY_BAND = { key: "body", label: "Körper", lo: -Infinity, hi: Infinity };
  // Lanes under each other: triathlon (a lane per sport) or several metrics (a lane per metric).
  const isLanes = () => Boolean(state.lanes);
  // Running pace: grade adjusted (setting "gap", default on) or real.
  function useGap() {
    return store.settings.gap !== false; // only called once store exists
  }
  // The plot's y metric: the sport's own or the one picked in the left bar (Metrics.info).
  const sp = () => state.info || SPORTS[state.sport];

  const el = {
    chart: document.getElementById("chart"),
    stats: document.getElementById("stats"),
    empty: document.getElementById("empty"),
    sports: document.getElementById("sports"),
    presets: document.getElementById("presets"),
    source: document.getElementById("source"),
    sourceEdit: document.getElementById("source-edit"),
    sourceAlias: document.getElementById("source-alias"),
    levels: document.getElementById("group-levels"),
    reset: document.getElementById("reset"),
    popover: document.getElementById("popover"),
    popoverTitle: document.getElementById("popover-title"),
    popoverHint: document.getElementById("popover-hint"),
    popoverList: document.getElementById("popover-list"),
    popoverAll: document.getElementById("popover-all"),
    popoverClose: document.getElementById("popover-close"),
  };

  // Colours come from the CSS tokens of the active theme (theme.js / app.css) and are read again
  // whenever the theme changes.
  const theme = {};
  function readTheme() {
    const css = getComputedStyle(document.documentElement);
    const token = (name) => css.getPropertyValue(name).trim();
    Object.assign(theme, {
      light: Boolean(window.Theme && Theme.light),
      bg: token("--surface-0"),
      surface: token("--surface-1"),
      surface2: token("--surface-2"),
      border: token("--border"),
      grid: token("--grid"),
      text: token("--text-primary"),
      text2: token("--text-secondary"),
      muted: token("--text-muted"),
      accent: token("--accent"),
      accent2: token("--accent-2"),
      accent3: token("--accent-3"),
      accent4: token("--accent-4"),
      weekLine: token("--week-line"),
      // HR zones in Garmin's colours: [below Z1, Z1 .. Z5].
      zones: ["--hr-0", "--hr-1", "--hr-2", "--hr-3", "--hr-4", "--hr-5"].map(token),
      // Ramp over the five zone colours, filled in along the hue (only without personal zones).
      ramp: Calc.hueRamp(["--hr-1", "--hr-2", "--hr-3", "--hr-4", "--hr-5"].map(token)),
      zoneRamps: Calc.zoneRamps(["--hr-0", "--hr-1", "--hr-2", "--hr-3", "--hr-4", "--hr-5"].map(token)),
      sport: { swim: token("--sport-swim"), bike: token("--sport-bike"), run: token("--sport-run"), body: token("--sport-body") },
    });
    // The same gradients for HTML (zone table in the settings).
    theme.zoneRamps.forEach((c, i) => document.documentElement.style.setProperty(`--hr-ramp-${i}`, `linear-gradient(90deg, ${c.join(", ")})`));
    const accent = hexToRgb(theme.accent);
    theme.filler = `rgba(${accent.join(", ")}, 0.18)`;
    theme.volume = volumeRamp(theme.bg, theme.accent, theme.light);
    theme.volume2 = volumeRamp(theme.bg, theme.accent2 || theme.accent, theme.light);
    theme.volume3 = volumeRamp(theme.bg, theme.accent3 || theme.accent, theme.light);
    theme.volume4 = volumeRamp(theme.bg, theme.accent4 || theme.accent, theme.light);
  }

  // Sequential km ramp in the theme's accent hue (deliberately not the HR ramp): from close to the
  // background (little) to beyond the accent (much) - lighter on dark themes, darker on light ones.
  function volumeRamp(bg, accent, light) {
    const mix = (a, b, f) => {
      const x = hexToRgb(a);
      const y = hexToRgb(b);
      return `#${x.map((v, k) => Math.round(v + (y[k] - v) * f).toString(16).padStart(2, "0")).join("")}`;
    };
    const end = light ? "#000000" : "#ffffff";
    return [mix(bg, accent, 0.32), mix(bg, accent, 0.58), mix(bg, accent, 0.82), accent, mix(accent, end, light ? 0.4 : 0.4)];
  }
  readTheme();

  const state = {
    sport: "run",
    all: [], // every activity of every sport, parsed; switching sports needs no loading
    zonesBySport: {}, // effective HR zones per sport
    yWindows: {}, // y window per sport, absolute ({lo, hi, pinLo, pinHi}), for sports not shown
    series: [], // current series data (for the export)
    legend: [],
    runs: [], // activities of the current sport
    clusters: [],
    bounds: null, // { t, pace, hr } axis/scale extents
    outliers: 0, // runs slower than the pace extent
    dropped: [], // implausible activities left out entirely (Calc.outliers)
    xPct: [0, 100], // the time window, in percent of bounds.t (the plot shows it with a margin)
    yPct: [0, 100],
    // "Vergleich" in Entwicklung, per sport ({run: true, ...}); off by default. An old global
    // true (one switch for all) becomes on for every sport.
    compareBySport: (() => {
      const raw = Local.load("compareOn");
      if (raw === true) return { run: true, bike: true, swim: true, tri: true };
      return raw && typeof raw === "object" ? Object.fromEntries(Object.entries(raw).filter(([, v]) => v === true)) : {};
    })(),
    cmpRange: null, // the comparison period shown in the plot and slider (null: off or none)
    hrRange: null, // selected HR filter [lo, hi]; null = everything
    weeks: [], // weekly volume of all runs
    volumeRef: null, // weekly km shown with the lightest colour
    months: [], // monthly volume, shown in the strip when weeks get too narrow
    quarters: [], // quarterly volume
    years: [], // yearly volume, the thinnest bar
    yearRef: null,
    quarterRef: null,
    monthRef: null,
    rows: null, // y offsets of the visible strips below the plot (see stripRows)
    stripScale: 1, // strip heights, set with the grip between plot and strips (saved: "strips")
    zones: null, // personal Garmin HR zones {floors: [z1..z5]}
    bands: [], // HR bands (zones) used to split and connect points
    group: 1,
    hiddenBands: new Set(), // band keys switched off in the legend
    dataFrame: 0,
    statsFrame: 0,
    filtered: [],
    source: null,
    // Triathlon: per-lane HR bands (the sport's zones), zones filtered out (0 = below Z1), hours per
    // sport per strip block.
    laneBands: {},
    zonesOff: new Set(),
    // Left bar: metrics per sport ({run: ["speed", "hr"], ...}, saved), the lanes they make
    // ([{key, sport, metric, info, title, color}] or null for one plot) and their activities.
    metricSel: Local.load("metrics") || {},
    lanes: null,
    laneRuns: [],
    plotRuns: [], // one plot: the sport's activities with the metric's value as `pace`
    info: null,
    sig: "",
    split: { weeks: [], months: [], quarters: [], years: [] },
  };

  let chart = null;

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  // The Ø HF filter slider is gone: the whole HR range always (the ramp still colours the points).
  function hrRange() {
    return state.bounds.hr;
  }

  // Cached (reading clientWidth forces a layout, and this runs on every redraw); the chart's
  // ResizeObserver refreshes it.
  let chartWidth = 0;
  function isNarrow() {
    if (!chartWidth) chartWidth = el.chart.clientWidth;
    return chartWidth < 560;
  }

  function layout() {
    const narrow = isNarrow();
    const top = 64;
    const left = plotLeft();
    return {
      grid: Object.assign({ left, right: narrow ? 12 : 20, top, bottom: 116 + stripBelow() },
        isLanes() ? {} : sportTint(state.sport)),
      yZoom: { left: narrow ? 4 : 8, width: narrow ? 22 : 26, top, bottom: 72 + stripBelow() },
      // Time slider (HTML): a lane for window and comparison over the frame of the visible part.
      xZoom: { left, right: narrow ? 12 : 20, bottom: 12, height: 72 },
      // HR zones right-aligned like the triathlon's "HF-Zone" key, the Ø HF slider left of them.
      // Phones: the zones in a row of their own, names only (the bpm range is in the tooltip).
      visualMap: { right: 20, top: 14, itemHeight: 150 }, // hidden: colours only
      legend: narrow
        ? { right: 8, left: "auto", top: 18, formatter: (name) => name.split(" ")[0] }
        : { right: 20, left: "auto", top: 18, formatter: "{name}" },
      zoneLabel: narrow ? { right: 8 + zoneKeyWidth(true) + 6, top: 22 } : { right: 20 + zoneKeyWidth() - 62 + 8, top: 22 },
    };
  }

  // Plot's left edge: just enough for the widest y label (over the whole value range, so it doesn't
  // change while zooming) and "EZ" / "SB" beside the time bars.
  const Y_LABEL_GAP = 8;
  function yLabelWidth() {
    const b = state.bounds;
    if (!b) return 30;
    const axes = isLanes() && b.lanes ? state.lanes.map((lane) => [lane.info, b.lanes[lane.key]]) : [[sp(), b.pace]];
    return Math.ceil(Math.max(...axes.flatMap(([info, range]) => range.map((v) => textWidth(info.axisFmt(v))))));
  }
  function plotLeft() {
    return Math.max(36, Y_LABEL_GAP + yLabelWidth() + 6);
  }

  // Width of the zone key (legend + "HF-Zone" label), measured with the chart's font.
  let measureCtx = null;
  function textWidth(text) {
    if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
    measureCtx.font = `13px ${FONT}`;
    return measureCtx.measureText(text).width;
  }
  function zoneKeyWidth(short = false) {
    const names = (state.legend || []).map((n) => (short ? String(n).split(" ")[0] : String(n)));
    const items = names.reduce((w, n) => w + 14 + 5 + textWidth(n) + 10, 0);
    return Math.ceil(items + (short ? 0 : 62)); // 62: "HF-Zone" and its gap
  }

  // "HF-Zone" in front of the legend, as in the triathlon key.
  function zoneLabelGraphic(l) {
    if (isLanes()) return [];
    const title = axisTitle(l);
    const weight = weightTitle(l);
    if (!(state.legend || []).length) return [title, weight, { id: "zone-label", type: "text", invisible: true, style: { text: "" } }];
    return [title, weight, {
      id: "zone-label", type: "text", invisible: false, right: l.zoneLabel.right, top: l.zoneLabel.top,
      style: { text: "HF-Zone", fill: theme.text2, font: `13px ${FONT}` }, silent: true,
    }];
  }

  // What the y axis shows, in the plot's top left corner like the lane titles: a rotated title
  // beside the axis would cost plot width.
  function axisTitle(l) {
    return {
      id: "axis-title", type: "text", left: l.grid.left + 8, top: l.grid.top + 6, silent: true, z: 10,
      style: { text: sp().axis, fill: theme.sport[state.sport], font: `600 12px ${FONT}` },
    };
  }

  // The same for the weight curve's axis on the right.
  function weightTitle(l) {
    const on = weightOn();
    return {
      id: "weight-title", type: "text", right: l.grid.right + 8, top: l.grid.top + 6, silent: true, z: 10, invisible: !on,
      style: { text: on ? (isNarrow() ? "kg" : "Gewicht (kg)") : "", fill: theme.text, font: `600 12px ${FONT}` },
    };
  }

  // Triathlon: the plot area split into three lanes (swim, bike, run) with the grid's left/right.
  // Plot background lightly tinted in the sport's colour (a bit stronger on light themes, where a
  // faint tint vanishes on white): the triathlon lanes and the single-sport tabs share it.
  function sportTint(k) {
    const alpha = theme.light ? 0.09 : 0.08;
    return { show: true, borderWidth: 0, backgroundColor: `rgba(${hexToRgb(theme.sport[k]).join(", ")}, ${alpha})` };
  }

  function laneGrids(l, height = el.chart.clientHeight) {
    return Calc.lanes(l.grid.top, l.grid.bottom, height, state.lanes.length, LANE_GAP)
      .map((g, i) => Object.assign({ left: l.grid.left, right: l.grid.right, top: g.top, height: g.height }, sportTint(state.lanes[i].sport)));
  }

  // Lane titles with the unit in each lane's top left corner, in the sport's colour (the y axes
  // have no name of their own).
  function laneTitles(grids, unit = true) {
    return grids.map((g, i) => ({
      id: `lane-${state.lanes[i].key}`,
      type: "text",
      left: g.left + 8,
      top: g.top + 4,
      silent: true,
      z: 10,
      style: { text: [state.lanes[i].title, unit && state.lanes[i].info.unit].filter(Boolean).join(" · "), fill: theme.sport[state.lanes[i].sport], font: `600 12px ${FONT}` },
    }));
  }

  // Grid part of the option: one grid, or three lanes plus their titles.
  function gridOption(l = layout()) {
    if (!isLanes()) return { grid: l.grid };
    const grids = laneGrids(l);
    return { grid: grids, graphic: laneTitles(grids) };
  }

  // Volume below the plot: a week strip (colour = km, number when it fits) and under it a flat month
  // bar in a second accent colour. Clicking a block zooms the time window onto it (see blockClick).
  // Heights fall from the detail (weeks) to the context (years); switched-off units leave no gap.
  const STRIP_GAP = 10; // plot -> first strip: room for the grip that resizes the strips
  const STRIP_SCALE = [0.6, 2.5]; // grip range, 1 = the heights below
  const ROW_GAP = 3;
  const STRIPS = [
    { unit: "week", id: "weeks", h: 16, ramp: "volume", ref: "volumeRef", name: "Wochen-km" },
    { unit: "month", id: "months", h: 16, ramp: "volume2", ref: "monthRef", name: "Monats-km" },
    { unit: "quarter", id: "quarters", h: 16, ramp: "volume4", ref: "quarterRef", name: "Quartals-km" },
    { unit: "year", id: "years", h: 16, ramp: "volume3", ref: "yearRef", name: "Jahres-km" },
  ];
  const STRIP_BY_ID = Object.fromEntries(STRIPS.map((x) => [x.id, x]));

  function unitOn(unit) {
    return store.settings.units[unit] !== false;
  }

  // Setting "Zeitachse": all strips below the plot on/off (the units still drive presets etc.).
  function timelineOn() {
    return store.settings.timeline !== false;
  }

  function stripOn(unit) {
    return timelineOn() && unitOn(unit);
  }

  // {week: {y, h}, ...} for the switched-on units (y below the plot), below: their total height.
  function stripRows() {
    return timelineOn()
      ? Calc.stripRows(STRIPS, unitOn, state.stripScale, STRIP_GAP, ROW_GAP)
      : { below: 0 };
  }

  function stripBelow() {
    return (state.rows || stripRows()).below;
  }

  // Series data of the strips: [start, end, km, activities, index]; a switched-off unit is empty.
  function stripData() {
    return STRIPS.map((x) => ({ id: x.id, data: stripOn(x.unit) ? state[x.id].map((b, i) => [b.start, b.end, b.km, b.runs, i]) : [] }));
  }
  // Single quotes only: ECharts writes the family into SVG attributes as is (export).
  const FONT = getComputedStyle(document.body).fontFamily.replace(/"/g, "'");

  // The time axis as it is being laid out (the zoom state can lag a frame behind): visible span
  // and value -> pixel. null outside a chart render (e.g. the export, which shows everything).
  function xAxisNow() {
    try {
      const axis = chart && chart.getModel().getComponent("xAxis", 0).axis;
      if (!axis) return null;
      const [t0, t1] = axis.scale.getExtent();
      const [left, right] = axis.getExtent();
      return { span: t1 - t0, left: Math.min(left, right), right: Math.max(left, right), px: (t) => left + ((t - t0) / (t1 - t0)) * (right - left) };
    } catch (e) {
      return null;
    }
  }

  // Time axis labels. Under ~2.5 months days ("01.12."), else months - and then only at month
  // starts: ECharts also ticks mid-month, which would repeat "Jan 26". axisNow() gives the span
  // and, for the live chart, pixel positions: a label centred closer to the plot's edge than half
  // its width would hang outside and is left out.
  function timeLabel(axisNow) {
    return (v) => {
      const d = new Date(v);
      const axis = axisNow();
      if (axis && axis.px && (axis.px(v) < axis.left + 26 || axis.px(v) > axis.right - 26)) return "";
      if ((axis ? axis.span : Infinity) < 75 * DAY) return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.`;
      if (d.getDate() !== 1) return "";
      return `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
    };
  }

  // ECharts reuses a custom item's elements by position on every redraw and keeps any property a
  // new frame leaves out (e.g. a label's rotation). So every cell always returns the same elements
  // in the same order, each with all of its geometry set; unused ones are only hidden (`ignore`).
  const HIDDEN_RECT = { type: "rect", ignore: true, shape: { x: 0, y: 0, width: 0, height: 0, r: 2 }, style: {} };
  const HIDDEN_TEXT = { type: "text", ignore: true, silent: true, x: 0, y: 0, rotation: 0, style: { text: "" } };
  const HIDDEN_LINE = { type: "line", ignore: true, silent: true, shape: { x1: 0, y1: 0, x2: 0, y2: 0 }, style: {} };

  // Strip numbers: km of the sport, or hours (triathlon).
  function kmLabel(km) {
    if (isTri()) return Calc.hoursText(km);
    if (isBody()) return km > 0 ? KCAL.format(km) : "";
    return sp().kmDigits && km > 0 && km < 10 ? number1.format(km) : String(Math.round(km));
  }

  function volUnit() {
    return isTri() ? "h" : isBody() ? "kcal" : "km";
  }

  // Triathlon: hours per sport of strip block i (null otherwise).
  function splitOf(id, i) {
    return isTri() ? state.split[id][i] || null : null;
  }

  // One cell from x0 to x1 in a row {y, h, ramp, ref, split}: [rect, label]. labels: candidate texts,
  // longest first; the first that fits horizontally is shown, else (tall rows) rotated, else none.
  // Triathlon (split = hours per sport): [rect, swim, bike, run, label], the cell divided from top
  // to bottom by the sports' shares, stronger the more hours.
  function stripCell(cs, x0, x1, km, row, labels) {
    const tri = isTri();
    const left = Math.max(cs.x, x0);
    const right = Math.min(cs.x + cs.width, x1);
    if (right <= left) return tri ? [HIDDEN_RECT, HIDDEN_RECT, HIDDEN_RECT, HIDDEN_RECT, HIDDEN_TEXT] : [HIDDEN_RECT, HIDDEN_TEXT];
    const width = Math.max(0, right - left - 1);
    let shapes;
    let fill;
    let outline = null;
    if (tri) {
      const total = km > 0 ? km : 0;
      const rect = {
        type: "rect",
        ignore: false,
        cursor: "pointer",
        shape: { x: left + 0.5, y: row.y, width, height: row.h, r: 2 },
        style: total ? { fill: theme.surface2, stroke: null, lineWidth: 0 } : { fill: theme.surface2, stroke: theme.border, lineWidth: 1 },
      };
      const opacity = 0.45 + 0.55 * Math.min(1, total / (row.ref || 1));
      let y = row.y;
      const segs = LANES.map((k) => {
        const h = total && row.split ? (row.split[k] / total) * row.h : 0;
        const seg = {
          type: "rect",
          ignore: !(h > 0),
          silent: true,
          shape: { x: left + 0.5, y, width, height: Math.max(0, h), r: 0 },
          style: { fill: theme.sport[k], opacity, stroke: null, lineWidth: 0 },
        };
        y += h;
        return seg;
      });
      shapes = [rect].concat(segs);
      fill = total ? theme.text : theme.muted;
      outline = theme.bg;
    } else {
      const rgb = Calc.volumeColor(km, row.ref, row.ramp);
      shapes = [{
        type: "rect",
        ignore: false,
        cursor: "pointer",
        shape: { x: left + 0.5, y: row.y, width, height: row.h, r: 2 },
        style: rgb
          ? { fill: `rgb(${rgb.join(",")})`, stroke: null, lineWidth: 0 }
          : { fill: theme.surface2, stroke: theme.border, lineWidth: 1 },
      }];
      const light = rgb && rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114 > 140;
      fill = !rgb ? theme.muted : light ? "#14181a" : "#f4f3ef";
    }
    const px = row.h >= 24 ? 12 : row.h >= 14 ? 11 : row.h >= 11 ? 10 : 8;
    const text = (label, rotation, size) => ({
      type: "text",
      ignore: false,
      silent: true,
      x: left + width / 2,
      y: row.y + row.h / 2,
      rotation, // always set: 0 = horizontal, PI/2 = reads bottom to top
      style: Object.assign(
        { text: label, align: "center", verticalAlign: "middle", fill, font: `600 ${size}px ${FONT}` },
        outline ? { stroke: outline, lineWidth: 3 } : { stroke: null, lineWidth: 0 },
      ),
    });
    for (const label of labels) {
      if (width >= label.length * (px * 0.58) + 6) return shapes.concat(text(label, 0, px));
    }
    const short = labels[labels.length - 1];
    if (row.h >= 24 && width >= 11 && row.h >= short.length * 6.5 + 6) return shapes.concat(text(short, Math.PI / 2, 11));
    return shapes.concat(HIDDEN_TEXT);
  }

  // Week: [week line per lane, rect, label], always all of them. Narrow weeks keep their colour, without number.
  function renderWeek(params, api) {
    const cs = params.coordSys;
    const x0 = api.coord([api.value(0), state.bounds.pace[0]])[0];
    const x1 = api.coord([api.value(1), state.bounds.pace[0]])[0];
    // Week lines only when weeks are at least 6 px apart; zoomed out the strip alone shows the time.
    // Stacked lanes: the strips hang on the lowest lane, the line repeats in every lane above it
    // (all lanes are equally high, LANE_GAP apart).
    const show = x1 - x0 >= 6 && x0 >= cs.x && x0 <= cs.x + cs.width;
    const n = isLanes() ? state.lanes.length : 1;
    const lines = Array.from({ length: n }, (_, i) => {
      if (!show) return HIDDEN_LINE;
      const y = cs.y - (n - 1 - i) * (cs.height + LANE_GAP);
      return { type: "line", ignore: false, silent: true, shape: { x1: x0, y1: y, x2: x0, y2: y + cs.height }, style: { stroke: theme.weekLine, lineWidth: 1 } };
    });
    const r = state.rows.week;
    const row = { y: cs.y + cs.height + r.y, h: r.h, ramp: theme.volume, ref: state.volumeRef, split: splitOf("weeks", api.value(4)) };
    const km = api.value(2);
    return { type: "group", children: lines.concat(stripCell(cs, x0, x1, km, row, [kmLabel(km)])) };
  }

  // Candidate labels of a month/quarter/year block, longest first: "Jan 25 · 158 km", "Jan 25 · 158",
  // then the name (named) or the bare number. A block without volume (body: no kcal logged) shows
  // only its name, never "2022 ·  kcal".
  function blockLabels(name, km, named) {
    const v = kmLabel(km);
    if (!v) return [name];
    return named ? [`${name} · ${v} ${volUnit()}`, name] : [`${name} · ${v} ${volUnit()}`, `${name} · ${v}`, v];
  }

  // Month: [rect, label] in the flat bar below the weeks: "Jan 25 · 158", "158" or nothing.
  function renderMonth(params, api) {
    const cs = params.coordSys;
    const x0 = api.coord([api.value(0), state.bounds.pace[0]])[0];
    const x1 = api.coord([api.value(1), state.bounds.pace[0]])[0];
    const r = state.rows.month;
    const row = { y: cs.y + cs.height + r.y, h: r.h, ramp: theme.volume2, ref: state.monthRef, split: splitOf("months", api.value(4)) };
    const km = api.value(2);
    const d = new Date(api.value(0));
    const name = `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
    return { type: "group", children: stripCell(cs, x0, x1, km, row, blockLabels(name, km)) };
  }

  // Quarter: [rect, label]: "Q4 25 · 412 km", "Q4 25" or nothing.
  function renderQuarter(params, api) {
    const cs = params.coordSys;
    const x0 = api.coord([api.value(0), state.bounds.pace[0]])[0];
    const x1 = api.coord([api.value(1), state.bounds.pace[0]])[0];
    const r = state.rows.quarter;
    const row = { y: cs.y + cs.height + r.y, h: r.h, ramp: theme.volume4, ref: state.quarterRef, split: splitOf("quarters", api.value(4)) };
    const km = api.value(2);
    const name = quarterName(api.value(0), true);
    return { type: "group", children: stripCell(cs, x0, x1, km, row, blockLabels(name, km, true)) };
  }

  // Year: [rect, label] in the thinnest bar at the bottom: "2025 · 1234 km", "2025" or nothing.
  function renderYear(params, api) {
    const cs = params.coordSys;
    const x0 = api.coord([api.value(0), state.bounds.pace[0]])[0];
    const x1 = api.coord([api.value(1), state.bounds.pace[0]])[0];
    const r = state.rows.year;
    const row = { y: cs.y + cs.height + r.y, h: r.h, ramp: theme.volume3, ref: state.yearRef, split: splitOf("years", api.value(4)) };
    const km = api.value(2);
    const year = String(new Date(api.value(0)).getFullYear());
    return { type: "group", children: stripCell(cs, x0, x1, km, row, blockLabels(year, km, true)) };
  }

  function renderVolumeKey() {
    const key = document.getElementById("volume-key");
    if (!state.volumeRef) { key.hidden = true; return; }
    const tri = isTri();
    for (const x of STRIPS) {
      const name = key.querySelector(`[data-unit="${x.unit}"] .volume-key__name`);
      if (!name.dataset.km) name.dataset.km = name.textContent;
      name.textContent = isBody() ? `${BODY_STRIP_NAMES[x.unit]} Ø kcal` : name.dataset.km;
      key.querySelector(`[data-ramp="${x.unit}"]`).style.background = `linear-gradient(90deg, ${theme[x.ramp].join(", ")})`;
      key.querySelector(`[data-max="${x.unit}"]`).textContent = `${Math.round(state[x.ref] || 0)}+`;
      key.querySelector(`[data-unit="${x.unit}"]`).hidden = tri || !unitOn(x.unit);
    }
    // Triathlon: the strips show hours in the sport colours.
    const sports = key.querySelector('[data-unit="sports"]');
    sports.hidden = !tri;
    for (const chip of sports.querySelectorAll("[data-sport] i")) chip.style.background = theme.sport[chip.parentNode.dataset.sport];
    key.hidden = false;
  }

  // "6,5 h · 5 Einheiten" plus the hours per sport (triathlon), else "42,0 km · 5 Läufe".
  function volLine(b, split) {
    if (isBody()) return `<span>Ø <b>${KCAL.format(b.km)}</b> kcal je Tag · ${b.runs} ${b.runs === 1 ? "Tag" : "Tage"} erfasst</span>`;
    if (!isTri()) return `<span><b>${number1.format(b.km)}</b> km · ${b.runs} ${b.runs === 1 ? sp().one : sp().many}</span>`;
    const parts = LANES.filter((k) => split && split[k] > 0).map((k) => `${SPORTS[k].label} ${Calc.hoursText(split[k])} h`);
    return `<span><b>${Calc.hoursText(b.km)}</b> h · ${b.runs} ${b.runs === 1 ? "Einheit" : "Einheiten"}</span>`
      + (parts.length ? `<span>${parts.join(" · ")}</span>` : "");
  }

  function weekTooltip(params) {
    const w = state.weeks[params.value[4]];
    if (!w) return "";
    const { week, year } = RunCluster.isoWeek(w.start);
    const last = new Date(w.end - DAY / 2);
    return `<div class="tt"><strong>KW ${week}/${year}</strong>`
      + `<span>${shortDate.format(w.start)} – ${shortDate.format(last)}</span>`
      + volLine(w, splitOf("weeks", params.value[4]))
      + `<span class="tt__hint">${blockHint("weeks", w.start, "diese Woche")}</span></div>`;
  }

  function monthTooltip(params) {
    const m = state.months[params.value[4]];
    if (!m) return "";
    const d = new Date(m.start);
    const weeks = (m.end - m.start) / (7 * DAY);
    return `<div class="tt"><strong>${MONTHS[d.getMonth()]} ${d.getFullYear()}</strong>`
      + volLine(m, splitOf("months", params.value[4]))
      + (isBody() ? "" : `<span>Ø ${number1.format(m.km / weeks)} ${volUnit()} je Woche</span>`)
      + `<span class="tt__hint">${blockHint("months", m.start, "diesen Monat")}</span></div>`;
  }

  function quarterTooltip(params) {
    const q = state.quarters[params.value[4]];
    if (!q) return "";
    const end = Math.min(q.end, Date.now());
    const weeks = Math.max(1, (end - q.start) / (7 * DAY));
    const partial = end < q.end ? " (bisher)" : "";
    return `<div class="tt"><strong>${quarterName(q.start)}${partial}</strong>`
      + `<span>${shortDate.format(q.start)} – ${shortDate.format(q.end - DAY / 2)}</span>`
      + volLine(q, splitOf("quarters", params.value[4]))
      + (isBody() ? "" : `<span>Ø ${number1.format(q.km / weeks)} ${volUnit()} je Woche</span>`)
      + `<span class="tt__hint">${blockHint("quarters", q.start, "dieses Quartal")}</span></div>`;
  }

  function yearTooltip(params) {
    const y = state.years[params.value[4]];
    if (!y) return "";
    const year = new Date(y.start).getFullYear();
    // The running year only counts up to today, so its weekly mean is over the weeks so far.
    const end = Math.min(y.end, Date.now());
    const weeks = Math.max(1, (end - y.start) / (7 * DAY));
    const partial = end < y.end ? " (bisher)" : "";
    return `<div class="tt"><strong>${year}${partial}</strong>`
      + volLine(y, splitOf("years", params.value[4]))
      + (isBody() ? "" : `<span>Ø ${number1.format(y.km / weeks)} ${volUnit()} je Woche</span>`)
      + `<span class="tt__hint">${blockHint("years", y.start, "dieses Jahr")}</span></div>`;
  }

  function tooltip(params) {
    if (params.seriesId === "weeks") return weekTooltip(params);
    if (params.seriesId === "months") return monthTooltip(params);
    if (params.seriesId === "quarters") return quarterTooltip(params);
    if (params.seriesId === "years") return yearTooltip(params);
    if (!String(params.seriesId).startsWith("pts-")) return "";
    const c = state.clusters[params.value[4]];
    if (!c) return "";
    const lane = c.lane != null ? state.lanes[c.lane] : null;
    const bands = lane ? state.laneBands[lane.key] : state.bands;
    const band = bands[c.band];
    const zone = band ? `<span><svg class="tt__zone" aria-hidden="true"><rect width="100%" height="100%" fill="${pointColor(bands, c.band, c.hr)}"/></svg>${escapeHtml(bandName(band))}</span>` : "";
    const step = c.hrStep ? `<span>HF-Gruppe ${c.hrStep} bpm</span>` : "";
    const s = lane ? lane.info : sp();
    const metric = lane ? lane.metric : selectedMetrics()[0];
    const unit = s.unit ? ` ${s.unit}` : "";
    if ((lane ? lane.sport : state.sport) === BODY) return bodyTooltip(c, s, unit);
    if (c.n === 1) {
      const r = c.members[0];
      const base = r.base || r;
      const own = SPORTS[r.sport];
      let line;
      if (metric === "speed") {
        // The other running pace, when it differs noticeably (hilly runs).
        const other = useGap() ? r.realPace : r.gapPace;
        const real = r.sport === "run" && Number.isFinite(other) && Math.abs(other - r.pace) * 60 >= 2
          ? ` <span>(${useGap() ? "real" : "höhenbereinigt"} ${fmtPace(other)})</span>` : "";
        line = `<span>${s.metric} <b>${s.fmt(r.pace)}</b>${unit}${real}</span>`;
      } else {
        const extra = metric === "pc" && Number.isFinite(r.pcEnd) ? ` <span>(am Ende ${s.fmt(r.pcEnd)})</span>` : "";
        line = `<span>${s.metric} <b>${s.fmt(r.pace)}</b>${unit}${extra}</span>`
          + `<span>${own.metric} <b>${own.fmt(base.pace)}</b> ${own.unit}</span>`;
      }
      return `<div class="tt"><strong>${escapeHtml(dayFormat.format(r.t))}</strong>`
        + `<span>${escapeHtml(r.name)}</span>${line}`
        + (metric === "hr" ? "" : `<span>Ø HF <b>${Math.round(r.hr)}</b> bpm</span>`) + zone + step
        + `<span>${number1.format(r.distance)} km</span>${weightText(c.t)}${clickHint(1)}</div>`;
    }
    const many = lane ? SPORTS[lane.sport].many : s.many;
    return `<div class="tt"><strong>${c.n} ${many} · ${shortDate.format(c.tMin)} – ${shortDate.format(c.tMax)}</strong>`
      + `<span>Ø ${s.metric.replace(/^Ø /, "")} <b>${s.fmt(c.pace)}</b>${unit} (${s.fmt(c.paceMin)}–${s.fmt(c.paceMax)})</span>`
      + (metric === "hr" ? "" : `<span>Ø HF <b>${Math.round(c.hr)}</b> bpm (${Math.round(c.hrMin)}–${Math.round(c.hrMax)})</span>`) + zone + step
      + `<span>Ø ${number1.format(c.distance)} km je ${s.one} · ${number1.format(c.totalDistance)} km gesamt</span>${weightText(c.t)}${clickHint(c.n)}</div>`;
  }

  function weightText(t) {
    const kg = weightOn() ? Weight.at(body.trend, t) : null;
    return kg == null ? "" : `<span>Gewicht <b>${number1.format(kg)}</b> kg <span>(Ø 7 Tage)</span></span>`;
  }

  // Körper: the day with all its values, or a group of days with the plotted value's mean.
  function bodyTooltip(c, s, unit) {
    const fmt = (v, d = 0) => (Number.isFinite(v) ? new Intl.NumberFormat("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d }).format(v) : null);
    if (c.n === 1) {
      const r = c.members[0].base || c.members[0];
      const parts = [
        r.weight != null && `<span>Gewicht <b>${fmt(r.weight, 1)}</b> kg</span>`,
        r.bodyFat != null && `<span>Körperfett <b>${fmt(r.bodyFat, 1)}</b> %</span>`,
        r.kcal != null && `<span>Kalorien <b>${KCAL.format(r.kcal)}</b> kcal</span>`,
        [r.protein, r.carbs, r.fat].some((v) => v != null)
          && `<span>Protein <b>${fmt(r.protein) || "–"}</b> g · KH <b>${fmt(r.carbs) || "–"}</b> g · Fett <b>${fmt(r.fat) || "–"}</b> g</span>`,
      ].filter(Boolean);
      return `<div class="tt"><strong>${escapeHtml(dayFormat.format(r.t))}</strong>${parts.join("")}</div>`;
    }
    return `<div class="tt"><strong>${c.n} Tage · ${shortDate.format(c.tMin)} – ${shortDate.format(c.tMax)}</strong>`
      + `<span>Ø ${s.metric} <b>${s.fmt(c.pace)}</b>${unit} (${s.fmt(c.paceMin)}–${s.fmt(c.paceMax)})</span></div>`;
  }

  function clickHint(n) {
    if (state.source !== "garmin") return "";
    return `<span class="tt__hint">Klick: ${n === 1 ? "in Garmin öffnen" : `${n} Aktivitäten in Garmin öffnen`}</span>`;
  }

  function activityUrl(run) {
    return /^\d+$/.test(String(run.id)) ? GARMIN_ACTIVITY_URL + run.id : null;
  }

  // Browsers usually allow one new tab per click; further ones may be blocked as pop-ups.
  function openInTabs(runs) {
    let blocked = 0;
    for (const run of runs) {
      const url = activityUrl(run);
      if (!url) continue;
      const tab = window.open(url, "_blank");
      if (tab) tab.opener = null;
      else blocked += 1;
    }
    return blocked;
  }

  function hidePopover() {
    el.popover.hidden = true;
    el.popoverList.replaceChildren();
  }

  function showPopover(runs, point, hint) {
    chart.dispatchAction({ type: "hideTip" });
    const linked = runs.filter(activityUrl);
    const ps = SPORTS[(linked[0] && linked[0].sport) || (isTri() ? "run" : state.sport)];
    el.popoverTitle.textContent = `${linked.length} ${ps.many}`;
    el.popoverHint.textContent = hint || "";
    el.popoverHint.hidden = !hint;
    el.popoverList.replaceChildren(...linked.map((run) => {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = activityUrl(run);
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.append(dayFormat.format(run.t));
      const meta = document.createElement("span");
      const mi = Metrics.info(run.metric || "speed", run.sport, SPORTS[run.sport]);
      meta.textContent = `${mi.fmt(run.pace)}${mi.unit ? ` ${mi.unit}` : ""} · ${Math.round(run.hr)} bpm`;
      a.append(meta);
      li.append(a);
      return li;
    }));
    el.popoverAll.textContent = `Alle ${linked.length} öffnen`;
    el.popoverAll.onclick = () => {
      const blocked = openInTabs(linked);
      if (blocked) {
        el.popoverHint.textContent = `${blocked} Tabs wurden blockiert. Pop-ups für diese Seite erlauben und erneut versuchen.`;
        el.popoverHint.hidden = false;
      } else {
        hidePopover();
      }
    };
    el.popover.hidden = false;
    const box = el.popover.getBoundingClientRect();
    const x = Math.min(window.innerWidth - box.width - 16, Math.max(16, point[0] + 12));
    const y = Math.min(window.innerHeight - box.height - 16, Math.max(16, point[1] + 12));
    el.popover.style.left = `${x}px`;
    el.popover.style.top = `${y}px`;
    el.popoverAll.focus();
  }

  let pressAt = null;

  // ---- Click on a week or month block: zoom the time window onto it, again: back ----

  const ZOOM_MS = 220;
  let zoomAnim = 0;
  let zoomUntil = 0; // datazoom events before this time come from the animation

  function blockKey(series, start) {
    return `${series}:${start}`;
  }

  function blockHint(series, start, what) {
    return state.block && state.block.key === blockKey(series, start) ? "Klick: zurück zur vorherigen Ansicht" : `Klick: auf ${what} zoomen`;
  }

  // Glides the time window to `to` (percent) in a short ease-out; instant with reduced motion.
  function animateWindow(to) {
    cancelAnimationFrame(zoomAnim);
    const from = state.xPct.slice();
    const reduce = reduceMotion();
    const t0 = performance.now();
    zoomUntil = t0 + 100; // from now on, not only from the first frame ("Gesamt" keeps its way back)
    const step = (now) => {
      const f = reduce ? 1 : Math.min(1, (now - t0) / ZOOM_MS);
      const e = 1 - (1 - f) ** 3;
      zoomUntil = performance.now() + 100;
      setWindowPct([from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e]);
      if (f < 1) zoomAnim = requestAnimationFrame(step);
    };
    zoomAnim = requestAnimationFrame(step);
  }

  // ---- Block zoom: a strip block (calendar week/month/quarter/year) or a header preset (the
  // last 7 days / month / 3 months / 12 months up to today). Both share state.block:
  // { key (strip block or null), unit, anchor: [a, b], n (steps by the arrows), calendar,
  //   restore (window before the first block zoom), opened (the block click opened Entwicklung) }.
  const PRESET = {
    week: { name: "Woche", abbr: "Wo.", last: "die letzten 7 Tage", back: "eine Woche" },
    month: { name: "Monat", abbr: "Mon.", last: "den letzten Monat", back: "einen Monat" },
    quarter: { name: "Quartal", abbr: "Qu.", last: "die letzten 3 Monate", back: "ein Quartal" },
    year: { name: "Jahr", abbr: "Jahr", last: "die letzten 12 Monate", back: "ein Jahr" },
  };
  const STRIP_OF = Object.fromEntries(STRIPS.map((x) => [x.unit, x.id]));
  const BLOCK_MARGIN = { year: 30, quarter: 7, month: 3, week: 1 }; // days of plot on each side

  const shiftUnit = Calc.shiftUnit;
  const blockRange = Calc.blockRange;

  // Where the presets end: the end of today, or the last day of the axis if that is earlier.
  function presetEnd() {
    return Calc.presetEnd(Date.now(), state.bounds.t[1]);
  }

  // An arrow step is possible while the range still touches the data and does not start after today.
  function canStep(b, dir) {
    return Calc.canStep(b, dir, state.bounds.t[0], presetEnd());
  }

  function pctOf(t) {
    return Calc.pctOf(t, state.bounds.t);
  }

  function showBlock() {
    const [a, z] = blockRange(state.block);
    animateWindow([pctOf(a), pctOf(z)]);
    renderPresets();
  }

  function zoomBlock(next) {
    viewManual = null; // the view fits the new window
    const prev = state.block;
    // The start point stays until it is restored or the window is moved by hand.
    state.block = Object.assign({ n: 0, restore: prev ? prev.restore : state.xPct.slice(), opened: prev ? prev.opened : false }, next);
    showBlock();
  }

  function restoreBlock() {
    viewManual = null;
    const { restore, opened } = state.block;
    state.block = null;
    animateWindow(restore);
    if (opened && window.Panel && Panel.isOpen("insights")) Panel.close();
    renderPresets();
  }

  function blockClick(params) {
    const strip = STRIP_BY_ID[params.seriesId];
    const item = state[strip.id][params.value[4]];
    if (!item) return;
    const key = blockKey(strip.id, item.start);
    // Zoomed in, "Entwicklung" opens with that week/month/quarter/year; the same block again zooms
    // back and closes the panel, if the block click opened it.
    if (state.block && state.block.key === key) {
      restoreBlock();
      return;
    }
    const opened = Boolean(state.block && state.block.opened) || !(window.Panel && Panel.isOpen("insights"));
    zoomBlock({ key, unit: strip.unit, anchor: [item.start, item.end], calendar: true, n: 0, opened });
    if (window.Panel) Panel.open("insights");
  }

  // Header preset: zoom to the latest unit up to today; the same preset again zooms back.
  function presetClick(unit) {
    if (!chart || !state.bounds) return;
    if (state.block && state.block.unit === unit) {
      restoreBlock();
      return;
    }
    const end = presetEnd();
    zoomBlock({ key: null, unit, anchor: [shiftUnit(end, unit, -1), end], calendar: false, n: 0 });
  }

  // From "Entwicklung" (Vorwoche … Vorjahr): the window becomes the last unit up to the end of
  // the active rolling preset (after arrow steps) or up to today; the preset button shows it.
  function zoomUnit(unit) {
    if (!chart || !state.bounds || !unitOn(unit)) return;
    const b = state.block;
    if (b && b.unit === unit && !b.calendar) return;
    const end = b && !b.calendar ? blockRange(b)[1] : presetEnd();
    zoomBlock({ key: null, unit, anchor: [shiftUnit(end, unit, -1), end], calendar: false, n: 0 });
  }

  // "Gesamt": the window becomes the whole history; again (while it still shows all): back.
  let allRestore = null;
  function isAll() {
    return !state.block && state.xPct[0] <= 0.01 && state.xPct[1] >= 99.99;
  }
  function coversAxis([a, b]) {
    const [lo, hi] = axisT();
    return a <= lo + DAY && b >= hi - DAY;
  }
  function allClick() {
    if (!chart || !state.bounds) return;
    rememberBar("win");
    rememberBar("view");
    // Everything is in the window, but the plot is zoomed in by hand: first show it all.
    const zoomedIn = isAll() && viewManual && !coversAxis(viewManual);
    viewManual = null;
    if (zoomedIn) {
      applyView(true);
    } else if (isAll()) {
      if (allRestore) animateWindow(allRestore);
      allRestore = null;
    } else {
      allRestore = state.block ? state.block.restore : state.xPct.slice();
      state.block = null;
      animateWindow([0, 100]);
    }
    renderPresets();
  }

  function presetStep(dir) {
    const b = state.block;
    if (!b || !canStep(b, dir)) return;
    b.n += dir;
    if (b.calendar) b.key = blockKey(STRIP_OF[b.unit], blockRange(b)[0]);
    showBlock();
  }

  const { blockLabel, blockLabelShort } = Calc;

  function renderPresets() {
    if (!el.presets) return;
    el.presets.hidden = !(chart && state.bounds && state.runs.length);
    const b = state.block;
    const all = isAll();
    // Moved away from "Gesamt" by hand (not by its own glide): nothing to go back to.
    if (!all && allRestore && performance.now() > zoomUntil) allRestore = null;
    for (const box of el.presets.querySelectorAll(".preset")) {
      const unit = box.dataset.unit;
      if (unit === "all") {
        box.classList.toggle("is-active", all);
        const main = box.querySelector(".preset__main");
        main.setAttribute("aria-pressed", String(all));
        const tip = all ? (allRestore ? "Gesamt: zurück zur vorherigen Ansicht" : "Zeigt die komplette Historie") : "Auf die komplette Historie zoomen";
        if (main.title !== tip) main.title = tip;
        continue;
      }
      const active = Boolean(b && b.unit === unit);
      box.hidden = !unitOn(unit);
      box.classList.toggle("is-active", active);
      const main = box.querySelector(".preset__main");
      main.setAttribute("aria-pressed", String(active));
      const label = active ? blockLabel(b) : PRESET[unit].name;
      // Inactive names are abbreviated on very narrow screens while another preset shows its range.
      const short = active ? blockLabelShort(b) : PRESET[unit].abbr !== PRESET[unit].name ? PRESET[unit].abbr : null;
      const text = box.querySelector(".preset__text");
      if (text.dataset.label !== label || text.dataset.short !== String(short)) {
        text.dataset.label = label;
        text.dataset.short = String(short);
        const long = document.createElement("span");
        long.textContent = label;
        if (short) {
          long.className = "preset__long";
          const sh = document.createElement("span");
          sh.className = "preset__short";
          sh.textContent = short;
          text.replaceChildren(long, sh);
        } else {
          text.replaceChildren(long);
        }
      }
      const tip = active ? `${PRESET[unit].name}: zurück zur vorherigen Ansicht` : `Auf ${PRESET[unit].last} bis heute zoomen`;
      if (main.title !== tip) main.title = tip;
      for (const step of box.querySelectorAll("[data-step]")) {
        step.hidden = !active;
        step.disabled = !active || !canStep(b, Number(step.dataset.step));
      }
    }
  }

  function onPointClick(params) {
    const e = params.event && params.event.event;
    // A drag that started on a point or block pans the chart; it is not a click.
    if (pressAt && e && Math.hypot(e.clientX - pressAt[0], e.clientY - pressAt[1]) > 4) return;
    if (STRIP_BY_ID[params.seriesId]) {
      blockClick(params);
      return;
    }
    if (state.source !== "garmin" || !String(params.seriesId).startsWith("pts-")) return;
    const cluster = state.clusters[params.value[4]];
    if (!cluster) return;
    const point = e ? [e.clientX, e.clientY] : [window.innerWidth / 2, window.innerHeight / 2];
    const runs = cluster.members.filter(activityUrl);
    if (!runs.length) return;
    if (runs.length > OPEN_ALL_WITHOUT_ASKING) {
      showPopover(runs, point, "");
      return;
    }
    hidePopover();
    const blocked = openInTabs(runs);
    if (blocked) {
      showPopover(runs, point, `Der Browser hat ${blocked} von ${runs.length} Tabs blockiert. Pop-ups für diese Seite erlauben oder einzeln öffnen.`);
    }
  }

  function bandName(band) {
    if (!band.key.startsWith("z")) return `${band.label} bpm`; // fixed bands already name their range
    if (band.lo === -Infinity) return `${band.label} (<${band.hi})`;
    if (band.hi === Infinity) return `${band.label} (≥${band.lo})`;
    return `${band.label} (${band.lo}–${band.hi - 1})`;
  }

  // Colour of an HR value on the same ramp the visualMap uses.
  function rampColor(hr) {
    const [lo, hi] = state.bounds.hr;
    return `rgb(${Calc.rampAt(theme.ramp, (hr - lo) / (hi - lo)).join(",")})`;
  }

  // Zone bands (z0..z5) in the zone's Garmin colour; fixed 10-bpm bands on the ramp.
  function bandColor(band) {
    if (band.key === BODY_BAND.key) return theme.sport.body;
    const z = /^z([0-5])$/.exec(band.key);
    if (z) return zoneColor(Number(z[1]));
    const [lo, hi] = state.bounds.hr;
    const a = Math.max(lo, band.lo);
    const b = Math.min(hi, band.hi);
    return rampColor((a + b) / 2);
  }

  // Each zone has its own gradient: a point's colour shows how high its HR lies inside the zone.
  function pointColor(bands, i, hr) {
    const z = /^z([0-5])$/.exec(bands[i] ? bands[i].key : "");
    if (!z || !(hr > 0)) return bands[i] ? bandColor(bands[i]) : theme.muted;
    return `rgb(${Calc.rampAt(theme.zoneRamps[Number(z[1])], Calc.zonePos(bands, i, hr)).join(",")})`;
  }

  // A zone's gradient (low -> high HR) for the colour keys.
  function zoneGradient(i) {
    const c = theme.zoneRamps[i];
    return new echarts.graphic.LinearGradient(0, 0, 1, 0, c.map((color, k) => ({ offset: k / (c.length - 1), color })));
  }

  function legendData() {
    return state.bands.map((band) => ({ name: bandName(band), z: /^z([0-5])$/.exec(band.key) }))
      .filter((x) => state.legend.includes(x.name))
      .map(({ name, z }) => ({ name, itemStyle: Object.assign({ opacity: 1 }, z && { color: zoneGradient(Number(z[1])) }) })); // opacity 1: the key stays while a line is isolated
  }

  // Series 0: faint single runs; then per HR band one scatter (points) and one line (trend).
  function seriesDefs() {
    const defs = [
      {
        id: "context",
        type: "scatter",
        data: [],
        symbolSize: 5,
        silent: true,
        z: 1,
        itemStyle: { color: theme.muted, opacity: 0.35 },
      },
    ];
    state.bands.forEach((band, i) => {
      const name = bandName(band);
      const color = bandColor(band);
      defs.push({
        id: `pts-${band.key}`,
        name,
        type: "scatter",
        data: [],
        symbolSize,
        z: 3,
        color,
        // Nearly opaque (saturated colours) with a surface ring, so overlapping points stay apart.
        itemStyle: Object.assign({ opacity: 0.95, borderColor: theme.surface, borderWidth: 1 },
          zoneBands() ? { color: (p) => pointColor(state.bands, i, p.value && p.value[3]) } : {}),
        emphasis: { scale: 1.35, itemStyle: { borderColor: theme.text, borderWidth: 2 } },
      });
      defs.push({
        id: `line-${band.key}`,
        name,
        type: "line",
        data: [],
        z: 2,
        silent: true,
        symbol: "none",
        color,
        lineStyle: { color, width: 2, opacity: 0.9 },
        emphasis: { disabled: true },
      });
    });
    return defs.concat(stripDefs(0));
  }

  // The four strip series, drawn below the grid of axis index `axis` (triathlon: the lowest lane).
  function stripDefs(axis) {
    const renderers = { weeks: renderWeek, months: renderMonth, quarters: renderQuarter, years: renderYear };
    return STRIPS.map((x) => ({
      id: x.id,
      type: "custom",
      renderItem: renderers[x.id],
      data: [],
      xAxisIndex: axis,
      yAxisIndex: axis,
      encode: { x: [0, 1] },
      clip: false, // the strips sit below the plot; the renderers clip horizontally themselves
      z: 0,
    }));
  }

  // ---- Triathlon: one lane per sport, points coloured and filtered by HR zone ----

  // <Z1 .. Z5 in Garmin's zone colours (faint grey, grey, blue, green, orange, red), the same
  // everywhere a zone shows.
  function zoneColor(i) {
    return theme.zones[i];
  }

  // The zone filter's state as the piecewise visualMap wants it (keys: piece index).
  function zoneSelected() {
    return Object.fromEntries(ZONE_NAMES.map((_, i) => [String(i), !state.zonesOff.has(i)]));
  }

  // The sport's zones; without Garmin zones for it, those from the max HR (the filter needs zones).
  function laneZones(k) {
    return state.zonesBySport[k] || Local.zonesFromMax(store.settings.maxHr);
  }

  // Per lane: context dots, then per zone points and line (13 series), then the strips.
  function triSeriesDefs() {
    const defs = [];
    state.lanes.forEach((lane, li) => {
      const k = lane.key;
      const axes = { xAxisIndex: li, yAxisIndex: li };
      defs.push(Object.assign({ id: `context-${k}`, type: "scatter", data: [], symbolSize: 5, silent: true, z: 1, itemStyle: { color: theme.muted, opacity: 0.35 } }, axes));
      ZONE_NAMES.forEach((zone, z) => {
        const color = lane.sport === BODY ? theme.sport.body : zoneColor(z);
        const name = `${lane.title} ${zone}`;
        defs.push(Object.assign({
          id: `pts-${k}-z${z}`, name, type: "scatter", data: [], symbolSize, z: 3, color,
          itemStyle: { opacity: 0.95, borderColor: theme.surface, borderWidth: 1, color: lane.sport === BODY ? color : (p) => pointColor(state.laneBands[k], z, p.value && p.value[3]) },
          emphasis: { scale: 1.35, itemStyle: { borderColor: theme.text, borderWidth: 2 } },
        }, axes));
        defs.push(Object.assign({
          id: `line-${k}-z${z}`, name, type: "line", data: [], z: 2, silent: true, symbol: "none", color,
          lineStyle: { color, width: 2, opacity: 0.9 }, emphasis: { disabled: true },
        }, axes));
      });
    });
    return defs.concat(stripDefs(state.lanes.length - 1));
  }

  function tooltipOption() {
    return {
      trigger: "item",
      confine: true,
      backgroundColor: theme.surface2,
      borderColor: theme.border,
      textStyle: { color: theme.text, fontSize: 14 },
      formatter: tooltip,
    };
  }

  function triOption() {
    const b = state.bounds;
    const l = layout();
    const narrow = isNarrow();
    const grids = laneGrids(l);
    const lanes = state.lanes;
    const all = lanes.map((_, i) => i);
    return {
      animation: false,
      backgroundColor: "transparent",
      textStyle: { fontFamily: FONT, color: theme.text2 },
      grid: grids,
      graphic: laneTitles(grids),
      xAxis: lanes.map((k, i) => ({
        type: "time",
        gridIndex: i,
        min: axisT()[0],
        max: axisT()[1],
        axisLine: { lineStyle: { color: theme.border } },
        ...vLineOption(),
        // Dates only under the lowest lane (above the strips).
        axisLabel: i === lanes.length - 1
          ? { margin: stripBelow() + 8, color: theme.text2, fontSize: 13, hideOverlap: true, formatter: timeLabel(xAxisNow) }
          : { show: false },
      })),
      yAxis: lanes.map((lane, i) => {
        const s = lane.info;
        return {
          type: "value",
          gridIndex: i,
          min: b.lanes[lane.key][0],
          max: b.lanes[lane.key][1],
          inverse: s.inverse, // faster on top in every lane
          splitNumber: 3,
          name: "", // the unit stands in the lane title
          nameLocation: "middle",
          nameTextStyle: { color: theme.text2, fontSize: 12 },
          axisLine: { show: false },
          splitLine: gridLineStyle(),
          axisLabel: { color: theme.text2, fontSize: 12, showMinLabel: false, showMaxLabel: false, formatter: s.axisFmt },
        };
      }),
      dataZoom: [
        Object.assign({}, zoomStyleOf(), l.xZoom, {
          id: "dzX",
          type: "slider",
          show: false, // the time slider is HTML (#time-slider): window and comparison bands
          xAxisIndex: all,
          startValue: targetView()[0],
          endValue: targetView()[1],
          minValueSpan: 7 * DAY,
          labelFormatter: (v) => shortDate.format(v),
        }),
        { id: "inX", type: "inside", xAxisIndex: all, filterMode: "none", throttle: 0, minValueSpan: 7 * DAY, zoomOnMouseWheel: false, moveOnMouseMove: true, moveOnMouseWheel: false },
      ],
      // Zone filter and colour key in one: each sport with its own zones; a click hides a zone.
      visualMap: {
        type: "piecewise",
        orient: "horizontal",
        right: narrow ? 8 : 20,
        top: narrow ? 12 : 18,
        dimension: 5,
        seriesIndex: [], // key and filter only: the points bring their own colour (pointColor)
        show: !isBody(), // body lanes: one colour, no zones
        pieces: ZONE_NAMES.map((label, i) => ({ value: i, label: triZoneLabel(i, label), color: isBody() ? theme.sport.body : zoneGradient(i) })),
        selected: zoneSelected(),
        selectedMode: "multiple",
        itemWidth: 14,
        itemHeight: 10,
        itemGap: narrow ? 6 : 10,
        itemSymbol: "roundRect",
        text: ["", "HF-Zone"],
        showLabel: true,
        textGap: 8,
        textStyle: { color: theme.text2, fontSize: 13 },
        inactiveColor: theme.border,
        hoverLink: false,
        outOfRange: { color: theme.muted, opacity: 0.25 },
      },
      legend: { show: false, data: [] },
      tooltip: tooltipOption(),
      series: triSeriesDefs(),
    };
  }

  // Zone name with its bpm range when the three sports share it (else the name; the ranges per
  // sport are in the tooltip of each point).
  function triZoneLabel(i, name) {
    const bands = state.lanes.map((lane) => (state.laneBands[lane.key] || [])[i]);
    if (bands.some((b) => !b)) return name;
    const same = bands.every((b) => b.lo === bands[0].lo && b.hi === bands[0].hi);
    return same ? bandName(bands[0]) : name;
  }

  // Bounds of the lanes: time over all their activities, HR over all, a y extent per lane.
  function laneBounds(runs, all) {
    const base = Calc.computeBounds(runs, all, SPORTS[isTri() ? "run" : state.sport]);
    const lanes = {};
    state.lanes.forEach((lane, i) => {
      const rs = state.laneRuns[i];
      lanes[lane.key] = rs.length ? Calc.computeBounds(rs, all, lane.info).pace : [0, 1];
    });
    return { t: base.t, hr: base.hr, pace: lanes[state.lanes[0].key], lanes };
  }

  // Points and lines group by HR zone, or ("Gleiche HF") by steps of analysis.hrWidth bpm.
  function byHr() {
    return analysis.hr && !isBody();
  }

  // A line needs at least two points; it connects all points of its group in time, across any
  // gap (Jan: always connected, however far apart). "Linien" off: no lines.
  // The drawn lines are kept in isoLines for hovering (isolateLine).
  function linePoints(points, id, axis, color) {
    if (!analysis.lines || points.length < 2) return [];
    isoLines.set(id, { points, axis, color });
    return points.map((v) => [v[0], v[1]]);
  }

  // ---- Hovering a line isolates it: the line and its points stay, everything else fades ----
  // The hovered line is drawn once more on top (iso-line, pts-iso: the same values, so tooltip and
  // click work as on the original points) while the other series get a low opacity.

  const ISO_DELAY = 70; // ms the pointer rests on a line first: crossing the plot does not flicker
  const ISO_TOLERANCE = 5; // px beside a line that still count
  const isoLines = new Map(); // series id -> {points, axis, color}
  let isoId = null;
  let isoWant = null;
  let isoTimer = 0;

  function isoLineAt(x, y) {
    const axis = (isLanes() ? state.lanes : [0]).findIndex((_, i) => chart.containPixel({ gridIndex: i }, [x, y]));
    if (axis < 0) return null;
    // Both axes are linear: two reference points give the pixel of every value.
    const finder = { xAxisIndex: axis, yAxisIndex: axis };
    const [x0, y0] = chart.convertFromPixel(finder, [0, 0]);
    const [x1, y1] = chart.convertFromPixel(finder, [1000, 1000]);
    const lines = []; // point radius with its hover growth: ECharts shows the tooltip up to there
    for (const [id, l] of isoLines) {
      if (l.axis !== axis || (!isLanes() && state.hiddenBands.has(id.replace(/^line-/, "")))) continue;
      lines.push({ id, pts: l.points.map((p) => [(p[0] - x0) / (x1 - x0) * 1000, (p[1] - y0) / (y1 - y0) * 1000, (symbolSize(p) / 2) * 1.35 + 1]) });
    }
    return Calc.lineAt(lines, x, y, ISO_TOLERANCE);
  }

  function isolateLine(id) {
    clearTimeout(isoTimer);
    isoTimer = 0;
    isoWant = id;
    if (id === isoId || !chart) return;
    isoId = id;
    fillLineCard(id && isoLines.get(id));
    const line = id && isoLines.get(id);
    // After a rebuild (other sport or theme) the previous series are gone: never address those.
    const existing = new Set(chart.getModel().getSeries().map((s) => s.id));
    const series = [];
    const fade = (sid, kind, normal, faded) => series.push({ id: sid, [kind]: { opacity: line ? faded : normal } });
    for (const { id: sid } of state.series) {
      if (sid.startsWith("context")) fade(sid, "itemStyle", 0.35, 0.12);
      else if (sid.startsWith("pts-")) fade(sid, "itemStyle", 0.95, 0.1);
      else if (sid.startsWith("line-")) fade(sid, "lineStyle", 0.9, 0.08);
      else if (sid.startsWith("hrline-") && isoLines.has(sid)) fade(sid, "lineStyle", 0.85, 0.08);
    }
    // Trend lines and labels fade too, except the one of the isolated zone.
    for (const sid of anaIds) {
      const own = line && sid.replace(/^ana-(trend|fc|lb)-/, "line-") === id;
      if (sid.startsWith("ana-lb-")) series.push({ id: sid, endLabel: { opacity: line && !own ? 0.15 : 1 } });
      else series.push({ id: sid, lineStyle: { opacity: line && !own ? 0.1 : sid.startsWith("ana-fc-") ? 0.8 : 1 } });
    }
    const axes = line ? { xAxisIndex: line.axis, yAxisIndex: line.axis } : {};
    series.push(Object.assign({
      id: "iso-line", type: "line", z: 5, silent: true, symbol: "none", animation: false, emphasis: { disabled: true },
      data: line ? line.points.map((p) => [p[0], p[1]]) : [], lineStyle: { color: line ? line.color : theme.muted, width: 3, opacity: 1 },
    }, axes));
    series.push(Object.assign({
      id: "pts-iso", type: "scatter", z: 6, symbolSize, animation: false, data: line ? line.points : [],
      itemStyle: { opacity: 1, borderColor: theme.surface, borderWidth: 1, color: isoPointColor },
      emphasis: { scale: 1.35, itemStyle: { borderColor: theme.text, borderWidth: 2 } },
    }, axes));
    const update = series.filter((s) => existing.has(s.id) || (line && (s.id === "iso-line" || s.id === "pts-iso")));
    if (update.length) chart.setOption({ series: update }, { silent: true, lazyUpdate: true });
  }

  function isoPointColor(p) {
    const c = p.value && state.clusters[p.value[4]];
    return c ? pointColor(c.lane != null ? state.laneBands[state.lanes[c.lane].key] : state.bands, c.band, c.hr) : theme.muted;
  }

  // ---- Card beside the pointer: basics of the isolated line and what changed along it ----
  // On a point its own tooltip shows instead.

  const lineCard = document.getElementById("line-card");
  const LINE_LABELS = {
    paceAvg: null, kmAvg: "Ø Distanz", cadence: null, stride: "Schrittlänge", gct: "Bodenkontakt", power: "Leistung", swolf: "SWOLF",
    hrAvg: "Ø HF", pc: "Leistungszustand", temp: "Temperatur", durationAvg: "Ø Dauer", climbPerKm: "Höhenmeter je km",
    weightAvg: "Gewicht", bodyFatAvg: "Körperfett", kcalAvg: "Kalorien", proteinAvg: "Protein", carbsAvg: "Kohlenhydrate", fatAvg: "Fett",
  };
  let linePointer = null; // {x, y, onPoint}: the pointer in the chart, px

  function fillLineCard(line) {
    if (!line) { lineCard.replaceChildren(); placeLineCard(); return; }
    const clusters = line.points.map((p) => state.clusters[p[4]]);
    const lane = clusters[0].lane != null ? state.lanes[clusters[0].lane] : null;
    const sport = lane ? lane.sport : state.sport;
    const info = SPORTS[sport];
    // Only the time window counts, like Trend and "Entwicklung"; a line wholly outside: all of it.
    const w = windowT();
    const members = clusters.flatMap((c) => c.members).map((r) => r.base || r);
    const inWin = members.filter((r) => r.t >= w[0] && r.t <= w[1]);
    const runs = inWin.length ? inWin : members;
    const { count, part, figures } = Trends.lineFigures({ runs, sport, inverse: info.inverse, metric: lane ? lane.metric : selectedMetrics()[0] });
    const el2 = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
    const bands = lane ? state.laneBands[lane.key] : state.bands;
    const name = sport === BODY ? "Körper" : clusters[0].hrStep ? `HF ${clusters[0].hrStep} bpm` : bandName(bands[clusters[0].band]);
    const head = el2("strong", "line-card__head", name);
    const key = el2("span", "line-card__key", "");
    key.style.background = line.color;
    head.prepend(key);
    const ts = runs.map((r) => r.t);
    const span = Calc.spanText(Math.min(...ts), Math.max(...ts) + 1);
    const km = runs.reduce((sum, r) => sum + (r.distance || 0), 0);
    const many = count === 1 ? info.one : info.many;
    const sub = el2("span", "line-card__sub", `${count} ${many}${sport === BODY ? "" : ` · ${number1.format(km)} km`}`);
    const table = document.createElement("div");
    table.className = "line-card__rows";
    for (const f of figures) {
      const label = f.key === "paceAvg" ? info.metric : f.key === "cadence" ? (sport === "bike" ? "Trittfrequenz" : "Kadenz") : LINE_LABELS[f.key];
      const [v, unit] = Calc.show(f, f.value, info);
      const c = Trends.change(f);
      const mark = c && Calc.changeMark(f, c, info);
      table.append(el2("span", "line-card__label", label), el2("b", "line-card__value", unit ? `${v} ${unit}` : v),
        el2("span", `line-card__change ${mark ? mark.cls : "is-neutral"}`, mark ? `${mark.arrow} ${mark.text}` : ""));
    }
    const foot = el2("span", "line-card__foot", part ? `letzte ${part} gegen erste ${part} ${info.many} · ≈ übliche Schwankung` : `Pfeile ab 9 ${sport === BODY ? "Tagen" : info.many === "Läufe" ? "Läufen" : info.many}`);
    lineCard.replaceChildren(head, sub, el2("span", "line-card__sub", span), table, foot);
    placeLineCard();
  }

  // Beside the pointer, inside the chart; on the other side near the right or lower edge.
  function placeLineCard() {
    const on = Boolean(isoId && linePointer && !linePointer.onPoint && lineCard.childElementCount);
    lineCard.hidden = !on;
    if (!on) return;
    const GAP = 16;
    const W = el.chart.clientWidth;
    const H = el.chart.clientHeight;
    const { offsetWidth: w, offsetHeight: h } = lineCard;
    const x = linePointer.x + GAP + w <= W - 4 ? linePointer.x + GAP : linePointer.x - GAP - w;
    const y = linePointer.y + GAP + h <= H - 4 ? linePointer.y + GAP : linePointer.y - GAP - h;
    lineCard.style.left = `${el.chart.offsetLeft + Math.max(4, Math.min(W - w - 4, x))}px`;
    lineCard.style.top = `${el.chart.offsetTop + Math.max(4, Math.min(H - h - 4, y))}px`;
  }

  function wantIsolated(id) {
    if (id === isoWant) return;
    isoWant = id;
    clearTimeout(isoTimer);
    isoTimer = id === isoId ? 0 : setTimeout(() => isolateLine(id), ISO_DELAY);
  }

  let isoFrame = 0;
  function hoverLine(e) {
    if (e.buttons) { isolateLine(null); return; } // dragging the plot, an edge or a period
    if (isoFrame) return;
    isoFrame = requestAnimationFrame(() => {
      isoFrame = 0;
      if (!chart || !state.bounds || !isoLines.size || state.dataFrame) return;
      const r = el.chart.getBoundingClientRect();
      const hit = isoLineAt(e.clientX - r.left, e.clientY - r.top);
      linePointer = hit && { x: e.clientX - r.left, y: e.clientY - r.top, onPoint: hit.onPoint };
      wantIsolated(hit && hit.id);
      placeLineCard();
    });
  }
  // While dragging, ECharts suppresses the mouse events; a tap (touch) only sends those.
  el.chart.addEventListener("pointermove", hoverLine);
  el.chart.addEventListener("mousemove", hoverLine);
  el.chart.addEventListener("mouseleave", () => {
    cancelAnimationFrame(isoFrame);
    isoFrame = 0;
    linePointer = null;
    placeLineCard();
    wantIsolated(null);
  });

  // "Gleiche HF": groups activities in time per HR step. The points stay in the series of their
  // zone (colour, legend and zone filter as before); each step has a line of its own, coloured
  // by the mean HR of its points. runs: only activities of shown zones.
  function hrGroupSeries(runs, zones, opts, { prefix, zoneKey, isHidden, axis, extra }) {
    const steps = RunCluster.hrSteps(analysis.hrWidth, state.bounds.hr[0], state.bounds.hr[1]);
    const byZone = zones.map(() => []);
    const lines = [];
    RunCluster.clusterByBand(runs, steps, state.group, opts).forEach((clusters, i) => {
      const points = clusters.map((c) => {
        const z = RunCluster.groupZone(c, zones, isHidden);
        Object.assign(c, { band: z, hrStep: steps[i].label }, extra);
        state.clusters.push(c);
        const point = [c.t, c.pace, c.n, c.hr, state.clusters.length - 1, z];
        byZone[z].push(point);
        return point;
      });
      if (!points.length) return;
      const hr = clusters.reduce((sum, c) => sum + c.hr, 0) / clusters.length;
      const color = pointColor(zones, Math.max(0, RunCluster.bandIndex(hr, zones)), hr);
      const id = `hrline-${prefix}${steps[i].key}`;
      const data = linePoints(points, id, axis, color);
      if (!data.length) return;
      lines.push({
        id, type: "line", data, z: 2, silent: true, symbol: "none", color,
        xAxisIndex: axis, yAxisIndex: axis, lineStyle: { color, width: 1.75, opacity: 0.85 }, emphasis: { disabled: true },
      });
    });
    return zones.flatMap((_, z) => [{ id: `pts-${zoneKey(z)}`, data: byZone[z] }, { id: `line-${zoneKey(z)}`, data: [] }]).concat(lines);
  }

  // Empties the HR step lines of the previous draw that this one no longer has.
  let hrLineIds = [];
  function dropHrLines(series) {
    const ids = series.filter((s) => s.id.startsWith("hrline-")).map((s) => s.id);
    for (const id of hrLineIds) if (!ids.includes(id)) series.push({ id, type: "line", data: [] });
    hrLineIds = ids;
  }

  // HR step lines for the export: they are not part of seriesDefs().
  function exportHrLines() {
    return state.series.filter((s) => s.id.startsWith("hrline-") && s.data.length);
  }

  // Lanes: per sport its activities in the zones not filtered out, grouped in time per zone.
  function recomputeTri() {
    state.clusters = [];
    state.filtered = [];
    const series = [];
    state.lanes.forEach((lane, li) => {
      const k = lane.key;
      const bands = state.laneBands[k];
      const runs = state.laneRuns[li].filter((r) => inPaceBounds(r) && (lane.sport === BODY || !state.zonesOff.has(RunCluster.bandIndex(r.hr, bands))));
      state.filtered.push(...runs);
      series.push({ id: `context-${k}`, data: state.group > 1 ? runs.map((r) => [r.t, r.pace]) : [] });
      const opts = { inverse: lane.info.inverse, weight: Metrics.weight(lane.metric, lane.sport) };
      if (byHr() && lane.sport !== BODY) {
        series.push(...hrGroupSeries(runs, bands, opts, {
          prefix: `${k}-`, zoneKey: (z) => `${k}-z${z}`, isHidden: (z) => state.zonesOff.has(z), axis: li, extra: { lane: li },
        }));
        return;
      }
      const perBand = RunCluster.clusterByBand(runs, bands, state.group, opts);
      perBand.forEach((clusters, z) => {
        const points = clusters.map((c) => {
          c.band = z;
          c.lane = li;
          state.clusters.push(c);
          return [c.t, c.pace, c.n, c.hr, state.clusters.length - 1, z];
        });
        series.push({ id: `pts-${k}-z${z}`, data: points });
        const id = `line-${k}-z${z}`;
        series.push({ id, data: linePoints(points, id, li, lane.sport === BODY ? theme.sport.body : zoneColor(z)) });
      });
    });
    dropHrLines(series);
    state.series = series;
    state.legend = [];
    chart.setOption({ series }, { silent: true });
    anaKey = "";
    updateAnalysis();
    updateGoals();
    fitY();
  }

  // Points the visualMap colours along the HR ramp: only with fixed 10-bpm bands. With zones every
  // point takes its colour from its zone's own gradient (pointColor), as in the triathlon.
  function scatterIndices() {
    if (zoneBands() || isBody()) return [];
    return state.bands.map((_, i) => 1 + i * 2);
  }

  function zoneBands() {
    return state.bands.length > 0 && state.bands.every((b) => /^z[0-5]$/.test(b.key));
  }

  // Lines at the y axis values: barely visible, or clear when switched on in the settings.
  function gridLineStyle() {
    return { lineStyle: { color: store.settings.gridLines ? `rgba(${hexToRgb(theme.text2).join(", ")}, 0.45)` : theme.grid } };
  }

  // Vertical lines (setting): starts of the finest switched-on time unit with room between them, so
  // zooming goes years ... weeks. ECharts takes the lines' places from axisTick.
  const V_GAP = 28; // px between two lines
  const PERIODS = { week: RunCluster.weeklyVolume, month: RunCluster.monthlyVolume, quarter: RunCluster.quarterlyVolume, year: RunCluster.yearlyVolume };
  let vLines = { unit: null, key: "" };
  function vLineOption() {
    const { unit } = vLines;
    const on = Boolean(store.settings.gridLinesV && unit);
    return {
      axisTick: { show: false, customValues: on ? PERIODS[unit]([], axisT()).map((p) => p.start) : null },
      splitLine: { show: on, lineStyle: { color: `rgba(${hexToRgb(theme.text2).join(", ")}, 0.32)` } },
    };
  }

  // After zooming, resizing or a setting: only when another unit fits (or the axis is another one).
  function updateVLines() {
    if (!chart || !state.bounds) return;
    const axis = store.settings.gridLinesV ? xAxisNow() : null;
    const unit = axis ? Calc.gridUnit(STRIPS.map((x) => x.unit).filter(unitOn), (axis.right - axis.left) / axis.span, V_GAP) : null;
    const key = `${unit}|${axisT()}`;
    if (key === vLines.key) return;
    vLines = { unit, key };
    const axes = isLanes() ? state.lanes : [0];
    chart.setOption({ xAxis: axes.map(() => vLineOption()) }, { silent: true });
  }

  // From chart events only a frame later: ECharts drops an option set while it is drawing.
  let vFrame = 0;
  function queueVLines() {
    if (!vFrame) vFrame = requestAnimationFrame(() => { vFrame = 0; updateVLines(); });
  }

  function applyGridLines() {
    if (!chart || !state.bounds) return;
    const axes = isLanes() ? state.lanes : [0];
    chart.setOption({ yAxis: axes.map(() => ({ splitLine: gridLineStyle() })) }, { silent: true });
  }

  // The sport-dependent part of the y axis: faster is always on top.
  function yAxisSport() {
    const s = sp();
    return {
      inverse: s.inverse,
      axisLabel: { color: theme.text2, fontSize: 13, showMinLabel: false, showMaxLabel: false, formatter: s.axisFmt },
    };
  }

  // Slider handle: a rounded bar 16 wide x 40 high (scaled to handleSize, rotated on the y slider).
  const HANDLE_ICON = "path://M4,0h8a4,4,0,0,1,4,4v32a4,4,0,0,1-4,4h-8a4,4,0,0,1-4-4v-32a4,4,0,0,1,4-4z";

  function zoomStyleOf() {
    return {
      filterMode: "none",
      realtime: true,
      // Default 100 ms throttling lets the window fall behind the pointer and lose movement.
      throttle: 0,
      brushSelect: false,
      backgroundColor: theme.surface2,
      borderColor: theme.border,
      fillerColor: theme.filler,
      // Wide pill handles that stick out of the slider: easy to grab with mouse and finger.
      handleIcon: HANDLE_ICON,
      handleSize: "150%",
      handleStyle: { color: theme.text, borderColor: theme.surface, borderWidth: 1.5, shadowBlur: 4, shadowColor: theme.light ? "rgba(0, 0, 0, 0.25)" : "rgba(0, 0, 0, 0.5)" },
      moveHandleSize: 9,
      moveHandleStyle: { color: theme.accent, opacity: 0.6 },
      emphasis: { handleStyle: { color: theme.accent }, moveHandleStyle: { color: theme.accent, opacity: 1 } },
      textStyle: { color: theme.text2, fontSize: 12 },
      showDataShadow: false,
    };
  }

  function baseOption() {
    if (isLanes()) return triOption();
    const b = state.bounds;
    const l = layout();
    const zoomStyle = zoomStyleOf();
    return {
      animation: false,
      backgroundColor: "transparent",
      textStyle: { fontFamily: FONT, color: theme.text2 },
      grid: l.grid,
      xAxis: {
        type: "time",
        min: axisT()[0],
        max: axisT()[1],
        axisLine: { lineStyle: { color: theme.border } },
        ...vLineOption(), // besides the faint week lines of the volume series
        axisLabel: {
          margin: stripBelow() + 8,
          color: theme.text2,
          fontSize: 13,
          hideOverlap: true,
          // Months; zoomed in to under ~2.5 months days, so labels don't repeat ("Sep 25" x 8).
          formatter: timeLabel(xAxisNow),
        },
      },
      yAxis: [Object.assign({
        type: "value",
        min: fittedY()[0],
        max: fittedY()[1],
        name: "", // see axisTitle
        nameLocation: "middle",
        nameTextStyle: { color: theme.text2, fontSize: 13 },
        axisLine: { show: false },
        splitLine: gridLineStyle(),
      }, yAxisSport()), weightAxis()],
      dataZoom: [
        Object.assign({}, zoomStyle, l.xZoom, {
          id: "dzX",
          type: "slider",
          show: false, // the time slider is HTML (#time-slider): window and comparison bands
          xAxisIndex: 0,
          startValue: targetView()[0],
          endValue: targetView()[1],
          minValueSpan: 7 * DAY,
          labelFormatter: (v) => shortDate.format(v),
        }),
        // Drag on the plot pans both axes with the pointer (like trading charts).
        // Wheel / touchpad is handled by onWheel (scroll pans, pinch zooms). Linked to the sliders above.
        {
          id: "inX",
          type: "inside",
          xAxisIndex: 0,
          filterMode: "none",
          throttle: 0,
          minValueSpan: 7 * DAY,
          zoomOnMouseWheel: false,
          moveOnMouseMove: true,
          moveOnMouseWheel: false,
        },
      ],
      // Colour key and heart-rate filter in one: drag the two handles to pick an HR band.
      visualMap: {
        type: "continuous",
        orient: "horizontal",
        right: l.visualMap.right,
        top: l.visualMap.top,
        itemWidth: 12,
        itemHeight: l.visualMap.itemHeight,
        min: b.hr[0],
        max: b.hr[1],
        range: hrRange().slice(),
        show: false, // colours only: no Ø HF slider (zones are the filter)
        calculable: false,
        realtime: true,
        hoverLink: false,
        seriesIndex: scatterIndices(),
        dimension: 3,
        precision: 0,
        text: ["bpm", "Ø HF"],
        textGap: 14,
        textStyle: { color: theme.text2, fontSize: 13 },
        inRange: { color: theme.ramp },
        outOfRange: { color: theme.muted, opacity: 0.25 },
        indicatorStyle: { borderColor: theme.surface },
        // Same rounded bar as the slider handles; ECharts fills it with the HR colour of its value,
        // so the light frame and the shadow make it read like the other handles.
        // (the horizontal visualMap turns its icon by 90°, so this one lies on its side)
        handleIcon: "path://M0,4a4,4,0,0,1,4,-4h32a4,4,0,0,1,4,4v8a4,4,0,0,1,-4,4h-32a4,4,0,0,1,-4,-4z",
        handleSize: "140%",
        handleStyle: { borderColor: theme.text, borderWidth: 1.5, shadowBlur: 4, shadowColor: theme.light ? "rgba(0, 0, 0, 0.25)" : "rgba(0, 0, 0, 0.5)" },
        formatter: (v) => Math.round(v),
      },
      legend: Object.assign({
        type: "scroll",
        data: [],
        icon: "roundRect",
        itemWidth: 14,
        itemHeight: 10,
        itemGap: 10,
        textStyle: { color: theme.text2, fontSize: 13 },
        inactiveColor: theme.muted,
        pageTextStyle: { color: theme.text2 },
        pageIconColor: theme.text2,
        pageIconInactiveColor: theme.border,
      }, l.legend),
      graphic: zoneLabelGraphic(l),
      tooltip: tooltipOption(),
      series: seriesDefs(),
    };
  }

  // Slider drags carry the new window in the event; only fall back to the (cloning) getOption.
  // x: the plot's view (set by applyView; a drag or pinch on the plot moves the window along).
  function onDataZoom(params) {
    if (viewDispatch) return;
    let known = true;
    let moved = false;
    for (const item of params.batch || [params]) {
      const id = item.dataZoomId;
      if (id === "dzX" || id === "inX") moved = true;
      else if (item.start == null || item.end == null) known = false;
      else if (id === "dzY" || id === "inY") state.yPct = [item.start, item.end];
      else known = false;
    }
    if (!known) readWindows();
    if (moved) viewMovedByHand();
    scheduleStats();
    scheduleSave();
  }

  function readWindows() {} // the y window fits itself (fitY); nothing to read back

  function onHrRange(params) {
    if (isLanes() && params.selected && !Array.isArray(params.selected)) {
      // Zone filter (piecewise): keys are the piece indices.
      state.zonesOff = new Set(ZONE_NAMES.map((_, i) => i).filter((i) => params.selected[String(i)] === false));
      scheduleRecompute();
      scheduleSave();
      return;
    }
    if (Array.isArray(params.selected)) {
      // Handles at the ends of the bar mean "no filter", so newer runs outside the old range stay visible.
      state.hrRange = RunView.normalizeHr([params.selected[0], params.selected[1]], state.bounds.hr);
      scheduleRecompute();
      scheduleSave();
    }
  }

  // Recomputes chart data. Only HR filter, grouping or new data change it; panning and
  // zooming are pure view changes that ECharts redraws itself within the same frame.
  function recompute() {
    state.dataFrame = 0;
    syncLevels();
    renderAnalysisButtons();
    if (state.series) isolateLine(null); // the lines change: back to normal first
    isoLines.clear();
    if (isLanes()) {
      recomputeTri();
      updateStats();
      return;
    }
    const hr = hrRange();
    state.filtered = state.plotRuns.filter((r) => (isBody() || (r.hr >= hr[0] && r.hr <= hr[1])) && inPaceBounds(r));

    const opts = { inverse: sp().inverse, weight: Metrics.weight(selectedMetrics()[0], state.sport) };
    state.clusters = [];
    const series = [{ id: "context", data: state.group > 1 ? state.filtered.map((r) => [r.t, r.pace]) : [] }];
    const legend = [];
    if (byHr()) {
      const isHidden = (z) => state.hiddenBands.has(state.bands[z].key);
      const zoneOf = (r) => RunCluster.bandIndex(r.hr, state.bands);
      const present = new Set(state.filtered.map(zoneOf));
      const shown = state.filtered.filter((r) => zoneOf(r) >= 0 && !isHidden(zoneOf(r)));
      series.push(...hrGroupSeries(shown, state.bands, opts, { prefix: "", zoneKey: (z) => state.bands[z].key, isHidden, axis: 0 }));
      // Hidden zones keep their legend entry, so they can be switched on again.
      state.bands.forEach((band, z) => { if (present.has(z)) legend.push(bandName(band)); });
    } else RunCluster.clusterByBand(state.filtered, state.bands, state.group, opts).forEach((clusters, b) => {
      const band = state.bands[b];
      const points = clusters.map((c) => {
        c.band = b;
        state.clusters.push(c);
        return [c.t, c.pace, c.n, c.hr, state.clusters.length - 1];
      });
      series.push({ id: `pts-${band.key}`, data: points });
      const id = `line-${band.key}`;
      series.push({ id, data: linePoints(points, id, 0, bandColor(band)) });
      if (points.length && band.key !== BODY_BAND.key) legend.push(bandName(band));
    });
    dropHrLines(series);
    state.series = series;
    state.legend = legend;
    const l = layout();
    chart.setOption({ series, legend: { data: legendData(), selected: legendSelected() }, visualMap: { right: l.visualMap.right }, graphic: zoneLabelGraphic(l) }, { silent: true });
    anaKey = "";
    updateAnalysis();
    updateGoals();
    updateWeight();
    fitY();
    updateStats();
  }

  function updateStats() {
    state.statsFrame = 0;
    renderVolumeKey();
    renderPresets();
    const t = windowValues(state.xPct, state.bounds.t);
    const p = windowValues(state.yPct, state.bounds.pace);
    const hr = hrRange();
    // Lanes of metrics hold each activity once per lane: counted once.
    const visible = isLanes()
      ? [...new Set(state.filtered.filter((r) => r.t >= t[0] && r.t <= t[1]).map((r) => r.base || r))]
      : RunCluster.filterRuns(state.filtered, { t, pace: p, hr: isBody() ? [-Infinity, Infinity] : hr });
    const s = sp();
    // Settings, "Aktuelle Ansicht": what is visible and when (the rest is on the chart itself).
    const outliers = state.outliers ? `, ${state.outliers} außerhalb der Achse` : "";
    const dropped = state.dropped.filter((r) => (isTri() ? LANES.includes(r.sport) : r.sport === state.sport)).length;
    const rows = [
      ["Sichtbar", `${visible.length} von ${state.runs.length} ${s.many}${outliers}${dropped ? `, ${dropped} Ausreißer ausgeblendet` : ""}`],
      ["Zeitraum", `${shortDate.format(t[0])} – ${shortDate.format(t[1])}`],
    ];
    renderStats(rows);
    for (const fn of viewListeners) fn();
  }

  function renderStats(rows) {
    el.stats.replaceChildren(...rows.flatMap(([k, v]) => {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      return [dt, dd];
    }));
  }

  // Empty chart: a message over the plot area (also in the settings' view summary).
  function showEmpty(text) {
    el.empty.textContent = text || "";
    el.empty.hidden = !text;
    if (text) renderStats([["Ansicht", text]]);
  }

  function scheduleRecompute() {
    if (!state.dataFrame) state.dataFrame = requestAnimationFrame(recompute);
  }

  function scheduleStats() {
    if (!state.statsFrame) state.statsFrame = requestAnimationFrame(updateStats);
  }

  function resetView() {
    viewManual = null;
    state.xPct = [0, 100];
    state.yPct = [0, 100];
    state.group = 1;
    state.yWindows = {};
    state.hiddenBands.clear(); // legendAllSelect emits legendselectall, not legendselectchanged
    state.zonesOff.clear();
    if (isLanes()) {
      state.hrRange = null;
      chart.setOption({ visualMap: { selected: zoneSelected() } });
      setWindowPct([0, 100]);
      scheduleRecompute();
      saveView();
      return;
    }
    setWindowPct([0, 100]);
    chart.dispatchAction({ type: "selectDataRange", visualMapIndex: 0, selected: state.bounds.hr.slice() });
    state.hrRange = null;
    scheduleRecompute();
    saveView();
  }

  // ---- Saved view (localStorage, per browser) ----

  let saveTimer = 0;

  function saveView() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (!state.bounds) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(RunView.encodeView(state, state.bounds)));
    } catch (e) { /* private mode or blocked storage: the view just isn't kept */ }
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveView, SAVE_DELAY_MS);
  }

  function restoreView() {
    let raw = null;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch (e) { return; }
    const view = raw && RunView.decodeView(raw, state.bounds);
    if (!view) return;
    state.xPct = view.xPct;
    state.yWindows = view.yWindows;
    // The saved sport may have no activities any more; then its neighbour's own window applies.
    state.yPct = view.sport === state.sport ? view.yPct : RunView.decodeWindow(view.yWindows[state.sport], state.bounds.pace);
    state.hrRange = null; // no Ø HF filter any more
    state.group = view.group;
    state.hiddenBands = new Set(view.hiddenBands);
    state.zonesOff = new Set(view.zonesOff);
  }

  // ---- Legend (HR zones on/off), kept by band key because names contain bpm ----

  function legendSelected() {
    const selected = {};
    for (const band of state.bands) selected[bandName(band)] = !state.hiddenBands.has(band.key);
    return selected;
  }

  function onLegendChange(params) {
    for (const band of state.bands) {
      const on = params.selected[bandName(band)];
      if (on === false) state.hiddenBands.add(band.key);
      else if (on === true) state.hiddenBands.delete(band.key);
    }
    if (byHr()) scheduleRecompute(); // HR steps span zones: group again without the hidden ones
    updateAnalysis();
    fitY();
    scheduleStats();
    scheduleSave();
  }

  // ---- Cluster levels: one button per level, the icon shows n runs merged into one point ----

  function levelIcon(n) {
    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const cell = 20 / Math.max(cols, rows);
    const r = Math.min(4, cell * 0.36);
    const top = 12 - (rows * cell) / 2;
    const dots = [];
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / cols);
      const inRow = row === rows - 1 ? n - row * cols : cols; // centre a shorter last row
      const left = 12 - (inRow * cell) / 2;
      const cx = left + (i % cols + 0.5) * cell;
      const cy = top + (row + 0.5) * cell;
      dots.push(`<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${r.toFixed(2)}"/>`);
    }
    return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${dots.join("")}</svg>`;
  }

  function buildLevels() {
    el.levels.replaceChildren(...RunView.LEVELS.map((n) => {
      const label = document.createElement("label");
      label.className = "level";
      const key = levelKey(n);
      label.title = `${n === 1 ? "Jede Aktivität ein Punkt" : `${n} aufeinanderfolgende Aktivitäten je Punkt`} (Taste ${key})`;
      label.setAttribute("aria-keyshortcuts", key);
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "group";
      input.value = String(n);
      input.setAttribute("aria-label", n === 1 ? "1 Aktivität je Punkt" : `${n} Aktivitäten je Punkt`);
      input.addEventListener("change", () => { if (input.checked) setGroup(n); });
      const num = document.createElement("span");
      num.className = "level__n";
      num.textContent = String(n);
      label.insertAdjacentHTML("beforeend", levelIcon(n));
      label.prepend(input);
      label.append(num);
      return label;
    }));
  }

  function setGroup(n) {
    if (n === state.group) return;
    state.group = n;
    syncLevels();
    scheduleRecompute();
    scheduleSave();
  }

  // Keys 1–9 and 0 pick the 10 levels in order (7 -> 8, 8 -> 10, 9 -> 15, 0 -> 20).
  function levelKey(n) {
    return String((RunView.LEVELS.indexOf(n) + 1) % 10);
  }

  function onLevelKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || !/^[0-9]$/.test(e.key) || !chart || !state.bounds) return;
    const t = e.target;
    if (document.querySelector("dialog[open]") || (t && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) && t.type !== "radio")) return;
    const n = RunView.LEVELS[(Number(e.key) + 9) % 10];
    if (n == null) return;
    e.preventDefault();
    hidePopover();
    setGroup(n);
  }

  function syncLevels() {
    for (const label of el.levels.children) {
      const input = label.firstChild;
      const on = Number(input.value) === state.group;
      input.checked = on;
      label.classList.toggle("is-active", on);
    }
  }

  // ---- Wheel / touchpad: scroll pans, pinch (ctrlKey) zooms time, Shift+pinch zooms pace ----

  const wheel = { dx: 0, dy: 0, zoom: 0, zoomPace: false, anchor: [0.5, 0.5], frame: 0 };

  function gridRect() {
    const g = layout().grid;
    return {
      left: g.left,
      top: g.top,
      width: Math.max(1, chart.getWidth() - g.left - g.right),
      height: Math.max(1, chart.getHeight() - g.top - g.bottom),
    };
  }

  function pointerInGrid(e) {
    const box = el.chart.getBoundingClientRect();
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    const grids = isLanes() ? state.lanes.map((_, i) => i) : [0];
    return grids.some((i) => chart.containPixel({ gridIndex: i }, [x, y])) ? [x, y] : null;
  }

  function queueZoom(delta, at, pace) {
    const g = gridRect();
    wheel.zoom += delta;
    wheel.zoomPace = pace;
    wheel.anchor = [(at[0] - g.left) / g.width, (at[1] - g.top) / g.height];
    if (!wheel.frame) wheel.frame = requestAnimationFrame(applyWheel);
  }

  // Listens on window in the capture phase (not on #chart): runs before ECharts, which stops some
  // wheel events on its canvas, and covers pinch events that don't target the canvas.
  function onWheel(e) {
    // Firefox reports line units only if deltaMode is read before the deltas.
    const mode = e.deltaMode;
    // Trackpad pinch arrives as ctrl+wheel (Chrome, Firefox); Cmd+scroll is the usual zoom on a Mac.
    const zoom = e.ctrlKey || e.metaKey;
    // The page layout is fixed, so browser zoom by pinch is never wanted here.
    if (zoom) e.preventDefault();
    if (debugWheel) showWheelDebug(e, mode, zoom);
    if (!state.bounds || !chart) return;
    // Dialogs and popovers lie over the chart: their content scrolls normally.
    if (document.querySelector("dialog[open]") || (e.target.closest && e.target.closest(".popover"))) return;
    const at = pointerInGrid(e);
    if (!at) return;
    e.preventDefault();
    const unit = mode === 1 ? 16 : mode === 2 ? gridRect().height : 1;
    let dx = e.deltaX * unit;
    let dy = e.deltaY * unit;
    if (zoom) {
      queueZoom(dy || dx, at, e.shiftKey);
      return;
    }
    if (dx === 0) { dx = dy; dy = 0; } // the y axis fits itself: a mouse wheel scrolls through time
    wheel.dx += dx;
    wheel.dy += dy;
    if (!wheel.frame) wheel.frame = requestAnimationFrame(applyWheel);
  }

  function applyWheel() {
    wheel.frame = 0;
    const g = gridRect();
    // Content follows like a scrolled page: positive dx -> later dates. The y axis fits itself
    // to the shown points (fitY), so vertical scrolling has nothing to move.
    // Time: scroll and pinch move the visible part (the window keeps its place, see the slider).
    let v = view ? view.slice() : null;
    if (wheel.dx && v) { const d = (wheel.dx / g.width) * (v[1] - v[0]); v = [v[0] + d, v[1] + d]; }
    if (wheel.zoom) {
      const delta = Math.max(-WHEEL_ZOOM_MAX, Math.min(WHEEL_ZOOM_MAX, wheel.zoom));
      const factor = Math.exp(delta * WHEEL_ZOOM_RATE);
      if (v) { const at = v[0] + wheel.anchor[0] * (v[1] - v[0]); v = [at - (at - v[0]) * factor, at + (v[1] - at) * factor]; }
    }
    wheel.dx = 0;
    wheel.dy = 0;
    wheel.zoom = 0;
    if (v && view && (v[0] !== view[0] || v[1] !== view[1])) setViewManual(v);
  }

  // Diagnosis on devices we can't test: open the page with #debug-wheel to see raw wheel events.
  const debugWheel = /debug-wheel/.test(location.hash);
  let debugBox = null;

  function showWheelDebug(e, mode, zoom) {
    if (!debugBox) {
      debugBox = document.createElement("pre");
      debugBox.className = "wheel-debug";
      document.body.append(debugBox);
    }
    const line = `${e.type} dx=${e.deltaX.toFixed(2)} dy=${e.deltaY.toFixed(2)} mode=${mode}`
      + ` ctrl=${e.ctrlKey} meta=${e.metaKey} shift=${e.shiftKey} zoom=${zoom}`
      + ` at=${Math.round(e.clientX)},${Math.round(e.clientY)} target=${e.target && e.target.tagName}`
      + ` cancelable=${e.cancelable}`;
    debugBox.textContent = [line].concat(debugBox.textContent.split("\n").slice(0, 7)).join("\n");
  }

  // Safari (macOS) reports trackpad pinch as gesture events instead of ctrl+wheel.
  // Only with a fine pointer: on iOS the same events accompany touch pinch, which ECharts handles.
  function bindSafariPinch() {
    if (!window.matchMedia || !window.matchMedia("(pointer: fine)").matches) return;
    let last = 1;
    el.chart.addEventListener("gesturestart", (e) => { e.preventDefault(); last = 1; });
    el.chart.addEventListener("gesturechange", (e) => {
      e.preventDefault();
      const at = pointerInGrid(e);
      if (!at || !(e.scale > 0)) return;
      queueZoom(Math.log(last / e.scale) / WHEEL_ZOOM_RATE, at, e.shiftKey);
      last = e.scale;
    });
  }

  // ---- Local data, Garmin sync and status badge ----

  const store = {
    key: null, // the active account's key
    settings: Local.normalizeSettings(null), // global + the active account's personal settings
    global: Local.normalizeSettings(null), // as stored under "settings"
    accounts: [], // [{id, alias, key, personal}], see local.js
    active: null, // id of the active account
    data: Local.emptyData(),
    loading: false, // the active account's data is being read from IndexedDB
    demo: null, // demo payload, fetched once when there is no key
  };
  const sync = { running: false, error: null, account: null };
  let loadToken = 0;
  const listeners = new Set(); // settings dialog re-renders on changes
  const viewListeners = new Set(); // export preview and trends follow window, filter and sport

  function notify() {
    renderStatus();
    for (const fn of listeners) fn();
  }

  function activeAccount() {
    return store.accounts.find((a) => a.id === store.active) || null;
  }

  function saveAccounts() {
    Local.save("accounts", Local.serializeAccounts(store.accounts));
    Local.save("active", store.active);
  }

  // Key and settings of the active account; its data comes asynchronously (loadData).
  function applyAccount() {
    const acc = activeAccount();
    store.key = acc ? acc.key : null;
    store.settings = Local.accountSettings(store.global, acc);
  }

  function loadStore() {
    const key = Local.load("key");
    const mainKey = typeof key === "string" && key.trim() ? key.trim() : null;
    store.global = Local.normalizeSettings(Local.load("settings"));
    store.accounts = Local.normalizeAccounts(Local.load("accounts"), mainKey);
    const active = Local.load("active");
    store.active = store.accounts.some((a) => a.id === active) ? active : store.accounts.length ? store.accounts[0].id : null;
    applyAccount();
  }

  // Reads the active account's runs; until then the chart says so and no sync starts.
  function loadData() {
    const token = ++loadToken;
    const id = store.active;
    store.data = Local.emptyData();
    if (!id) { store.loading = false; return Promise.resolve(); }
    store.loading = true;
    return DataStore.get(id).then((raw) => {
      if (token !== loadToken) return; // switched again meanwhile
      store.data = Local.normalizeData(raw);
      store.loading = false;
      notify();
      showData();
      checkAutoSync();
      loadPerformance();
      loadAir();
      if (store.data.runs.length) loadPredictions();
    });
  }

  function saveData(id = store.active, data = store.data) {
    if (!id) return;
    DataStore.put(id, data).then((ok) => {
      if (ok) return;
      // Storage full or blocked: keep working in memory, but say so.
      data.lastError = data.lastError || "Lokaler Speicher nicht verfügbar – Daten gehen beim Neuladen verloren";
      if (id === store.active) notify();
    });
  }

  let editingAlias = false; // the pill's name is being edited (pencil)

  function renderStatus() {
    const b = el.source;
    b.classList.remove("badge--ok", "badge--busy", "badge--error");
    b.hidden = false;
    hideStatusPop();
    if (!store.key) {
      el.sourceEdit.hidden = true;
      b.textContent = "Demodaten · einrichten";
      b.title = "Garmin verbinden";
      return;
    }
    // The account's name (set at setup, editable with the pencil); Garmin's personal API doesn't
    // tell the watch's name, if it ever does, it goes to the tooltip. Several: click to switch.
    const watch = typeof store.data.device === "string" && store.data.device ? store.data.device : "";
    const several = store.accounts.length > 1;
    const acc = activeAccount();
    const device = acc ? acc.alias : "Garmin";
    el.sourceEdit.hidden = editingAlias;
    if (editingAlias) b.hidden = true;
    const last = [watch, several ? "Klick: Konto wechseln" : "", store.data.lastSuccess ? `Zuletzt synchronisiert: ${timeFormat.format(new Date(store.data.lastSuccess))}` : ""].filter(Boolean).join("\n");
    if (store.loading) {
      b.classList.add("badge--busy");
      b.textContent = `${device} · lade …`;
      b.title = "";
    } else if (sync.running && sync.account === store.active) {
      b.classList.add("badge--busy");
      b.textContent = `${device} · synchronisiere …`;
      b.title = "Synchronisierung läuft";
    } else if (store.data.lastError) {
      b.classList.add("badge--error");
      b.textContent = `${device} · Sync-Fehler ⓘ`;
      b.title = "Fehler anzeigen";
    } else if (store.data.lastSuccess) {
      b.classList.add("badge--ok");
      b.textContent = device;
      b.title = last;
    } else {
      b.classList.add("badge--busy");
      b.textContent = `${device} · noch nicht synchronisiert`;
      b.title = "";
    }
  }

  function hideStatusPop() {
    document.getElementById("status-pop").hidden = true;
    document.getElementById("account-pop").hidden = true;
  }

  function placePop(pop) {
    pop.hidden = false;
    const box = el.source.getBoundingClientRect();
    pop.style.left = `${Math.max(16, Math.min(window.innerWidth - pop.offsetWidth - 16, box.left))}px`;
    pop.style.top = `${box.bottom + 8}px`;
  }

  // Account switcher under the badge (only with several accounts).
  function showAccountPop() {
    hideStatusPop();
    const pop = document.getElementById("account-pop");
    const list = document.getElementById("account-pop-list");
    list.replaceChildren(...store.accounts.map((a) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "account-pop__item";
      b.setAttribute("role", "menuitemradio");
      b.setAttribute("aria-checked", String(a.id === store.active));
      const name = document.createElement("span");
      name.textContent = a.alias;
      const hint = document.createElement("span");
      hint.className = "account-pop__hint";
      hint.textContent = Local.keyHint(a.key);
      b.append(name, hint);
      b.addEventListener("click", () => { hideStatusPop(); switchAccount(a.id); });
      li.append(b);
      return li;
    }));
    placePop(pop);
    const current = list.querySelector('[aria-checked="true"]');
    if (current) current.focus();
  }

  function onStatusClick() {
    if (!store.key) { LaufApp.openWizard(); return; }
    if (!document.getElementById("account-pop").hidden) { hideStatusPop(); return; }
    if (store.data.lastError && !sync.running && !store.loading) {
      hideStatusPop();
      const pop = document.getElementById("status-pop");
      document.getElementById("status-pop-text").textContent = store.data.lastError;
      document.getElementById("status-pop-switch").hidden = store.accounts.length < 2;
      placePop(pop);
      document.getElementById("status-pop-retry").focus();
      return;
    }
    if (store.accounts.length > 1) { showAccountPop(); return; }
    LaufApp.openSettings();
  }

  async function postJson(url, body) {
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
        redirect: "manual",
      });
    } catch (e) {
      throw new Error("Server nicht erreichbar – Verbindung prüfen");
    }
    // Cloudflare sends expired logins to its sign-in page.
    if (res.type === "opaqueredirect") throw new Error("Anmeldung abgelaufen – Seite neu laden");
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = typeof json.error === "string" ? json.error
        : res.status === 422 ? "Ungültiger Schlüssel (Format)"
        : `Anfrage fehlgeschlagen (HTTP ${res.status})`;
      const err = new Error(message);
      err.status = res.status;
      throw err;
    }
    return json;
  }

  // Validates a key with Garmin. Returns what to keep: signed in, the reference to the key now
  // stored in the account; without a login the key itself.
  async function checkKey(key) {
    const res = await postJson("/api/garmin/check", { key: key.trim() });
    return typeof res.key === "string" ? res.key : key.trim();
  }

  // Which account already has this key (keys are unique across accounts).
  function accountWithKey(key, except) {
    return store.accounts.find((a) => a.key === key && a.id !== except) || null;
  }

  // Replaces the active account's key; without any account, creates the first one ("main").
  // alias (optional, from the setup): the account's name.
  function setKey(key, alias) {
    key = key.trim();
    const acc = activeAccount();
    if (!acc) return addAccount(key, alias || "");
    if (alias && alias.trim()) acc.alias = Local.cleanAlias(alias, acc.alias);
    const other = accountWithKey(key, acc.id);
    if (other) throw new Error(`Dieser Schlüssel ist schon als „${other.alias}“ hinterlegt.`);
    if (acc.key === key) { saveAccounts(); notify(); return acc.id; }
    acc.key = key;
    if (acc.id === "main") Local.save("key", key);
    saveAccounts();
    // Another account's runs must not mix with this one: start over with a full sync.
    store.data = Local.emptyData();
    saveData();
    applyAccount();
    notify();
    showData();
    return acc.id;
  }

  // Adds an account and makes it the active one. The first account (or a free "main" slot)
  // goes to the classic storage ("key"), so older versions keep working with it.
  function addAccount(key, alias) {
    key = key.trim();
    const other = accountWithKey(key);
    if (other) throw new Error(`Dieser Schlüssel ist schon als „${other.alias}“ hinterlegt.`);
    if (store.accounts.length >= Local.MAX_ACCOUNTS) throw new Error(`Höchstens ${Local.MAX_ACCOUNTS} Schlüssel.`);
    const main = !store.accounts.some((a) => a.id === "main");
    const id = main ? "main" : Local.newAccountId(store.accounts);
    const fallback = main && !store.accounts.length ? "Mein Konto" : `Konto ${store.accounts.length + 1}`;
    // A new person starts with the default personal settings ("main" keeps what "settings" has).
    const account = { id, alias: Local.cleanAlias(alias, fallback), key, personal: main ? null : Local.personalOf(null) };
    if (main) {
      Local.save("key", key);
      // "main" reads its personal settings from "settings": a new person there starts fresh.
      if (store.accounts.length) {
        const fresh = Local.personalOf(null);
        store.global = Local.normalizeSettings(Object.assign({}, store.global, fresh));
        Local.save("settings", store.global);
      }
    }
    store.accounts.push(account);
    DataStore.remove(id); // nothing left over from an earlier account in this slot
    activate(id, true);
    return id;
  }

  // fresh: a new account, nothing to read (so a sync can start right away).
  function activate(id, fresh = false) {
    store.active = id;
    saveAccounts();
    applyAccount();
    hideStatusPop();
    let pending = Promise.resolve();
    if (fresh) {
      loadToken++;
      store.loading = false;
      store.data = Local.emptyData();
    } else {
      pending = loadData();
    }
    notify();
    showData();
    return pending;
  }

  function switchAccount(id) {
    if (id === store.active || !store.accounts.some((a) => a.id === id)) return Promise.resolve();
    return activate(id);
  }

  function renameAccount(id, alias) {
    const acc = store.accounts.find((a) => a.id === id);
    if (!acc) return;
    acc.alias = Local.cleanAlias(alias, acc.alias);
    saveAccounts();
    notify();
  }

  // Removes an account with its key and local data; the next one becomes active.
  function removeAccount(id) {
    const acc = store.accounts.find((a) => a.id === id);
    if (!acc) return;
    store.accounts = store.accounts.filter((a) => a.id !== id);
    if (id === "main") Local.remove("key");
    DataStore.remove(id);
    if (store.active === id) {
      activate(store.accounts.length ? store.accounts[0].id : null);
      if (!store.accounts.length) { Local.remove("accounts"); Local.remove("active"); }
    } else {
      saveAccounts();
      notify();
    }
  }

  function removeKey() {
    if (store.active) removeAccount(store.active);
  }

  function saveSettings(patch) {
    const before = store.settings;
    const acc = activeAccount();
    const personal = {};
    const global = {};
    for (const [k, v] of Object.entries(patch)) (Local.PERSONAL.includes(k) ? personal : global)[k] = v;
    // "main" keeps its personal settings in "settings" (as before accounts existed).
    if (acc && acc.personal) {
      acc.personal = Local.personalOf(Object.assign({}, acc.personal, personal));
      saveAccounts();
    } else {
      Object.assign(global, personal);
    }
    store.global = Local.normalizeSettings(Object.assign({}, store.global, global));
    Local.save("settings", store.global);
    applyAccount();
    if (before.garminZones !== store.settings.garminZones || before.maxHr !== store.settings.maxHr || before.gap !== store.settings.gap) showData();
    if (before.prognose !== store.settings.prognose) notify();
    if (Local.UNITS.some((u) => before.units[u] !== store.settings.units[u]) || before.timeline !== store.settings.timeline) applyUnits();
    if (before.goalWeight !== store.settings.goalWeight) goalsChanged();
    if (before.gridLines !== store.settings.gridLines) applyGridLines();
    queueVLines();
    notify();
    checkAutoSync();
  }

  // Syncs the active account. Bound to that account and its data: switching meanwhile is fine,
  // the result is stored for the account it belongs to.
  async function syncNow() {
    if (sync.running || !store.key || store.loading) return { ok: false };
    const id = store.active;
    const key = store.key;
    const data = store.data;
    sync.running = true;
    sync.account = id;
    data.lastAttempt = Date.now();
    notify();
    const full = Local.needsFullSync(data);
    let result;
    try {
      const body = await postJson("/api/garmin/sync", { key, since: full ? null : Local.syncSince(data.runs) });
      data.runs = Local.mergeRuns(data.runs, body.runs, body.full);
      if (body.hr_zones) data.zones = body.hr_zones;
      if (typeof body.device === "string" && body.device) data.device = body.device;
      data.complete = true;
      data.fields = Local.FIELDS;
      data.lastSuccess = Date.now();
      data.lastError = null;
      result = { ok: true, runs: data.runs.length };
    } catch (e) {
      data.lastError = e.status === 401 ? `${e.message}. Neuen Schlüssel in den Einstellungen hinterlegen.` : e.message;
      result = { ok: false, error: data.lastError };
    }
    sync.running = false;
    sync.account = null;
    // Unless the account was removed or got a new key meanwhile.
    const acc = store.accounts.find((a) => a.id === id);
    if (acc && acc.key === key) saveData(id, data);
    notify();
    if (store.data === data) showData();
    else checkAutoSync(); // the account now shown may be due as well
    if (result.ok) { loadPredictions(); loadPerformance(); loadAir(); }
    return result;
  }

  // ---- Race prediction: Garmin's run predictions (per day) and cycling FTP, kept with the data.
  // Optional: when Garmin refuses them for this key, the own model is used. At most every 12 h. ----

  const PRED_EVERY_MS = 12 * 3600 * 1000;
  let predLoading = false;

  async function loadPredictions(force = false) {
    if (predLoading || !store.key || store.loading || sync.running) return;
    const data = store.data;
    const id = store.active;
    const key = store.key;
    const old = data.predictions;
    if (!force && old && "rest_hr" in old && Date.now() - (old.at || 0) < PRED_EVERY_MS) return;
    const first = data.runs.reduce((m, r) => (r.start && (!m || r.start < m) ? r.start : m), null);
    predLoading = true;
    try {
      const body = await postJson("/api/garmin/predictions", { key, since: first ? first.slice(0, 10) : null });
      data.predictions = { available: Boolean(body.available), run: Array.isArray(body.run) ? body.run : [], ftp_bike: body.ftp_bike || null, rest_hr: body.rest_hr || null, at: Date.now() };
    } catch (e) {
      // Kept from before when Garmin is busy; otherwise marked as not available until the next try.
      data.predictions = Object.assign({ available: false, run: [], ftp_bike: null, rest_hr: null }, old || {}, { at: Date.now(), error: e.message });
    }
    predLoading = false;
    const acc = store.accounts.find((a) => a.id === id);
    if (acc && acc.key === key && store.data === data) {
      saveData(id, data);
      notify();
    }
  }

  // Everything the race prediction needs: all activities and body rows, max/resting HR per sport,
  // the chosen source and Garmin's values (demo: generated ones).
  function prognoseInput() {
    if (!state.all || !state.all.length) return null;
    const preds = store.key ? store.data.predictions : store.demo && store.demo.predictions;
    const raw = store.key ? store.data.zones : store.demo && store.demo.hr_zones;
    const maxHr = {};
    for (const s of ["run", "bike", "swim"]) {
      const z = zonesFor(s);
      maxHr[s] = z && z.max ? z.max : null;
    }
    const rest = raw && raw.run && raw.run.rest;
    return {
      key: `${state.all.length}|${state.all.length ? state.all[state.all.length - 1].t : 0}|${store.settings.prognose}|${preds ? preds.at || 1 : 0}|${JSON.stringify(maxHr)}|${rest}|${store.settings.gap}|${state.all.reduce((n, r) => n + (r.temp != null), 0)}`, // temperatures arrive later
      runs: state.all,
      maxHr,
      restHr: preds ? preds.rest_hr : null, // measured
      zoneRest: store.settings.garminZones ? rest : null,
      source: store.settings.prognose,
      garmin: preds && preds.available ? preds.run : [],
      ftpGarmin: preds ? preds.ftp_bike : null,
      garminAvailable: Boolean(preds && preds.available && preds.run && preds.run.length),
      garminChecked: Boolean(preds),
      demo: !store.key,
    };
  }

  // ---- Leistungszustand ("Relative Leistung"): not in Garmin's activity list, only in each
  // run's details. Fetched after the sync, newest runs first, a few per call with pauses (Garmin's
  // and our rate limits), kept with the run in the browser. ----

  const PC_BATCH = 10; // = the server's limit per call
  const PC_PAUSE_MS = 3000;
  const PC_SHOW_EVERY = 5; // calls between redraws while loading
  const pcState = { loading: false, off: false };

  function pcMissing(data) {
    return data.runs
      .filter((r) => r.sport === "run" && !("pc" in r) && !r.pc_none && /^\d+$/.test(String(r.id)))
      .sort((a, b) => (a.start < b.start ? 1 : -1));
  }

  async function loadPerformance() {
    if (pcState.loading || pcState.off || !store.key || store.loading || sync.running) return;
    const data = store.data;
    const id = store.active;
    const key = store.key;
    if (!pcMissing(data).length) return;
    pcState.loading = true;
    renderMetricBar();
    let calls = 0;
    let found = 0;
    for (;;) {
      if (store.data !== data || store.key !== key) break;
      const ids = pcMissing(data).slice(0, PC_BATCH).map((r) => String(r.id));
      if (!ids.length) break;
      let body;
      try {
        body = await postJson("/api/garmin/details", { key, ids });
      } catch (e) {
        // Details not reachable with this key at all: not again in this session. Rate limits and
        // network errors: the next sync tries again.
        if (e.status !== 429 && !found) pcState.off = true;
        break;
      }
      const values = (body && body.values) || {};
      for (const r of data.runs) {
        if (!(String(r.id) in values)) continue;
        const v = values[String(r.id)];
        if (v && Number.isFinite(v.pc)) { r.pc = v.pc; r.pc_end = v.pc_end; found += 1; } else r.pc_none = true;
      }
      saveData(id, data);
      calls += 1;
      if (body.partial) break;
      if (found && calls % PC_SHOW_EVERY === 0 && store.data === data) showData();
      await new Promise((resolve) => setTimeout(resolve, PC_PAUSE_MS));
    }
    pcState.loading = false;
    if (found && store.data === data) showData();
    else renderMetricBar();
  }

  // ---- Air temperature: historical weather for the rough start place and the time of a run or
  // ride. Fetched once per activity through our server and kept with it in the browser. ----

  const AIR_BATCH = 50; // = the server's limit per call
  const AIR_PAUSE_MS = 3000;
  const airState = { loading: false, asked: new Set() };

  async function loadAir() {
    if (airState.loading || !store.key || store.loading || sync.running) return;
    const data = store.data;
    const id = store.active;
    const key = store.key;
    let batch = Local.airMissing(data.runs, airState.asked, AIR_BATCH);
    if (!batch.length) return;
    airState.loading = true;
    renderMetricBar();
    let calls = 0;
    let found = 0;
    while (batch.length && store.data === data && store.key === key) {
      let body;
      try {
        body = await postJson("/api/weather", {
          items: batch.map((r) => ({ id: String(r.id), lat: r.place[0], lon: r.place[1], start: r.start, minutes: Math.min(2880, r.duration_min || 0) })),
        });
      } catch (e) {
        break; // weather service or rate limit: the next sync tries again
      }
      const values = (body && body.values) || {};
      // By id: a sync meanwhile may have replaced the activities.
      const ids = new Set(batch.map((r) => r.id));
      for (const r of data.runs) {
        if (!ids.has(r.id)) continue;
        if (Number.isFinite(values[r.id])) { r.air = values[r.id]; found += 1; } else airState.asked.add(r.id);
      }
      saveData(id, data);
      calls += 1;
      if (found && calls % 5 === 0 && store.data === data) showData();
      batch = Local.airMissing(data.runs, airState.asked, AIR_BATCH);
      if (batch.length) await new Promise((resolve) => setTimeout(resolve, AIR_PAUSE_MS));
    }
    airState.loading = false;
    if (found && store.data === data) showData();
    else renderMetricBar();
  }

  function checkAutoSync() {
    if (!store.key || store.loading || !store.settings.autoSync || sync.running || document.hidden) return;
    if (Local.isDue(store.data.lastAttempt, store.settings.intervalMin, Date.now())) syncNow();
  }

  // Effective HR zones of a sport: Garmin's per sport, or all from the one max HR.
  function zonesFor(sport) {
    const garmin = store.key ? store.data.zones : store.demo && store.demo.hr_zones;
    return Local.effectiveZones(store.settings, garmin && garmin[sport]);
  }

  function allZones() {
    const zones = {};
    for (const k of SPORT_KEYS) zones[k] = zonesFor(k);
    return zones;
  }

  function currentZones() {
    return zonesFor(isTri() ? "run" : state.sport);
  }

  // Shows the local runs, or demo data while no key is set.
  function showData() {
    if (store.key) {
      if (store.loading) {
        showEmpty("Lade gespeicherte Aktivitäten …");
        renderSports([]);
        return;
      }
      if (!store.data.runs.length) {
        showEmpty(sync.running && sync.account === store.active ? "Lade Aktivitäten von Garmin …" : store.data.complete ? "Noch keine Aktivitäten mit Herzfrequenz in Garmin." : "Noch nichts synchronisiert.");
        renderSports([]);
        return;
      }
      applyData({ source: "garmin", runs: store.data.runs, hr_zones: allZones() });
      return;
    }
    if (store.demo) {
      applyData({ source: "demo", runs: store.demo.runs, hr_zones: allZones() });
      return;
    }
    fetch("/api/demo", { headers: { Accept: "application/json" }, cache: "no-store" })
      .then((res) => { if (!res.ok) throw new Error(); return res.json(); })
      .then((demo) => { store.demo = demo; if (!store.key) showData(); })
      .catch((e) => { console.error(e && e.stack); showEmpty("Demodaten konnten nicht geladen werden."); });
  }

  function parseRuns(payload) {
    return Calc.parseRuns(payload, SPORTS, useGap());
  }

  // ---- Body data (Körper tab): from the person's own health receiver, cached in the browser ----
  // URL and read token live only in this browser (like the Garmin key); the request goes straight
  // from the browser to the receiver, never through this app's server.

  const BODY_REFRESH_MS = 15 * 60 * 1000;
  const body = { rows: [], trend: [], demo: null, error: null, loading: false, at: null };

  function bodySource() {
    return Body.normalizeSource(Local.load("bodySource"));
  }

  // Rows for the current data: the own source's days; demo days with the demo activities.
  function bodyRows(source) {
    if (bodySource()) return body.rows;
    if (source !== "demo") return [];
    if (!body.demo) body.demo = Body.parse(Body.demo());
    return body.demo;
  }

  function redrawBody() {
    body.trend = bodySource() ? Weight.trend(body.rows) : [];
    if (state.payload) applyData(state.payload);
    notify();
  }

  function loadBody() {
    const src = bodySource();
    if (!src) {
      body.rows = [];
      body.error = null;
      body.at = null;
      redrawBody();
      return Promise.resolve();
    }
    if (!body.rows.length) {
      const cached = Local.load("bodyData");
      if (cached) {
        body.rows = Body.parse(cached);
        body.trend = Weight.trend(body.rows);
      }
    }
    body.loading = true;
    return fetch(src.url, { headers: { Authorization: `Bearer ${src.token}`, Accept: "application/json" }, cache: "no-store", credentials: "omit" })
      .then((res) => {
        if (res.status === 401 || res.status === 403) throw new Error("Token abgelehnt");
        if (!res.ok) throw new Error(`Antwort ${res.status}`);
        return res.json();
      })
      .then((data) => {
        const rows = Body.parse(data);
        Local.save("bodyData", data);
        body.rows = rows;
        body.error = null;
        body.at = Date.now();
      })
      .catch((e) => {
        body.error = e && e.message && !/fetch|network|load/i.test(e.message) ? e.message : "nicht erreichbar (Adresse, Empfänger offline oder Adresse für diese Seite nicht freigegeben)";
      })
      .finally(() => {
        body.loading = false;
        redrawBody();
      });
  }

  function setBodySource(raw) {
    const src = raw ? Body.normalizeSource(raw) : null;
    if (raw && !src) return false;
    if (src) Local.save("bodySource", src);
    else Local.remove("bodySource");
    Local.remove("bodyData");
    body.rows = [];
    body.trend = [];
    loadBody();
    return true;
  }

  function computeBounds(runs, all) {
    return Calc.computeBounds(runs, all, sp());
  }

  function inPaceBounds(r) {
    const b = state.bounds.lanes ? state.bounds.lanes[r.lane] : state.bounds.pace;
    return r.pace >= b[0] && r.pace <= b[1];
  }

  const rebaseWindow = Calc.rebaseWindow;

  function createChart() {
    chart = echarts.init(el.chart, null, { renderer: "canvas" });
    // Lanes: any option update re-merges the piecewise visualMap, which then forgets which zones
    // are off (all chips active again while the points stay filtered). Every update carries the
    // selection along.
    const setOption = chart.setOption.bind(chart);
    chart.setOption = (opt, ...rest) => {
      const vm = opt && opt.visualMap;
      if (isLanes() && opt && state.bounds && state.bounds.lanes && !Array.isArray(vm) && !(vm && vm.selected)) {
        opt = Object.assign({}, opt, { visualMap: Object.assign({}, vm, { selected: zoneSelected() }) });
      }
      return setOption(opt, ...rest);
    };
    chart.setOption(baseOption());
    chart.on("datazoom", onDataZoom);
    chart.on("datazoom", queueVLines);
    chart.on("finished", queueVLines);
    chart.on("finished", positionGrip); // the plot's bottom moves with layout, strips and resizes
    chart.on("finished", () => { if (marked) drawMark(); drawRanges(); renderSlider(); });
    bindPlotHover();
    chart.on("datarangeselected", onHrRange);
    chart.on("click", onPointClick);
    chart.on("legendselectchanged", onLegendChange);
    // Capture phase: ECharts stops propagation of some wheel events on its canvas.
    window.addEventListener("wheel", onWheel, { passive: false, capture: true });
    bindSafariPinch();
    window.addEventListener("pagehide", () => { if (saveTimer) saveView(); });
    chart.getZr().on("mousedown", (e) => {
      const ev = e.event;
      pressAt = ev ? [ev.clientX, ev.clientY] : null;
    });
    el.popoverClose.addEventListener("click", hidePopover);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !el.popover.hidden) hidePopover();
    });
    document.addEventListener("pointerdown", (e) => {
      if (!el.popover.hidden && !el.popover.contains(e.target)) hidePopover();
    }, true);

    let narrow = isNarrow();
    // A resize redraws every point: during a burst (window or panel drag) at most every 150 ms,
    // and always once at the end.
    let resizeFrame = 0;
    let resizeLate = 0;
    let resizeAt = 0;
    const onResize = () => {
      resizeFrame = 0;
      const wait = resizeAt + 150 - performance.now();
      if (wait > 0) {
        if (!resizeLate) resizeLate = setTimeout(() => { resizeLate = 0; onResize(); }, wait);
        return;
      }
      resizeAt = performance.now();
      onResizeNow();
    };
    // Options first (lazy), then resize: one render instead of two.
    const onResizeNow = () => {
      chartWidth = el.chart.clientWidth;
      scheduleAnalysis();
      const lazy = { lazyUpdate: true };
      if (isLanes() && state.bounds) {
        // Lanes follow the height; another width class rebuilds the whole option.
        if (isNarrow() !== narrow) {
          narrow = !narrow;
          chart.resize();
          chart.setOption(baseOption(), { notMerge: true });
          chart.setOption({ series: state.stripSeries });
          recompute();
        } else {
          chart.setOption(gridOption(), lazy);
          chart.resize();
        }
        return;
      }
      const l = layout();
      if (isNarrow() !== narrow) {
        narrow = !narrow;
        chart.setOption({
          grid: l.grid,
          dataZoom: [Object.assign({ id: "dzX" }, l.xZoom)],
          visualMap: Object.assign({ range: hrRange().slice() }, l.visualMap),
          legend: l.legend,
          graphic: zoneLabelGraphic(l),
        }, lazy);
      } else {
        chart.setOption({ legend: l.legend, visualMap: { right: l.visualMap.right }, graphic: zoneLabelGraphic(l) }, lazy);
      }
      chart.resize();
    };
    const queueResize = () => { if (!resizeFrame) resizeFrame = requestAnimationFrame(onResize); };
    new ResizeObserver(queueResize).observe(el.chart);

    buildLevels();
    document.addEventListener("keydown", onLevelKey);
    // Reset also reloads the page (Jan's wish): the reset view is saved first, so the page comes
    // back in it, with fresh scripts and data.
    el.reset.addEventListener("click", () => {
      resetView();
      saveView();
      location.reload();
    });
    for (const button of el.sports.querySelectorAll("[data-sport]")) {
      button.addEventListener("click", () => setSport(button.dataset.sport));
    }
  }

  function applyData(payload) {
    state.payload = payload;
    state.source = payload.source;
    // Implausible activities (watch left running, GPS jumps) are left out of every view.
    const parsed = parseRuns(payload);
    const dropped = Calc.outliers(parsed);
    // The body days (Körper tab) join as rows of their own sport.
    state.all = parsed.filter((r) => !dropped.has(r)).concat(bodyRows(payload.source));
    state.dropped = [...dropped];
    state.zonesBySport = payload.hr_zones || {};
    const counts = renderSports(state.all);
    if (!state.all.length) {
      showEmpty(payload.source === "garmin" ? "Noch keine Aktivitäten synchronisiert." : "Noch keine Aktivitäten vorhanden.");
      return;
    }
    if (!chart) {
      // The saved view decides the sport; it is restored against that sport's bounds below.
      const saved = savedSport();
      if (saved) state.sport = saved;
    }
    if (!counts[state.sport]) state.sport = SPORT_KEYS.find((k) => counts[k]);
    showSport(false);
  }

  // ---- Left bar: metrics of the plot (one) or of the lanes (several, Shift+click) ----

  const metricsEl = document.getElementById("metrics");

  // The sport's metrics as picked (saved), without those no activity has (a fallback to speed).
  function selectedMetrics(sport = state.sport) {
    return Metrics.normalize(state.metricSel[sport], sport);
  }

  // The sport's activities -> state.lanes / laneRuns (several metrics, triathlon) or plotRuns.
  function applyMetrics(runs) {
    const sport = state.sport;
    const have = Metrics.counts(runs, sport);
    let picked = selectedMetrics().filter((k) => have[k] > 0);
    if (!picked.length) picked = ["speed"];
    state.metricCounts = have;
    state.metricsShown = picked;
    if (isTri()) {
      const m = picked[0];
      const name = m === "speed" ? "" : ` · ${Metrics.button(m, TRI).label}`;
      state.lanes = LANES.map((k) => ({ key: k, sport: k, metric: m, info: Metrics.info(m, k, SPORTS[k]), title: `${SPORTS[k].label}${name}` }));
      state.laneRuns = state.lanes.map((lane) => Metrics.withValue(runs.filter((r) => r.sport === lane.sport), m, lane.key));
      // Lanes without values (no temperature in the pool) stay, so the three sports keep their places.
      state.plotRuns = [];
      state.info = null;
    } else if (picked.length > 1) {
      state.lanes = picked.map((m) => ({ key: m, sport, metric: m, info: Metrics.info(m, sport, SPORTS[sport]), title: Metrics.button(m, sport).label }));
      state.laneRuns = state.lanes.map((lane) => Metrics.withValue(runs, lane.metric, lane.key));
      state.plotRuns = [];
      state.info = null;
    } else {
      state.lanes = null;
      state.laneRuns = [];
      // Body days without a weight (only kcal) have no "speed": always the days with a value.
      state.plotRuns = picked[0] === "speed" && sport !== BODY ? runs : Metrics.withValue(runs, picked[0], null);
      state.info = Metrics.info(picked[0], sport, SPORTS[sport]);
    }
    state.sig = `${sport}:${picked.join("+")}`;
    renderMetricBar();
  }

  // One plot: the y extent from the metric's values, time from all the sport's activities (a
  // metric only some activities have must not shorten the axis).
  function plotBounds(runs) {
    const b = computeBounds(state.plotRuns, state.all);
    if (state.plotRuns !== runs) b.t = computeBounds(runs, state.all).t;
    return b;
  }

  function renderMetricBar() {
    if (!metricsEl) return;
    const sport = state.sport;
    const keys = Metrics.list(sport);
    const shown = new Set(state.metricsShown || ["speed"]);
    const have = state.metricCounts || {};
    const sig = `${sport}|${keys.map((k) => `${k}:${have[k] > 0 ? 1 : 0}:${shown.has(k) ? 1 : 0}`).join()}|${pcState.loading ? 1 : 0}${airState.loading ? 1 : 0}`;
    if (metricsEl.dataset.sig === sig) return;
    metricsEl.dataset.sig = sig;
    const list = metricsEl.querySelector(".metrics__list");
    const combine = sport === TRI ? "" : " · Umschalt+Klick (Touch: lange drücken): kombinieren";
    list.replaceChildren(...keys.map((k) => {
      const b = Metrics.button(k, sport);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "metric";
      btn.dataset.metric = k;
      btn.setAttribute("aria-pressed", String(shown.has(k)));
      const none = !(have[k] > 0);
      btn.disabled = none;
      const loading = none && (k === "pc" ? pcState.loading && "Garmin" : k === "temp" && airState.loading && "Open-Meteo");
      btn.title = none
        ? `${b.title}: ${loading ? `wird von ${loading} geladen …` : "keine Werte in diesen Aktivitäten"}`
        : `${b.title}${combine}`;
      btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${b.icon}</svg><span>${escapeHtml(b.short)}</span>`;
      return btn;
    }));
    metricsEl.hidden = false;
  }

  function pickMetric(key, additive) {
    if (!chart || !state.bounds) return;
    const sport = state.sport;
    const next = Metrics.select(state.metricsShown || ["speed"], key, additive && sport !== TRI, sport);
    if (next.join() === (state.metricsShown || []).join()) return;
    state.metricSel[sport] = next;
    Local.save("metrics", state.metricSel);
    hidePopover();
    chart.dispatchAction({ type: "hideTip" });
    showSport(false);
    for (const fn of viewListeners) fn();
  }

  if (metricsEl) {
    let press = null;
    metricsEl.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-metric]");
      if (!btn || btn.disabled) return;
      if (press && press.done) { press = null; return; } // a long press already combined
      pickMetric(btn.dataset.metric, e.shiftKey);
    });
    // Touch: a long press combines (no Shift key there).
    metricsEl.addEventListener("pointerdown", (e) => {
      const btn = e.target.closest("[data-metric]");
      if (!btn || btn.disabled || e.pointerType === "mouse") return;
      press = { done: false, timer: setTimeout(() => { press.done = true; pickMetric(btn.dataset.metric, true); }, 500) };
    });
    const cancel = () => { if (press && !press.done) { clearTimeout(press.timer); press = null; } };
    metricsEl.addEventListener("pointerup", cancel);
    metricsEl.addEventListener("pointercancel", cancel);
    metricsEl.addEventListener("pointerleave", cancel);
    metricsEl.addEventListener("contextmenu", (e) => { if (e.target.closest("[data-metric]")) e.preventDefault(); });
  }

  // Builds the chart for state.sport from the preloaded activities. sportChanged: the y window
  // comes from that sport's own saved window instead of the current one.
  function showSport(sportChanged) {
    const tri = isTri();
    const runs = tri ? state.all.filter((r) => LANES.includes(r.sport)) : state.all.filter((r) => r.sport === state.sport);
    const before = state.sig;
    applyMetrics(runs);
    const bounds = isLanes() ? laneBounds(runs, state.all) : plotBounds(runs);
    // Lanes or one plot: another chart layout, rebuilt from state (also between lane sets).
    const rebuild = Boolean(chart && state.bounds) && (isLanes() || Boolean(state.bounds.lanes));
    const metricChanged = before !== state.sig && !sportChanged;
    el.empty.hidden = true;
    if (chart && state.bounds) {
      state.xPct = rebaseWindow(state.xPct, state.bounds.t, bounds.t);
      state.yPct = sportChanged || state.bounds.lanes || metricChanged || sp().metricKey
        ? (sp().metricKey ? [0, 100] : RunView.decodeWindow(state.yWindows[state.sport], bounds.pace))
        : rebaseWindow(state.yPct, state.bounds.pace, bounds.pace);
      if (state.hrRange) {
        const lo = Math.max(bounds.hr[0], state.hrRange[0]);
        const hi = Math.min(bounds.hr[1], state.hrRange[1]);
        state.hrRange = hi > lo ? [lo, hi] : null;
      }
    }
    state.runs = runs;
    state.bounds = bounds;
    state.outliers = (isLanes() ? state.laneRuns.flat() : state.plotRuns).filter((r) => !inPaceBounds(r)).length;
    const s = sp();
    // Weekly volume counts every activity of the sport (independent of the HR filter): the training
    // load. Triathlon: hours (km of different sports don't add up), split by sport per block.
    // Body: Ø kcal per logged day of each block (a sum would only count how often you logged).
    const vol = tri ? runs.map((r) => ({ t: r.t, distance: (r.duration || 0) / 60 }))
      : isBody() ? runs.filter((r) => r.kcal > 0).map((r) => ({ t: r.t, distance: r.kcal })) : runs;
    // The strips cover every plotted activity/day, not only those with volume (body: weight
    // readings years before the first logged kcal), so the time axis never ends inside the plot.
    let span = null;
    for (const r of runs) span = span ? [Math.min(span[0], r.t), Math.max(span[1], r.t)] : [r.t, r.t];
    const perDay = (blocks) => (isBody() ? blocks.map((b) => Object.assign(b, { km: b.runs ? b.km / b.runs : 0 })) : blocks);
    state.weeks = perDay(RunCluster.weeklyVolume(vol, span));
    state.volumeRef = Calc.stripRef(state.weeks.map((w) => w.km), s.weekRef);
    state.months = perDay(RunCluster.monthlyVolume(vol, span));
    state.monthRef = Calc.stripRef(state.months.map((m) => m.km), s.monthRef);
    state.quarters = perDay(RunCluster.quarterlyVolume(vol, span));
    state.quarterRef = Calc.stripRef(state.quarters.map((q) => q.km), s.quarterRef);
    state.years = perDay(RunCluster.yearlyVolume(vol, span));
    state.yearRef = Calc.yearRef(state.years.map((y) => y.km), s.yearRef);
    for (const x of STRIPS) state.split[x.id] = tri ? Calc.sportHours(state[x.id], runs, LANES) : [];
    state.laneBands = {};
    if (isLanes()) for (const lane of state.lanes) state.laneBands[lane.key] = lane.sport === BODY ? [BODY_BAND] : RunCluster.hrBands(laneZones(lane.sport), bounds.hr[0], bounds.hr[1]);
    state.zones = tri || isBody() ? null : state.zonesBySport[state.sport] || null;
    const bands = isLanes() ? [] : isBody() ? [BODY_BAND] : RunCluster.hrBands(state.zones, bounds.hr[0], bounds.hr[1]);
    const bandsChanged = bands.map((b) => `${b.key}:${b.lo}:${b.hi}`).join() !== state.bands.map((b) => `${b.key}:${b.lo}:${b.hi}`).join();
    state.bands = bands;
    state.rows = stripRows();
    const stripSeries = stripData();
    state.stripSeries = stripSeries;
    if (!chart) {
      restoreView();
      createChart();
      chart.setOption({ series: stripSeries });
    } else if (rebuild) {
      chart.setOption(baseOption(), { notMerge: true });
      chart.setOption({ series: stripSeries });
    } else {
      if (bandsChanged) {
        chart.setOption({ series: seriesDefs(), visualMap: { seriesIndex: scatterIndices() } }, { replaceMerge: ["series"] });
      }
      chart.setOption({ series: stripSeries });
      chart.setOption({
        grid: layout().grid,
        xAxis: { min: axisT()[0], max: axisT()[1] },
        yAxis: yAxisSport(),
        visualMap: { min: bounds.hr[0], max: bounds.hr[1], range: hrRange().slice(), right: layout().visualMap.right },
        legend: layout().legend,
        graphic: zoneLabelGraphic(layout()),
        dataZoom: [
          { id: "dzX", startValue: targetView()[0], endValue: targetView()[1] },
        ],
      });
    }
    el.chart.setAttribute("aria-label", tri
      ? `Triathlon: Schwimmen, Rad und Laufen untereinander nach Datum und ${Metrics.button(state.metricsShown[0], TRI).label}, gefärbt nach HF-Zone`
      : isLanes()
        ? `${s.label}: ${state.lanes.map((lane) => lane.title).join(", ")} untereinander nach Datum, gefärbt nach HF-Zone`
        : `${s.label}: ${s.many} nach Datum und ${s.metric}, gefärbt nach durchschnittlicher Herzfrequenz`);
    recompute();
    renderVolumeKey();
    applyView();
    renderCompareAll();
    scheduleSave();
  }

  // Time units switched on/off in the settings: strips, keys, presets (Entwicklung reads them itself).
  function applyUnits() {
    if (state.block && !unitOn(state.block.unit)) state.block = null;
    renderPresets();
    renderVolumeKey();
    applyStrips();
  }

  // Strip rows changed (units or grip): plot bottom, slider, axis labels and the strips themselves.
  function applyStrips() {
    if (!chart || !state.bounds) return;
    state.rows = stripRows();
    state.stripSeries = stripData();
    const l = layout();
    if (isLanes()) {
      chart.setOption(Object.assign(gridOption(l), {
        xAxis: state.lanes.map((_, i) => (i === state.lanes.length - 1 ? { axisLabel: { margin: stripBelow() + 8 } } : {})),
        series: state.stripSeries,
      }));
    } else {
      chart.setOption({
        grid: l.grid,
        xAxis: { axisLabel: { margin: stripBelow() + 8 } },
        series: state.stripSeries,
      });
    }
    for (const fn of viewListeners) fn(); // export preview
  }

  // ---- View: the plot shows the time window (state.xPct) and, with "Vergleich" on, the
  // comparison, plus 5 % of that span on each side (Calc.viewRange). The ECharts x slider is hidden;
  // the HTML time slider below the plot holds the window band and the comparison band. ----

  let compareHook = null; // insights.js: { range(input) -> [a, b] | null, setCustom([a, b], final) }
  let view = null; // [a, b] (ms) the plot shows
  let viewDispatch = false; // our own dataZoom: not a move by hand
  let viewAnim = 0;
  const VIEW_MS = 320;
  const chartHoverListeners = new Set();

  function reduceMotion() {
    return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function axisT() {
    return Calc.axisRange(state.bounds.t);
  }

  function windowT() {
    return windowValues(state.xPct, state.bounds.t);
  }

  // The visible part: set by hand (frame in the time slider, drag / wheel on the plot) or, by
  // default, the window (and comparison) with their margin.
  let viewManual = null;
  function targetView() {
    if (viewManual) return viewManual;
    const w = windowT();
    // Header preset or strip block: the period with a fixed margin (Jahr ±1 Monat … Woche ±1 Tag).
    if (state.block && BLOCK_MARGIN[state.block.unit]) {
      const m = BLOCK_MARGIN[state.block.unit] * DAY;
      const c = state.cmpRange;
      const ax = axisT();
      return [Math.max(ax[0], Math.min(w[0], c ? c[0] : w[0]) - m), Math.min(ax[1], Math.max(w[1], c ? c[1] : w[1]) + m)];
    }
    // A little room after the window for the trend's label, the same with the trend on or off:
    // the button must not move anything (Jan).
    return Calc.viewRange(w, state.cmpRange, axisT(), 0.05, Calc.FUTURE_PAD);
  }

  // The window or comparison moved: a view set by hand follows just far enough to show them.
  // Dragging the active window by hand pins the view (Jan: the lower handle stays put): the plot
  // and its frame don't follow the window; presets, blocks, sport and reset release it.
  let pinnedView = null;
  function pinView() {
    if (!viewManual && view) viewManual = view.slice();
    pinnedView = viewManual;
  }

  function keepInView() {
    if (!viewManual || viewManual === pinnedView) return;
    viewManual = Calc.keepVisible(viewManual, Calc.viewRange(windowT(), state.cmpRange, axisT()), axisT());
  }

  function compareOn() {
    return state.compareBySport[state.sport] === true;
  }

  function compareRange() {
    if (!compareOn() || !compareHook || !state.bounds || !state.runs.length) return null;
    return compareHook.range(LaufApp.trendInput());
  }

  // Window moved by hand (not by a block or preset): forget the block's start point.
  function movedByHand() {
    if (state.block && performance.now() > zoomUntil) state.block = null;
  }

  function setWindowPct(pct) {
    state.xPct = pct;
    state.cmpRange = compareRange();
    keepInView();
    applyView();
    scheduleStats();
    scheduleSave();
  }

  // animate: glide from the current view (the "Vergleich" toggle), else jump.
  function applyView(animate = false) {
    if (!chart || !state.bounds) return;
    state.cmpRange = compareRange();
    keepInView();
    const to = targetView();
    cancelAnimationFrame(viewAnim);
    viewAnim = 0;
    const from = view;
    if (animate && from && !reduceMotion()) {
      const t0 = performance.now();
      const step = (now) => {
        const f = Math.min(1, (now - t0) / VIEW_MS);
        const e = 1 - (1 - f) ** 3;
        setView([from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e]);
        viewAnim = f < 1 ? requestAnimationFrame(step) : 0;
      };
      viewAnim = requestAnimationFrame(step);
    } else {
      setView(to);
    }
    renderSlider();
    updateAnalysis();
  }

  const viewFrameListeners = new Set();
  // The chart redraws at most once per frame: pointer events can come faster than frames (and a
  // redraw of all points is the most expensive step), so only the latest view is dispatched.
  let viewFrame = 0;
  function setView(v) {
    view = v;
    if (!viewFrame) viewFrame = requestAnimationFrame(flushView);
    scheduleFitY();
    scheduleAnalysis();
    for (const fn of viewFrameListeners) fn();
  }

  function flushView() {
    viewFrame = 0;
    if (!chart || !view) return;
    viewDispatch = true;
    try {
      chart.dispatchAction({ type: "dataZoom", dataZoomId: "dzX", startValue: view[0], endValue: view[1] });
    } finally {
      viewDispatch = false;
    }
    drawRanges();
    if (marked) drawMark();
  }

  // Drag or pinch on the plot: the visible part moves, the window stays (it has its own band).
  function viewMovedByHand() {
    // From the model, not getOption() (which clones the whole option, data included).
    const dz = chart.getModel().findComponents({ mainType: "dataZoom", query: { dataZoomId: "dzX" } })[0];
    const range = dz && dz.getValueRange && dz.getValueRange();
    if (!range || !Number.isFinite(range[0])) return;
    view = [range[0], range[1]];
    viewManual = view.slice();
    scheduleFitY();
    scheduleAnalysis();
    for (const fn of viewFrameListeners) fn();
    drawRanges();
    renderSlider();
    if (marked) drawMark();
  }

  // Sets the visible part by hand (frame in the slider, wheel on the plot).
  function setViewManual(v) {
    const [lo, hi] = axisT();
    const span = Math.min(hi - lo, Math.max(7 * DAY, v[1] - v[0]));
    const a = Math.max(lo, Math.min(hi - span, v[0]));
    viewManual = [a, a + span];
    cancelAnimationFrame(viewAnim);
    setView(viewManual);
    renderSlider();
  }

  // ---- Window and comparison in the plot: tinted bands over the plot's height ----

  const rangesEl = document.getElementById("chart-ranges");

  function plotRects() {
    const model = chart.getModel();
    const rectOf = (i) => { const g = model.getComponent("grid", i); return g && g.coordinateSystem && g.coordinateSystem.getRect(); };
    const top = rectOf(0);
    const bottom = rectOf(isLanes() ? state.lanes.length - 1 : 0);
    return top && bottom ? { top, bottom } : null;
  }

  function drawRanges() {
    if (!rangesEl) return;
    const r = chart && state.bounds && state.runs.length ? plotRects() : null;
    if (!r) { rangesEl.hidden = true; return; }
    rangesEl.hidden = false;
    rangesEl.dataset.sport = state.sport; // the window band's fill: the sport's tint (see app.css)
    const { top, bottom } = r;
    rangesEl.style.left = `${top.x}px`;
    rangesEl.style.top = `${top.y}px`;
    rangesEl.style.width = `${top.width}px`;
    rangesEl.style.height = `${bottom.y + bottom.height - top.y}px`;
    const x = (t) => chart.convertToPixel({ xAxisIndex: 0 }, t) - top.x;
    const put = (node, range) => {
      node.hidden = !range;
      if (!range) return;
      const a = Math.max(0, x(range[0]));
      const b = Math.min(top.width, x(range[1]));
      node.hidden = !(b > a);
      node.style.left = `${a}px`;
      node.style.width = `${Math.max(0, b - a)}px`;
    };
    const [winBand, cmpBand] = rangesEl.children;
    put(winBand, windowT());
    put(cmpBand, state.cmpRange);
    rangesEl.classList.toggle("is-compare", Boolean(state.cmpRange));
    tintLanes(top);
    // Edges outside the visible part have no handle.
    for (const [node, range] of [[winBand, windowT()], [cmpBand, state.cmpRange]]) {
      for (const edge of node.querySelectorAll("[data-edge=a], [data-edge=b]")) {
        const at = range ? x(range[edge.dataset.edge === "a" ? 0 : 1]) : -1;
        edge.hidden = !(at >= -1 && at <= top.width + 1);
      }
    }
  }

  // Triathlon: the window fills each lane in its own sport's colour (single sports: app.css).
  const laneFill = document.getElementById("chart-ranges-lanes");
  function tintLanes(top) {
    const lanes = isTri() ? state.lanes : [];
    while (laneFill.children.length > lanes.length) laneFill.lastChild.remove();
    lanes.forEach((lane, i) => {
      const g = chart.getModel().getComponent("grid", i);
      const r = g && g.coordinateSystem && g.coordinateSystem.getRect();
      if (!r) return;
      const node = laneFill.children[i] || laneFill.appendChild(document.createElement("span"));
      node.dataset.sport = lane.sport;
      node.style.top = `${r.y - top.y}px`;
      node.style.height = `${r.height}px`;
    });
  }

  // ---- Edges of window and comparison in the plot: drag them like the handles in the slider ----
  // Hit-tested instead of covering the plot with handles: points right at an edge (the latest
  // activity often is) keep their tooltip and click. Only the moves are kept from ECharts while an
  // edge is dragged (it would pan the plot).

  const EDGE_HIT = 6; // px on each side
  const EDGE_HIT_TOUCH = 16;
  let edgeDrag = null; // {what, edge, id, x, grab, range, moved, last, pinned}

  function edgeAt(e) {
    if (!chart || !state.bounds || !state.runs.length || rangesEl.hidden) return null;
    if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return null; // marking a period (keys.js)
    const r = plotRects();
    if (!r) return null;
    const box = el.chart.getBoundingClientRect();
    const px = e.clientX - box.left;
    const py = e.clientY - box.top;
    const touch = e.pointerType === "touch";
    // The grip in the middle of the band's top line moves the whole period.
    for (const [what, i] of [["win", 0], ["cmp", 1]]) {
      const grip = rangesEl.children[i].querySelector("[data-edge=move]");
      const g = grip.getBoundingClientRect();
      const pad = touch ? 14 : 5;
      if (g.width && e.clientX >= g.left - pad && e.clientX <= g.right + pad && e.clientY >= g.top - pad && e.clientY <= g.bottom + pad) {
        return { what, edge: "move", d: 0, grab: 0 };
      }
    }
    if (py < r.top.y || py > r.bottom.y + r.bottom.height) return null;
    const hit = touch ? EDGE_HIT_TOUCH : EDGE_HIT;
    let best = null;
    // The window first: where the comparison touches it, the shared edge is the window's.
    for (const [what, range] of [["win", windowT()], ["cmp", state.cmpRange]]) {
      if (!range) continue;
      range.forEach((t, i) => {
        const at = chart.convertToPixel({ xAxisIndex: 0 }, t);
        if (at < r.top.x - 1 || at > r.top.x + r.top.width + 1) return;
        const d = Math.abs(px - at);
        if (d <= hit && (!best || d < best.d - 1)) best = { what, edge: i ? "b" : "a", d, grab: px - at };
      });
    }
    return best;
  }

  function markEdge(hit) {
    el.chart.classList.toggle("is-edge", Boolean(hit) && hit.edge !== "move");
    el.chart.classList.toggle("is-grip", Boolean(hit) && hit.edge === "move");
    for (const node of rangesEl.querySelectorAll("[data-edge]")) {
      node.classList.toggle("is-hot", Boolean(hit) && node.dataset.edge === hit.edge && node.parentElement.dataset.what === hit.what);
    }
  }

  function moveEdge(e) {
    const d = edgeDrag;
    if (!d || e.pointerId !== d.id) return;
    e.stopPropagation();
    if (!d.moved) {
      if (Math.abs(e.clientX - d.x) < 3) return;
      d.moved = true;
      // The plot stands still under the pointer; the comparison's drag releases it at the end.
      d.pinned = !viewManual;
      pinView();
      chart.dispatchAction({ type: "hideTip" });
      queueHover(null);
    }
    const r = plotRects();
    if (!r) return;
    if (d.edge === "move") {
      const v = view;
      d.last = Calc.shiftBar(d.range, ((e.clientX - d.x) * (v[1] - v[0])) / r.top.width, state.bounds.t);
      applyEdge(d, false);
      markEdgeText(d, (d.last[0] + d.last[1]) / 2);
      return;
    }
    const px = e.clientX - el.chart.getBoundingClientRect().left - d.grab;
    const t = chart.convertFromPixel({ xAxisIndex: 0 }, Math.max(r.top.x, Math.min(r.top.x + r.top.width, px)));
    const [lo, hi] = state.bounds.t;
    let [a, b] = d.range;
    if (d.edge === "a") a = Math.max(lo, Math.min(t, b - 7 * DAY));
    else b = Math.min(hi, Math.max(t, a + 7 * DAY));
    d.last = [a, b];
    applyEdge(d, false);
    markEdgeText(d, d.edge === "a" ? a : b);
  }

  function markEdgeText(d, t) {
    markTime({ t, text: `${d.what === "win" ? "Entwicklungszeitraum" : "Vergleich"} ${Calc.spanText(...d.last)}` });
  }

  function keepFromChart(e) { e.stopPropagation(); }

  function applyEdge(d, final) {
    if (d.what === "win") LaufApp.setTimeWindow(d.last, d.edge !== "move");
    else if (compareHook) compareHook.setCustom(d.last, final);
  }

  function endEdge(e) {
    const d = edgeDrag;
    if (!d || (e && e.pointerId !== d.id)) return;
    edgeDrag = null;
    window.removeEventListener("pointermove", moveEdge, true);
    window.removeEventListener("mousemove", keepFromChart, true);
    window.removeEventListener("pointerup", endEdge, true);
    window.removeEventListener("pointercancel", endEdge, true);
    markEdge(null);
    if (!d.moved) return;
    if (d.last) applyEdge(d, true);
    markTime(null);
    if (d.what === "cmp" && d.pinned) {
      viewManual = null;
      pinnedView = null;
      applyView(true);
    }
  }

  el.chart.addEventListener("pointerdown", (e) => {
    if (edgeDrag) { endEdge(); return; } // a second finger: pinch, not an edge
    const hit = e.button === 0 ? edgeAt(e) : null;
    if (!hit) return;
    const range = hit.what === "win" ? windowT() : state.cmpRange.slice();
    rememberBar(hit.what);
    edgeDrag = { what: hit.what, edge: hit.edge, grab: hit.grab, id: e.pointerId, x: e.clientX, range, moved: false, last: null };
    markEdge(hit);
    window.addEventListener("pointermove", moveEdge, true);
    window.addEventListener("mousemove", keepFromChart, true); // ECharts pans on mouse events
    window.addEventListener("pointerup", endEdge, true);
    window.addEventListener("pointercancel", endEdge, true);
  }, true);
  el.chart.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "touch") markEdge(e.buttons ? null : edgeAt(e));
  });
  el.chart.addEventListener("pointerleave", () => { if (!edgeDrag) markEdge(null); });
  // Touch: no page scroll and no pan by ECharts (it listens to touch events) while an edge moves.
  el.chart.addEventListener("touchstart", (e) => { if (edgeDrag && e.cancelable) e.preventDefault(); }, { capture: true, passive: false });
  window.addEventListener("touchmove", (e) => {
    if (!edgeDrag) return;
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
  }, { capture: true, passive: false });

  // ---- Analysis: "Linien", "Gleiche HF" and "Trend" under the cluster levels (global, saved) ----
  // Linien: the lines between the points on/off. Gleiche HF: points, clusters and lines group by
  // HR steps (width: Fibonacci) instead of zones; independent of Linien. Trend, always per zone:
  // A straight line per HR band through the window (Theil-Sen, robust), carried on past the
  // window's end by up to FORECAST_DAYS (dashed, as far as the plot reaches), labelled with its
  // change per month right after the window. On/off only adds or removes lines: axis and view stay.

  const FORECAST_DAYS = 91;
  const analysis = RunView.normalizeAnalysis(Local.load("analysis"));
  const anaButtons = [...document.querySelectorAll("#analysis [data-ana]")];
  const hrWidthBox = document.getElementById("hr-width");
  const hrWidthSelect = hrWidthBox.querySelector("select");
  let anaIds = new Set();
  let anaKey = "";

  function renderAnalysisButtons() {
    const width = `${analysis.hrWidth} bpm`;
    const titles = {
      lines: analysis.lines
        ? "Linien an: verbindet die Punkte je Gruppe. Klick: aus (Taste N)"
        : "Linien: verbindet die Punkte je Gruppe (Taste N)",
      hr: analysis.hr
        ? `Gleiche HF an: Linien und Cluster in Schritten von ${width}. Klick: zurück zu HF-Zonen (Taste H)`
        : "Gleiche HF: Linien und Cluster nach gleicher Ø Herzfrequenz statt nach HF-Zone (Taste H)",
      weight: isLanes()
        ? "Gewicht: nur mit einer einzelnen Kennzahl im Diagramm"
        : analysis.weight
          ? "Gewicht an: Ø über 7 Tage, Achse rechts in kg. Klick: aus (Taste B)"
          : "Gewicht: Verlauf (Ø über 7 Tage) über den Läufen, Achse rechts in kg (Taste B)",
      trend: analysis.trend
        ? "Trend an: gerade Linie je HF-Zone durch den Entwicklungszeitraum, gestrichelt fortgeführt. Klick: aus (Taste A)"
        : "Trend: gerade Linie je HF-Zone durch den Entwicklungszeitraum (robuste Regression), gestrichelt fortgeführt (Taste A)",
    };
    for (const b of anaButtons) {
      const k = b.dataset.ana;
      b.setAttribute("aria-pressed", String(analysis[k]));
      b.title = titles[k];
      if (k === "hr") b.hidden = isBody(); // body data has no heart rate
      if (k === "weight") {
        b.hidden = state.sport !== "run" || !hasWeight();
        b.disabled = isLanes();
      }
    }
    hrWidthBox.hidden = isBody() || !analysis.hr;
    hrWidthBox.querySelector("span").textContent = width;
    hrWidthSelect.value = String(analysis.hrWidth);
  }

  function analysisChanged(regroup) {
    Local.save("analysis", analysis);
    renderAnalysisButtons();
    if (regroup) { if (state.bounds) scheduleRecompute(); return; }
    anaKey = "";
    updateAnalysis();
  }

  hrWidthSelect.replaceChildren(...RunView.HR_WIDTHS.map((w) => new Option(`${w} bpm`, String(w))));
  hrWidthSelect.addEventListener("change", () => {
    analysis.hrWidth = Number(hrWidthSelect.value);
    analysisChanged(true);
  });

  for (const b of anaButtons) {
    b.addEventListener("click", () => {
      const k = b.dataset.ana;
      analysis[k] = !analysis[k];
      if (k === "weight") {
        Local.save("analysis", analysis);
        renderAnalysisButtons();
        updateWeight();
        fitY();
        return;
      }
      analysisChanged(k !== "trend");
    });
  }

  // ---- Weight curve over the runs ("Gewicht"): only with weight loaded from the person's own source
  // (Einstellungen → Körperdaten), never demo days. Its kg axis stands inside the plot on the
  // right, so switching it on or off moves nothing. ----

  function hasWeight() {
    return body.trend.length > 1;
  }

  function weightOn() {
    return analysis.weight && state.sport === "run" && !isLanes() && hasWeight();
  }

  const WEIGHT_INFO = { axisFmt: (v) => String(+v.toFixed(1)).replace(".", ","), steps: [0.5, 1, 2, 5, 10, 20], inverse: false };

  function weightAxis(t = shownT()) {
    const range = weightOn() ? Weight.range(body.trend, t) : [0, 1];
    const step = yStep(range, WEIGHT_INFO);
    const ticks = roundTicks(range, step);
    return {
      type: "value", position: "right", z: 4, show: weightOn(), min: range[0], max: range[1],
      interval: step, axisLine: { show: false }, axisTick: { show: false, customValues: ticks }, splitLine: { show: false },
      axisLabel: { customValues: ticks, inside: true, margin: 6, color: theme.text, fontSize: 12, fontWeight: 600, backgroundColor: theme.surface, borderRadius: 3, padding: [1, 3], formatter: WEIGHT_INFO.axisFmt },
    };
  }

  // In the text colour: the Körper amber would pass for a zone 4 line. Under the points (z 1), so they stay readable and clickable.
  function weightSeries() {
    return {
      id: "weight-line", type: "line", xAxisIndex: 0, yAxisIndex: 1, z: 1, silent: true, symbol: "none", animation: false, emphasis: { disabled: true },
      data: weightOn() ? body.trend : [], lineStyle: { color: theme.text, width: 3, opacity: 0.9, cap: "round", join: "round" },
    };
  }

  function updateWeight() {
    if (!chart || !state.bounds || isLanes()) return;
    const exists = chart.getModel().getSeries().some((s) => s.id === "weight-line");
    if (!exists && !weightOn()) return;
    chart.setOption({ yAxis: [{}, weightAxis()], series: [weightSeries()], graphic: zoneLabelGraphic(layout()) }, { silent: true, lazyUpdate: true });
  }

  // The bands of the chart: [{key, color, runs, axis, lineId}] (triathlon: per lane and zone).
  // ---- y axis: no pace slider; it fits the points of the switched-on zones in the visible part,
  // 5 % margin at the top and 10 % at the bottom (Calc.fitRange), within the sport's bounds. ----

  let fitFrame = 0;
  let fitKey = "";

  function fitValues(runs, t) {
    const out = [];
    for (const r of runs) if (r.t >= t[0] && r.t <= t[1]) out.push(r.pace);
    return out;
  }

  function shownT() {
    return view || targetView();
  }

  // ---- Goals ("Ziele", goals.js): the target pace as a line in the plot of pace or speed, in the
  // triathlon one per lane. The switch in Entwicklung shows and hides them; the axis reaches as far
  // as the line, a target nobody can see would be none. ----

  function goalLines(axis) {
    const lane = isLanes() ? state.lanes[axis] : null;
    if ((lane ? lane.metric : (state.metricsShown || ["speed"])[0]) !== "speed") return [];
    if (isBody()) { // "speed" is the weight there
      const kg = store.settings.goalWeight;
      return kg && Goals.state.show ? [{ pace: kg, label: `Zielgewicht · ${Goals.kgText(kg)}` }] : [];
    }
    const sport = lane ? lane.sport : state.sport;
    return Goals.paceLines(Goals.state, state.sport, Date.now()).filter((l) => l.sport === sport);
  }

  // The sport's bounds, widened to the goals.
  function withGoals(bounds, goals) {
    if (!goals.length) return bounds;
    const pad = (bounds[1] - bounds[0]) * 0.05;
    return [Math.min(bounds[0], ...goals.map((v) => v - pad)), Math.max(bounds[1], ...goals.map((v) => v + pad))];
  }

  // Labels take turns right and left, so two close targets stay readable.
  function goalSeries() {
    return (isLanes() ? state.lanes : [0]).map((_, axis) => ({
      id: `goals-${axis}`, type: "line", xAxisIndex: axis, yAxisIndex: axis, data: [], silent: true, symbol: "none", z: 5, animation: false,
      markLine: {
        silent: true, symbol: "none", animation: false, precision: 6,
        lineStyle: { color: theme.accent3, width: 2, type: "solid", opacity: 1 },
        data: goalLines(axis).map((l, i) => ({
          yAxis: l.pace,
          label: { position: i % 2 ? "insideStartTop" : "insideEndTop", formatter: l.label.replace(/[{}|]/g, " "), color: theme.accent3, fontSize: 12, fontWeight: 600, backgroundColor: theme.surface, borderRadius: 4, padding: [2, 6] },
        })),
      },
    }));
  }

  // Only once there was a goal: without one the chart stays as it is.
  let goalsDrawn = false;
  function updateGoals() {
    if (!chart || !state.bounds) return;
    const series = goalSeries();
    const any = series.some((x) => x.markLine.data.length);
    if (!any && !goalsDrawn) return;
    goalsDrawn = any;
    chart.setOption({ series }, { silent: true, lazyUpdate: true });
  }

  function goalsChanged() {
    if (!chart || !state.bounds || !state.filtered) return;
    updateGoals();
    fitY();
    for (const fn of viewListeners) fn(); // export preview
  }
  Goals.onChange(goalsChanged);

  // Single sport: [min, max] of the y axis.
  function fittedY() {
    const b = state.bounds;
    const runs = (state.filtered || []).filter((r) => {
      const i = RunCluster.bandIndex(r.hr, state.bands);
      return !(state.bands[i] && state.hiddenBands.has(state.bands[i].key));
    });
    const goals = goalLines(0).map((l) => l.pace);
    return Calc.fitRange(fitValues(runs, shownT()).concat(goals), sp().inverse, withGoals(b.pace, goals), sp().minSpan);
  }

  function fittedLanes() {
    const t = shownT();
    return state.lanes.map((lane, i) => {
      const k = lane.key;
      const bands = state.laneBands[k] || [];
      const runs = state.filtered.filter((r) => r.lane === k && !state.zonesOff.has(RunCluster.bandIndex(r.hr, bands)));
      const goals = goalLines(i).map((l) => l.pace);
      return Calc.fitRange(fitValues(runs, t).concat(goals), lane.info.inverse, withGoals(state.bounds.lanes[k], goals), lane.info.minSpan || 0);
    });
  }

  // The axis glides to its new range (about 200 ms) instead of jumping; a new target during the
  // glide (dragging) just redirects it. First draw, another sport or reduced motion: at once.
  let fitCur = null;
  let fitTarget = null;
  let fitAnim = 0;
  let fitLast = 0;
  const reducedMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };

  // Grid step from the target range (not the gliding one): lines slide along instead of
  // re-spacing every frame. Pace in 5/10/15/30 s and whole minutes, speeds in round km/h.
  const PACE_STEPS = [1 / 12, 1 / 6, 0.25, 0.5, 1, 2, 5];
  const NUM_STEPS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
  function yStep(range, info) {
    // Only steps the axis labels can show (not 2.5 as "3"): every line stands on its label.
    const shown = (c) => c % 1 === 0 || Number(info.axisFmt(c).replace(",", ".").replace(/[^\d.]/g, "")) === c;
    const list = info.steps || (info.axisFmt === fmtPace ? PACE_STEPS : NUM_STEPS.filter(shown));
    const span = range[1] - range[0];
    return list.find((c) => span / c <= 6) || list[list.length - 1];
  }

  // Multiples of `step` inside the range, not hugging its edges (a label there would run into the
  // lane title or the next lane).
  function roundTicks(range, step) {
    const out = [];
    const eps = Math.max(step * 1e-6, (range[1] - range[0]) * 0.04);
    for (let k = Math.ceil((range[0] + eps) / step); k * step < range[1] - eps && out.length < 50; k++) out.push(+(k * step).toFixed(6));
    return out;
  }

  function setYAxes(ranges, final = true) {
    const infos = isLanes() ? state.lanes.map((lane) => lane.info) : [sp(), WEIGHT_INFO];
    chart.setOption({ yAxis: ranges.map((r, i) => {
      const step = yStep(fitTarget ? fitTarget[i] : r, infos[i]);
      // Lines and labels on round values (5:00, 5:30, 140, 145), not counted from the axis
      // minimum: ECharts starts an explicit interval at the minimum.
      const ticks = roundTicks(r, step);
      return { min: r[0], max: r[1], interval: step, axisTick: { customValues: ticks }, axisLabel: { customValues: ticks, showMinLabel: true, showMaxLabel: true } };
    }) }, { silent: true, lazyUpdate: true });
    if (!isLanes()) state.yPct = [Calc.pctOf(ranges[0][0], state.bounds.pace), Calc.pctOf(ranges[0][1], state.bounds.pace)];
    if (final) { spreadTrendLabels(); drawRanges(); }
  }

  function fitStep(now) {
    const dt = Math.min(64, now - (fitLast || now - 16));
    fitLast = now;
    const k = 1 - Math.exp(-dt / 110); // ~300 ms to settle; a moving target is followed smoothly
    let done = true;
    fitCur = fitCur.map((r, i) => {
      const t = fitTarget[i];
      const span = Math.max(1e-9, t[1] - t[0]);
      const next = [r[0] + (t[0] - r[0]) * k, r[1] + (t[1] - r[1]) * k];
      if (Math.abs(next[0] - t[0]) > span * 0.002 || Math.abs(next[1] - t[1]) > span * 0.002) { done = false; return next; }
      return t.slice();
    });
    setYAxes(fitCur, done);
    fitAnim = done ? 0 : requestAnimationFrame(fitStep);
  }

  function fitY(immediate = false) {
    cancelAnimationFrame(fitFrame);
    fitFrame = 0;
    if (!chart || !state.bounds || !state.filtered) return;
    const ranges = isLanes() ? fittedLanes() : [fittedY()].concat(weightOn() ? [Weight.range(body.trend, shownT())] : []);
    const key = JSON.stringify(ranges) + state.sig;
    if (key === fitKey) return;
    const sameShape = fitKey.endsWith(state.sig) && fitCur && fitCur.length === ranges.length;
    fitKey = key;
    fitTarget = ranges;
    if (immediate || !sameShape || reducedMotion.matches) {
      cancelAnimationFrame(fitAnim);
      fitAnim = 0;
      fitCur = ranges.map((r) => r.slice());
      setYAxes(fitCur);
      return;
    }
    if (!fitAnim) { fitLast = 0; fitAnim = requestAnimationFrame(fitStep); }
  }

  function scheduleFitY() {
    if (!fitFrame) fitFrame = requestAnimationFrame(fitY);
  }

  function analysisBands() {
    const out = [];
    if (isLanes()) {
      state.lanes.forEach((lane, li) => {
        const k = lane.key;
        const bands = state.laneBands[k] || [];
        const runs = state.filtered.filter((r) => r.lane === k);
        bands.forEach((band, z) => {
          if (state.zonesOff.has(z)) return;
          const rs = runs.filter((r) => RunCluster.bandIndex(r.hr, bands) === z);
          out.push({ key: `${k}-z${z}`, color: zoneColor(z), runs: rs, axis: li, lineId: `line-${k}-z${z}`, inverse: lane.info.inverse, unit: lane.info.trendUnit || lane.info.unit, relative: lane.info.relative !== false, fmt: lane.info.fmt });
        });
      });
      return out;
    }
    state.bands.forEach((band, i) => {
      if (state.hiddenBands.has(band.key)) return;
      const rs = state.filtered.filter((r) => RunCluster.bandIndex(r.hr, state.bands) === i);
      out.push({ key: band.key, color: bandColor(band), runs: rs, axis: 0, lineId: `line-${band.key}`, inverse: sp().inverse, unit: sp().trendUnit || sp().unit, relative: sp().relative !== false, fmt: sp().fmt });
    });
    return out;
  }

  function updateAnalysis() {
    if (!chart || !state.bounds) return;
    const w = windowT();
    const v = shownT();
    const plot = layout().grid;
    const width = el.chart.clientWidth - plot.left - plot.right;
    const key = [state.sig, state.filtered.length, state.group, w.map(Math.round), analysis.trend, analysis.trend && [...v.map(Math.round), width], [...state.hiddenBands], [...state.zonesOff], theme.bg].join("|");
    if (key === anaKey) return;
    anaKey = key;
    const series = [];
    const ids = new Set();
    const winEnd = Math.min(w[1], Date.now());
    const end = winEnd + FORECAST_DAYS * DAY;
    trendLabels = [];
    for (const b of analysis.trend ? analysisBands() : []) {
      const axes = { xAxisIndex: b.axis, yAxisIndex: b.axis };
      const inWin = b.runs.map((r) => [r.t, r.pace]).filter((p) => p[0] >= w[0] && p[0] <= winEnd);
      const enough = inWin.length >= 6 && inWin[inWin.length - 1][0] - inWin[0][0] >= 21 * DAY;
      const line = enough ? Calc.theilSen(inWin) : null;
      if (!line) continue;
      const id = `ana-trend-${b.key}`;
      const fid = `ana-fc-${b.key}`;
      ids.add(id);
      ids.add(fid);
      const text = Calc.slopeText(line.slope, b.inverse, b.unit, b.relative ? line.at(winEnd) : null);
      // The label starts right after the window's end; without room there it ends at the plot's edge.
      const msPx = (v[1] - v[0]) / Math.max(1, width);
      const at = Math.min(end, v[1] - 2 * msPx, Math.max(winEnd, v[0]) + (textWidth(text) + 18) * msPx);
      const lid = `ana-lb-${b.key}`;
      if (at > w[0] && at > v[0]) {
        ids.add(lid);
        trendLabels.push({ id: lid, axis: b.axis, y: line.at(at) });
        series.push(Object.assign({
          id: lid, type: "line", data: [[Math.max(w[0], v[0]), line.at(Math.max(w[0], v[0]))], [at, line.at(at)]], z: 5, silent: true, symbol: "none",
          lineStyle: { color: b.color, opacity: 0 }, emphasis: { disabled: true }, animation: false,
          endLabel: { show: true, formatter: text, color: b.color, opacity: 1, fontSize: 11, fontWeight: 600, backgroundColor: theme.surface, borderRadius: 4, padding: [2, 5], align: "right", verticalAlign: "bottom", offset: [-4, -6] },
        }, axes));
      }
      series.push(Object.assign({
        id, type: "line", data: [[w[0], line.at(w[0])], [winEnd, line.at(winEnd)]], z: 4, silent: true, symbol: "none",
        lineStyle: { color: b.color, width: 2.5, opacity: 1, type: [7, 4] }, emphasis: { disabled: true }, animation: false,
      }, axes));
      // Carried on: finer dashes.
      series.push(Object.assign({
        id: fid, type: "line", data: [[winEnd, line.at(winEnd)], [end, line.at(end)]], z: 4, silent: true, symbol: "none",
        lineStyle: { color: b.color, width: 2, opacity: 0.8, type: [2, 4], cap: "round" }, emphasis: { disabled: true }, animation: false,
      }, axes));
    }
    for (const id of anaIds) {
      if (!ids.has(id)) series.push({ id, type: "line", data: [], endLabel: { show: false } });
    }
    anaIds = ids;
    // Label offsets computed on the current axes and sent with the lines: one update, not two.
    const offs = trendLabelOffsets();
    for (const sr of series) if (offs.has(sr.id) && sr.endLabel) sr.endLabel.offset = [-4, offs.get(sr.id)];
    chart.setOption({ series }, { silent: true, lazyUpdate: true });
  }

  // The labels stay beside the window while the plot is dragged, zoomed or resized: once it rests.
  let anaTimer = 0;
  function scheduleAnalysis() {
    if (!analysis.trend) return;
    clearTimeout(anaTimer);
    anaTimer = setTimeout(updateAnalysis, 80);
  }

  // Trend labels sit over the line ends; ends close together (bike zones) would stack the labels:
  // pushed apart vertically, per lane, at least one label height.
  let trendLabels = [];
  function spreadTrendLabels() {
    const offs = trendLabelOffsets();
    if (offs.size) chart.setOption({ series: [...offs].map(([id, dy]) => ({ id, endLabel: { offset: [-4, dy] } })) }, { silent: true, lazyUpdate: true });
  }

  function trendLabelOffsets() {
    const out = new Map();
    if (!trendLabels.length || !chart) return out;
    const GAP = 19; // label height + 1
    const byAxis = new Map();
    // Pixel of a value on the axis as it is being set (fitCur): the chart's own model may still
    // hold the previous metric's axis (lazy update), which put labels far off or out of sight.
    const infos = isLanes() ? state.lanes.map((lane) => lane.info) : [sp()];
    const pixel = (axis, y) => {
      const range = fitCur && fitCur[axis];
      const g = chart.getModel().getComponent("grid", axis);
      const r = g && g.coordinateSystem && g.coordinateSystem.getRect();
      if (!range || !r || !(range[1] > range[0]) || !infos[axis]) return chart.convertToPixel({ yAxisIndex: axis }, y);
      const f = (y - range[0]) / (range[1] - range[0]);
      return r.y + (infos[axis].inverse ? f : 1 - f) * r.height;
    };
    for (const l of trendLabels) {
      const py = pixel(l.axis, l.y);
      if (!Number.isFinite(py)) continue;
      if (!byAxis.has(l.axis)) byAxis.set(l.axis, []);
      byAxis.get(l.axis).push({ id: l.id, py });
    }
    for (const [axis, list] of byAxis) {
      // "at" is the line end the label sits on (label: 24 px above it to 6 px above it). Kept in
      // the plot, below the window / comparison tags of the top plot, and apart from each other.
      const g = chart.getModel().getComponent("grid", axis);
      const r = g && g.coordinateSystem && g.coordinateSystem.getRect();
      const minAt = r ? r.y + (axis === 0 ? 22 : 4) + 24 : -Infinity;
      const maxAt = r ? r.y + r.height + 4 : Infinity;
      list.sort((a, b) => a.py - b.py);
      let prev = -Infinity;
      for (const l of list) { l.at = Math.max(l.py, prev + GAP, minAt); prev = l.at; }
      let next = Infinity;
      for (let i = list.length - 1; i >= 0; i--) { const l = list[i]; l.at = Math.min(l.at, next - GAP, maxAt); next = l.at; }
      for (const l of list) out.set(l.id, -6 + (l.at - l.py));
    }
    return out;
  }


  // ---- Bars in the time lanes (here and in "Entwicklung"): double click zooms, wheel moves ----
  // bar: { node, track (the lane's element, for its width), current() -> [a, b] | null,
  // scale() -> the lane's [lo, hi], bounds() -> [lo, hi], min, apply([a, b], final, resize) }.
  // Double click: Entwicklungszeitraum and Sichtbereich (whole: true) go out to the whole range,
  // each on its own, again = back (Calc.wholeBar); the comparison halves around the clicked day,
  // again = back (Calc.zoomBar).
  // -> { double(e), shift(px) }: the wheel over the lane moves the bar (px as on the lane).
  const BAR_GLIDE_MS = 220;
  // The way back is shared by the same bar here and in "Entwicklung" (bar.name).
  // Entwicklungszeitraum and Sichtbereich always know their last position before the whole range,
  // however they got there (double click, "Gesamt", handles), also after a reload.
  const barMemo = {};
  {
    const saved = Local.load("barMemo") || {};
    for (const k of ["win", "view"]) {
      const r = saved[k];
      if (Array.isArray(r) && r.length === 2 && r.every(Number.isFinite) && r[1] > r[0]) barMemo[k] = r;
    }
  }
  function rememberBar(name) {
    if (!state.bounds || (name !== "win" && name !== "view")) return;
    const range = name === "win" ? windowT() : view;
    const [lo, hi] = name === "win" ? state.bounds.t : axisT();
    if (!range || (range[0] <= lo + DAY / 2 && range[1] >= hi - DAY / 2)) return; // whole: keep the last part
    barMemo[name] = range.slice();
    Local.save("barMemo", { win: barMemo.win, view: barMemo.view });
  }
  function bindBar(bar) {
    let anim = 0;
    let px = 0;
    let frame = 0;
    const glide = (from, to) => {
      cancelAnimationFrame(anim);
      if (reduceMotion()) { bar.apply(to, true, true); return; }
      const t0 = performance.now();
      const step = (now) => {
        const f = Math.min(1, (now - t0) / BAR_GLIDE_MS);
        const e = 1 - (1 - f) ** 3;
        bar.apply([from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e], f === 1, true);
        anim = f < 1 ? requestAnimationFrame(step) : 0;
      };
      anim = requestAnimationFrame(step);
    };
    const onDouble = (e) => {
      const range = bar.current();
      if (!range) return;
      e.preventDefault();
      e.stopPropagation();
      if (bar.whole) rememberBar(bar.name);
      const box = bar.track.getBoundingClientRect();
      const sc = bar.scale();
      const at = sc[0] + ((e.clientX - box.left) / Math.max(1, box.width)) * (sc[1] - sc[0]);
      const z = bar.whole ? Calc.wholeBar(range, barMemo[bar.name], bar.bounds()) : Calc.zoomBar(range, at, barMemo[bar.name] || null, bar.bounds(), bar.min);
      if (!bar.whole) barMemo[bar.name] = z.memo;
      if (z.range[0] !== range[0] || z.range[1] !== range[1]) glide(range, z.range);
    };
    bar.node.addEventListener("dblclick", onDouble);
    const flush = () => {
      frame = 0;
      const range = bar.current();
      const width = bar.track.clientWidth;
      if (!range || !width || !px) { px = 0; return; }
      const sc = bar.scale();
      const to = Calc.shiftBar(range, (px * (sc[1] - sc[0])) / width, bar.bounds());
      px = 0;
      if (to[0] !== range[0]) bar.apply(to, true, false);
    };
    return {
      double: onDouble, // for the empty part of the lane
      shift(d) {
        cancelAnimationFrame(anim);
        px += d;
        if (!frame) frame = requestAnimationFrame(flush);
      },
    };
  }

  // Wheel over a lane: horizontal or vertical scroll moves the bar the lane picks (pick(e) -> bar).
  // Pinch (ctrl/meta) stays with onWheel, which keeps the browser from zooming the page.
  function bindLaneWheel(lane, pick) {
    lane.addEventListener("wheel", (e) => {
      if (e.ctrlKey || e.metaKey) return;
      const mode = e.deltaMode;
      const bar = pick(e);
      if (!bar) return;
      e.preventDefault();
      const unit = mode === 1 ? 16 : mode === 2 ? lane.clientWidth : 1;
      bar.shift((e.deltaX || e.deltaY) * unit);
    }, { passive: false });
  }

  // ---- Time slider below the plot: the whole axis, window band, comparison band ----

  const slider = {
    root: document.getElementById("time-slider"),
    ticks: document.getElementById("time-slider-ticks"),
    ticksTop: document.getElementById("time-slider-ticks-top"),
    win: document.getElementById("time-slider-win"),
    cmp: document.getElementById("time-slider-cmp"),
    view: document.getElementById("time-slider-view"),
    tip: document.getElementById("time-slider-tip"),
    ticksKey: "",
    drag: null,
  };

  // Two scales, as in "Entwicklung": the frame's lane shows the whole axis; the upper lane
  // (window and comparison) is zoomed to the plot's visible part (with window and comparison), so
  // a week's handles stay apart. Frozen while a band is dragged, so it doesn't move under the pointer.
  function laneScale() {
    if (slider.drag && slider.drag.scale) return slider.drag.scale;
    const ax = axisT();
    if (!view) return ax;
    const w = windowT();
    const c = state.cmpRange;
    let a = Math.min(view[0], w[0], c ? c[0] : Infinity);
    let b = Math.max(view[1], w[1], c ? c[1] : -Infinity);
    a = Math.max(ax[0], a);
    b = Math.min(ax[1], b);
    return b > a ? [a, b] : ax;
  }

  function sliderPct(t, scale = axisT()) {
    const [lo, hi] = scale;
    return ((t - lo) / (hi - lo)) * 100;
  }

  function renderSlider() {
    if (!slider.root) return;
    const on = Boolean(chart && state.bounds && state.runs.length);
    slider.root.hidden = !on;
    if (!on) return;
    const z = layout().xZoom;
    slider.root.style.left = `${z.left}px`;
    slider.root.style.right = `${z.right}px`;
    slider.root.style.bottom = `${z.bottom}px`;
    slider.root.style.height = `${z.height}px`;
    const [lo, hi] = axisT();
    const key = `${state.sport}|${state.runs.length}|${lo}|${hi}`;
    if (key !== slider.ticksKey) {
      slider.ticksKey = key;
      const NS = "http://www.w3.org/2000/svg";
      slider.ticks.setAttribute("viewBox", `${(lo / DAY).toFixed(2)} 0 ${((hi - lo) / DAY).toFixed(2)} 10`);
      slider.ticks.replaceChildren(...state.runs.map((r) => {
        const l = document.createElementNS(NS, "line");
        const xx = (r.t / DAY).toFixed(2);
        l.setAttribute("x1", xx);
        l.setAttribute("x2", xx);
        l.setAttribute("y1", "0");
        l.setAttribute("y2", "10");
        return l;
      }));
      slider.ticksTop.replaceChildren(...[...slider.ticks.childNodes].map((n) => n.cloneNode()));
    }
    const lane = laneScale();
    slider.ticksTop.setAttribute("viewBox", `${(lane[0] / DAY).toFixed(2)} 0 ${((lane[1] - lane[0]) / DAY).toFixed(2)} 10`);
    const place = (node, range, scale = lane) => {
      node.hidden = !range;
      if (!range) return;
      const a = Math.max(0, sliderPct(range[0], scale));
      const b = Math.min(100, sliderPct(range[1], scale));
      node.style.left = `${a}%`;
      node.style.width = `${Math.max(0.4, b - a)}%`;
    };
    const w = windowT();
    place(slider.win, w);
    place(slider.cmp, state.cmpRange);
    if (view) place(slider.view, view, axisT());
    if (view) slider.view.title = `Sichtbereich ${Calc.spanText(view[0], view[1])}: Rahmen ziehen verschiebt, Griffe zoomen; Mausrad verschiebt. Doppelklick: ganzer Bereich, nochmal zurück. Der Entwicklungszeitraum bleibt`;
    slider.win.title = `Entwicklungszeitraum ${Calc.spanText(w[0], w[1])}: ziehen verschiebt, Griffe ändern die Länge; Mausrad verschiebt. Doppelklick: ganzer Bereich, nochmal zurück. Der Sichtbereich bleibt`;
    if (state.cmpRange) slider.cmp.title = `Vergleich ${Calc.spanText(...state.cmpRange)}: ziehen zum Verschieben, Kanten für die Länge. Doppelklick halbiert, nochmal zurück; Mausrad verschiebt`;
    if (slider.drag) showSliderTip();
  }

  // While dragging: the dates over the band.
  function showSliderTip() {
    const d = slider.drag;
    const range = rangeOf(d.what);
    if (!range) { slider.tip.hidden = true; return; }
    slider.tip.hidden = false;
    slider.tip.className = `time-slider__tip is-${d.what}`;
    slider.tip.textContent = `${{ cmp: "Vergleich", win: "Entwicklungszeitraum", view: "Sichtbereich" }[d.what]} ${Calc.spanText(...range)}`;
    const sc = d.what === "view" ? axisT() : laneScale();
    const center = (sliderPct(range[0], sc) + sliderPct(range[1], sc)) / 2;
    slider.tip.style.left = `${Math.max(0, Math.min(100, center))}%`;
  }

  function rangeOf(what) {
    return what === "cmp" ? state.cmpRange : what === "view" ? view : windowT();
  }

  function bindSlider() {
    if (!slider.root) return;
    const MIN = 7 * DAY;
    const start = (what) => (e) => {
      if (e.button !== 0 || !state.bounds) return;
      const range = rangeOf(what);
      if (!range) return;
      e.preventDefault();
      e.stopPropagation();
      rememberBar(what);
      const node = slider[what];
      node.setPointerCapture(e.pointerId);
      const edge = e.target.dataset && e.target.dataset.edge;
      const scale = what === "view" ? null : laneScale().slice();
      const [lo, hi] = scale || axisT();
      slider.drag = { what, scale, edge: edge || "move", x: e.clientX, range: range.slice(), perPx: (hi - lo) / slider.root.clientWidth };
      slider.root.classList.add("is-dragging");
      showSliderTip();
      let last = null;
      const move = (ev) => {
        const d = slider.drag;
        const dt = (ev.clientX - d.x) * d.perPx;
        let [a, b] = d.range;
        if (d.edge === "a") a = Math.min(a + dt, b - MIN);
        else if (d.edge === "b") b = Math.max(b + dt, a + MIN);
        else { a += dt; b += dt; }
        last = [a, b];
        apply(what, last, false, d.edge !== "move");
      };
      const up = () => {
        node.removeEventListener("pointermove", move);
        node.removeEventListener("pointerup", up);
        node.removeEventListener("pointercancel", up);
        if (last) apply(what, last, true, slider.drag.edge !== "move");
        slider.drag = null;
        slider.root.classList.remove("is-dragging");
        slider.tip.hidden = true;
        renderSlider(); // the upper lane re-fits to the view
      };
      node.addEventListener("pointermove", move);
      node.addEventListener("pointerup", up);
      node.addEventListener("pointercancel", up);
    };
    function apply(what, [a, b], final, resize) {
      if (what === "view") { setViewManual([a, b]); return; }
      if (what === "cmp") {
        if (compareHook) compareHook.setCustom([a, b], final);
        return;
      }
      LaufApp.setTimeWindow([a, b], resize);
    }
    slider.win.addEventListener("pointerdown", start("win"));
    slider.cmp.addEventListener("pointerdown", start("cmp"));
    slider.view.addEventListener("pointerdown", start("view"));
    // Keys like the bands in "Entwicklung": arrows a week, Shift the length.
    const keys = (what) => (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const range = rangeOf(what);
      if (!range) return;
      e.preventDefault();
      const step = e.key === "ArrowLeft" ? -7 * DAY : 7 * DAY;
      const [a, b] = range;
      if (e.shiftKey) { if (b + step - a >= MIN) apply(what, [a, b + step], true, true); }
      else apply(what, [a + step, b + step], true, false);
    };
    slider.win.addEventListener("keydown", keys("win"));
    slider.cmp.addEventListener("keydown", keys("cmp"));
    slider.view.addEventListener("keydown", keys("view"));
    // Double click zooms the bar, the wheel over its lane moves it (upper lane: the window,
    // over the comparison band: the comparison; lower lane: the visible part).
    const bars = {};
    for (const what of ["win", "cmp", "view"]) {
      bars[what] = bindBar({
        name: what,
        node: slider[what],
        track: slider.root,
        current: () => (state.bounds ? rangeOf(what) : null),
        scale: () => (what === "view" ? axisT() : laneScale()),
        bounds: () => (what === "view" ? axisT() : state.bounds.t),
        min: MIN,
        whole: what !== "cmp",
        apply: (r, final, resize) => apply(what, r, final, resize),
      });
    }
    const UPPER_LANE = 38; // px: the window lane is 34 high, the frame's lane starts at 42
    // Next to a bar in its lane: double click like on the bar.
    slider.root.addEventListener("dblclick", (e) => {
      if (!state.bounds) return;
      (e.clientY - slider.root.getBoundingClientRect().top < UPPER_LANE ? bars.win : bars.view).double(e);
    });
    bindLaneWheel(slider.root, (e) => {
      if (!state.bounds || slider.drag) return null;
      if (!slider.cmp.hidden && slider.cmp.contains(e.target)) return bars.cmp;
      const y = e.clientY - slider.root.getBoundingClientRect().top;
      return y < UPPER_LANE ? bars.win : view ? bars.view : null;
    });
  }
  bindSlider();

  // ---- "Vergleich" switch in the head of Entwicklung (per sport, saved) ----

  const compareToggle = document.getElementById("compare-toggle");

  const compareAll = document.getElementById("compare-all");

  // Sports with a tab (and data): the header switch sets all of them at once.
  function shownSports() {
    return [...el.sports.querySelectorAll("[data-sport]")].filter((b) => !b.disabled).map((b) => b.dataset.sport);
  }

  function renderCompareAll() {
    if (!compareAll) return;
    const sports = shownSports();
    compareAll.hidden = !state.bounds || !sports.length;
    const on = sports.filter((k) => state.compareBySport[k] === true).length;
    const mixed = on > 0 && on < sports.length;
    compareAll.setAttribute("aria-checked", mixed ? "mixed" : String(on > 0 && on === sports.length));
    compareAll.title = mixed
      ? "Vergleich ist nur für einen Teil der Sportarten an. Klick: für alle an (einzeln in „Entwicklung“ umschaltbar)"
      : on ? "Vergleich für alle Sportarten an. Klick: für alle aus" : "Vergleich für alle Sportarten aus. Klick: für alle an (einzeln in „Entwicklung“ umschaltbar)";
  }

  function compareChanged() {
    Local.save("compareOn", state.compareBySport);
    renderCompareToggle();
    viewManual = null; // the view fits window and comparison again
    applyView(true);
    for (const fn of viewListeners) fn();
  }

  if (compareAll) {
    compareAll.addEventListener("click", () => {
      const allOn = compareAll.getAttribute("aria-checked") === "true";
      for (const k of shownSports()) {
        if (allOn) delete state.compareBySport[k];
        else state.compareBySport[k] = true;
      }
      compareChanged();
    });
  }

  function renderCompareToggle() {
    renderAnalysisButtons();
    renderCompareAll();
    if (!compareToggle) return;
    compareToggle.setAttribute("aria-checked", String(compareOn()));
    compareToggle.title = compareOn()
      ? "Vergleichszeitraum an: im Diagramm grau neben dem Entwicklungszeitraum. Klick: aus"
      : "Vergleichszeitraum aus. Klick: an, das Diagramm zeigt ihn dann neben dem Entwicklungszeitraum";
  }

  if (compareToggle) {
    renderCompareToggle();
    compareToggle.addEventListener("click", () => {
      if (compareOn()) delete state.compareBySport[state.sport];
      else state.compareBySport[state.sport] = true;
      compareChanged();
    });
  }

  // ---- Hover over the plot: a line with the date; "Entwicklung" shows that week ----

  let plotHover = null; // t under the pointer
  let plotLevel = null; // {axis, x, y}: the plot (lane) under the pointer and its place there in px
  let hoverPoint = null; // value of the point ECharts has under the pointer (the one of its tooltip)

  // The period under the pointer: the same bins as the sparklines in "Entwicklung" (weeks, or
  // several weeks per point in long windows). Outside the window: no period, the line only.
  let binsCache = { key: "", bins: [] };
  function binAt(t) {
    const input = LaufApp.trendInput();
    if (!input) return null;
    const key = `${state.sport}|${input.window[0]}|${input.window[1]}|${state.runs.length}`;
    if (key !== binsCache.key) binsCache = { key, bins: Trends.binsFor({ runs: input.runs, window: input.window }) };
    return binsCache.bins.find(([a, b]) => t >= a && t < b) || null;
  }

  function onPlotHover(t, level) {
    const moved = (level && level.y) !== (plotLevel && plotLevel.y);
    plotLevel = level;
    if (t === plotHover) { if (moved) drawMark(); return; } // straight up or down
    plotHover = t;
    for (const fn of chartHoverListeners) fn(t);
    if (t == null) { if (!marked || marked.fromPlot) markTime(null); return; }
    markTime({ t, bin: binAt(t), fromPlot: true });
  }

  // Mouse moves come faster than frames: the hover line, the marked period and the tiles in
  // "Entwicklung" follow once per frame.
  let hoverFrame = 0;
  let hoverNext = null;
  let hoverLevel = null;
  function queueHover(t, level = null) {
    hoverNext = t;
    hoverLevel = level;
    if (!hoverFrame) hoverFrame = requestAnimationFrame(() => { hoverFrame = 0; onPlotHover(hoverNext, hoverLevel); });
  }

  function bindPlotHover() {
    const zr = chart.getZr();
    zr.on("mousemove", (e) => {
      if (!state.bounds || slider.drag) return;
      const grids = isLanes() ? state.lanes.map((_, i) => i) : [0];
      const axis = grids.findIndex((i) => chart.containPixel({ gridIndex: i }, [e.offsetX, e.offsetY]));
      if (axis < 0) queueHover(null);
      else queueHover(chart.convertFromPixel({ xAxisIndex: 0 }, e.offsetX), { axis, x: e.offsetX, y: e.offsetY });
    });
    zr.on("globalout", () => queueHover(null));
    chart.on("mouseover", (p) => { if (String(p.seriesId).startsWith("pts-")) hoverPoint = p.value; });
    chart.on("mouseout", (p) => { if (String(p.seriesId).startsWith("pts-")) hoverPoint = null; });
  }

  // ---- Grip between plot and strips: drag up = taller strips (the plot gives way) ----

  const grip = document.getElementById("strip-grip");

  function positionGrip() {
    if (!chart || !state.bounds || !state.runs.length || !timelineOn()) { grip.hidden = true; return; }
    const grid = chart.getModel().getComponent("grid", isLanes() ? state.lanes.length - 1 : 0);
    const rect = grid && grid.coordinateSystem && grid.coordinateSystem.getRect();
    if (!rect) return;
    grip.hidden = false;
    grip.style.left = `${rect.x}px`;
    grip.style.width = `${rect.width}px`;
    grip.style.top = `${rect.y + rect.height}px`;
    grip.setAttribute("aria-valuenow", String(Math.round(state.stripScale * 100)));
  }

  // ---- Hover in "Entwicklung": the hovered week (bin [a, b)) as band and line in the plot ----

  const cursor = document.getElementById("chart-cursor");
  let marked = null;

  function markTime(bin) {
    marked = bin;
    drawMark();
  }

  // marked: [a, b) from "Entwicklung" (band, line in the middle, the bin's dates) or
  // {t, fromPlot} from the pointer on the plot (line and day only).
  function drawMark() {
    if (!marked || !chart || !state.bounds || !state.runs.length) { cursor.hidden = true; return; }
    const r = plotRects();
    if (!r) { cursor.hidden = true; return; }
    const { top, bottom } = r;
    const x = (t) => chart.convertToPixel({ xAxisIndex: 0 }, t);
    // From the plot: the pointer's period as band (if inside the window), the line at the pointer.
    const plot = !Array.isArray(marked);
    const bin = plot ? marked.bin : marked;
    const [a, b] = bin || [marked.t, marked.t];
    const xa = Math.max(top.x, x(a));
    const xb = Math.min(top.x + top.width, x(b));
    const xm = plot ? x(marked.t) : (x(a) + x(b)) / 2;
    if (!Number.isFinite(xm) || xm < top.x || xm > top.x + top.width) { cursor.hidden = true; return; }
    cursor.hidden = false;
    cursor.style.left = `${top.x}px`;
    cursor.style.top = `${top.y}px`;
    cursor.style.width = `${top.width}px`;
    cursor.style.height = `${bottom.y + bottom.height - top.y}px`;
    const [band, line, label] = cursor.children;
    band.hidden = !bin;
    band.style.left = `${xa - top.x}px`;
    band.style.width = `${Math.max(0, xb - xa)}px`;
    line.style.left = `${xm - top.x}px`;
    label.textContent = marked.text || (bin ? Calc.binText(bin) : shortDate.format(marked.t));
    // The date over the line, kept inside the plot.
    const w = label.offsetWidth;
    label.style.left = `${Math.max(0, Math.min(top.width - w, xm - top.x - w / 2))}px`;
    drawLevel(top);
  }

  // Height and value of the point under the pointer. Checked against the pointer: when a rebuild
  // removes the hovered point, its mouseout never comes.
  function pointLevel({ axis, x, y }) {
    if (!hoverPoint) return null;
    const px = chart.convertToPixel({ xAxisIndex: axis }, hoverPoint[0]);
    const py = chart.convertToPixel({ yAxisIndex: axis }, hoverPoint[1]);
    return Math.hypot(px - x, py - y) <= (symbolSize(hoverPoint) / 2) * 1.35 + 3 ? { y: py, v: hoverPoint[1] } : null;
  }

  // The horizontal line under the pointer (triathlon: in its lane) with the value at the axis; on a
  // point it snaps to the point's value.
  function drawLevel(top) {
    const [hline, value] = [cursor.children[3], cursor.children[4]];
    const info = marked.fromPlot && plotLevel && (isLanes() ? (state.lanes[plotLevel.axis] || {}).info : sp());
    const point = info && pointLevel(plotLevel);
    const y = point ? point.y : info ? plotLevel.y : NaN;
    const v = point ? point.v : info ? chart.convertFromPixel({ yAxisIndex: plotLevel.axis }, y) : NaN;
    hline.hidden = value.hidden = !Number.isFinite(v);
    if (hline.hidden) return;
    hline.style.top = value.style.top = `${y - top.y}px`;
    value.textContent = info.fmt(v);
    // Left of the plot; a value wider than the axis labels reaches into the plot instead.
    value.style.left = `${Math.max(2 - top.x, -value.offsetWidth - 3)}px`;
  }

  function setStripScale(scale, save) {
    const next = Math.round(Math.max(STRIP_SCALE[0], Math.min(STRIP_SCALE[1], scale)) * 100) / 100;
    if (next !== state.stripScale) {
      state.stripScale = next;
      applyStrips();
    }
    if (save) Local.save("strips", { scale: state.stripScale });
  }

  {
    const saved = Local.load("strips");
    if (saved && Number.isFinite(saved.scale)) state.stripScale = Math.max(STRIP_SCALE[0], Math.min(STRIP_SCALE[1], saved.scale));
    let drag = null;
    let frame = 0;
    grip.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !chart) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      // Height of the switched-on strips at scale 1: the drag adds or removes pixels from it.
      const base = STRIPS.filter((x) => unitOn(x.unit)).reduce((n, x) => n + x.h, 0);
      drag = { y: e.clientY, scale: state.stripScale, base, next: state.stripScale };
      grip.classList.add("is-dragging");
    });
    grip.addEventListener("pointermove", (e) => {
      if (!drag) return;
      drag.next = (drag.base * drag.scale + (drag.y - e.clientY)) / drag.base;
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (drag) setStripScale(drag.next, false); });
    });
    const end = () => {
      if (!drag) return;
      cancelAnimationFrame(frame);
      frame = 0;
      setStripScale(drag.next, true);
      drag = null;
      grip.classList.remove("is-dragging");
    };
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
    grip.addEventListener("dblclick", () => setStripScale(1, true));
    grip.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowUp" ? 0.1 : e.key === "ArrowDown" ? -0.1 : 0;
      if (!step && e.key !== "Home") return;
      e.preventDefault();
      setStripScale(e.key === "Home" ? 1 : state.stripScale + step, true);
    });
  }

  // New theme: read its tokens and rebuild the chart option from the current state (windows,
  // HR filter, cluster and hidden zones all live in state, so nothing is lost).
  function applyTheme() {
    readTheme();
    renderVolumeKey();
    if (!chart || !state.bounds) return;
    chart.setOption(baseOption(), { notMerge: true });
    chart.setOption({ series: state.stripSeries });
    recompute(); // also refreshes the export preview (view listeners)
  }

  // ---- Sport switch (run / bike / swim): all sports are loaded, switching only redraws ----

  function renderSports(all) {
    const counts = { run: 0, bike: 0, swim: 0, tri: 0, body: 0 };
    for (const r of all) counts[r.sport] += 1;
    // Triathlon needs at least two of the three sports.
    if (SPORT_KEYS.filter((k) => counts[k]).length >= 2) counts.tri = counts.run + counts.bike + counts.swim;
    for (const button of el.sports.querySelectorAll("[data-sport]")) {
      const k = button.dataset.sport;
      const n = counts[k];
      button.disabled = !n;
      button.setAttribute("aria-pressed", String(k === state.sport && n > 0));
      // Körper only where body data exists (own source or demo); nobody else sees an empty tab.
      if (k === BODY) button.hidden = !n;
      button.title = k === TRI
        ? n ? "Triathlon: Schwimmen, Rad und Laufen untereinander" : "Triathlon: braucht Aktivitäten in mindestens zwei Sportarten"
        : k === BODY ? `Körper: Gewicht und Kalorien · ${n} ${n === 1 ? "Tag" : "Tage"}`
        : n ? `${SPORTS[k].label} · ${n} ${n === 1 ? SPORTS[k].one : SPORTS[k].many}` : `${SPORTS[k].label} · keine Aktivitäten mit HF`;
    }
    el.sports.hidden = false;
    return counts;
  }

  function setSport(sport) {
    if (!SPORTS[sport] || sport === state.sport || !chart || !state.bounds) return;
    hidePopover();
    chart.dispatchAction({ type: "hideTip" });
    if (!isLanes() && !sp().metricKey) state.yWindows[state.sport] = RunView.encodeWindow(state.yPct, state.bounds.pace);
    state.block = null; // another axis: the block zoom ends where it is
    viewManual = null;
    state.sport = sport;
    renderSports(state.all);
    showSport(true);
    renderCompareToggle();
    saveView();
    for (const fn of listeners) fn(); // settings dialog shows this sport's zones
  }

  function savedSport() {
    try {
      const data = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      return data && SPORTS[data.sport] ? data.sport : null;
    } catch (e) {
      return null;
    }
  }

  // ---- Export: the current view at a fixed 16:9 size, without sliders and controls ----

  const EXPORT_W = 1280;
  const EXPORT_H = 720;

  function exportTitle() {
    if (!state.bounds) return "";
    const s = sp();
    const t = windowValues(state.xPct, state.bounds.t);
    const hr = hrRange();
    const parts = [s.label, `${shortDate.format(t[0])} – ${shortDate.format(t[1])}`];
    if (!isTri() && (isLanes() || sp().metricKey)) parts.splice(1, 0, selectedMetrics().map((k) => Metrics.button(k, state.sport).label).join(", "));
    else if (isTri() && sp() && selectedMetrics()[0] !== "speed") parts.splice(1, 0, Metrics.button(selectedMetrics()[0], TRI).label);
    if (isLanes() && state.zonesOff.size) {
      parts.push(`HF-Zonen ${ZONE_NAMES.filter((_, i) => !state.zonesOff.has(i)).join(", ")}`);
    } else if (!isLanes() && state.hrRange) parts.push(`HF ${Math.round(hr[0])}–${Math.round(hr[1])}`);
    if (byHr()) parts.push(`gleiche HF (${analysis.hrWidth} bpm)`);
    if (state.group > 1) parts.push(`${state.group} ${s.many} je Punkt`);
    return parts.join(" · ");
  }

  function exportName(ext) {
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return `garmin-datenanalyse-${sp().slug}-${day}.${ext}`;
  }

  // Option for an offscreen chart: same data, windows, HR filter, zones and cluster as on screen.
  // Axes take the window as min/max, so no dataZoom is needed; legend, HR scale and km strip stay.
  function exportOption({ title }) {
    if (isLanes()) return exportTriOption({ title });
    const s = sp();
    const b = state.bounds;
    const t = windowValues(state.xPct, b.t);
    const y = windowValues(state.yPct, b.pace);
    const opt = baseOption();
    const top = title ? 112 : 76;
    const left = 92;
    const right = 32;
    delete opt.dataZoom;
    opt.backgroundColor = theme.bg;
    opt.tooltip = { show: false };
    opt.grid = { left, right, top, bottom: stripBelow() + 62 }; // room for axis labels and the km keys below
    opt.xAxis.min = t[0];
    opt.xAxis.max = t[1];
    opt.xAxis.axisLabel = Object.assign({}, opt.xAxis.axisLabel, { formatter: timeLabel(() => ({ span: t[1] - t[0] })) });
    const [main, kg] = opt.yAxis;
    Object.assign(main, { min: y[0], max: y[1], name: s.axis, nameGap: 54 });
    main.axisLabel = Object.assign({}, main.axisLabel, { showMinLabel: true, showMaxLabel: true });
    if (weightOn()) {
      Object.assign(kg, weightAxis(t));
      kg.axisLabel.backgroundColor = theme.bg;
    }
    // Without handles the bar shows no numbers: put the HR extent into its end labels.
    Object.assign(opt.visualMap, {
      show: false, calculable: false, right, top: title ? 64 : 22, itemHeight: 240, range: hrRange().slice(),
      text: [`${Math.round(b.hr[1])} bpm`, `Ø HF  ${Math.round(b.hr[0])}`],
    });
    opt.legend = Object.assign({}, opt.legend, {
      type: "plain",
      left,
      top: title ? 66 : 24,
      width: EXPORT_W - left - 430,
      formatter: "{name}",
      data: legendData(),
      selected: legendSelected(),
    });
    if (title) {
      opt.title = { text: title, left, top: 20, textStyle: { color: theme.text, fontSize: 22, fontWeight: 600, fontFamily: FONT } };
    }
    const data = new Map(state.series.map((x) => [x.id, x.data]));
    for (const x of stripData()) data.set(x.id, x.data);
    opt.series = opt.series.map((x) => Object.assign({}, x, { data: data.get(x.id) || [], silent: true })).concat(exportHrLines(), goalSeries(), weightOn() ? [weightSeries()] : []);
    opt.graphic = (state.volumeRef ? exportVolumeKeys(right) : [])
      .concat(weightOn() ? [Object.assign(weightTitle({ grid: opt.grid }), { top: top + 6 })] : []);
    return opt;
  }

  // Volume keys (as in the header), bottom right below the strip.
  function exportVolumeKeys(right) {
    {
      const y0 = EXPORT_H - 20;
      const textStyle = (text, x, align) => ({
        type: "text", x, y: y0, style: { text, fill: theme.text2, font: `13px ${FONT}`, align, verticalAlign: "middle" },
      });
      const keyAt = (x, name, ramp, ref) => {
        const stops = ramp.map((color, i) => ({ offset: i / (ramp.length - 1), color }));
        return [
          textStyle(`${name}  0`, x - 8, "right"),
          { type: "rect", shape: { x, y: y0 - 5, width: 86, height: 10, r: 2 }, style: { fill: new echarts.graphic.LinearGradient(0, 0, 1, 0, stops) } },
          textStyle(`${Math.round(ref)}+`, x + 94, "left"),
        ];
      };
      return STRIPS.filter((x) => unitOn(x.unit)).reverse()
        .flatMap((x, i) => keyAt(EXPORT_W - right - 124 - i * 270, isBody() ? `${BODY_STRIP_NAMES[x.unit]} Ø kcal` : x.name, theme[x.ramp], state[x.ref] || 0));
    }
  }

  // Lanes export: the same three lanes at 1280x720, the time window as axis extent, the zone key
  // top right and a sport key instead of the km ramps.
  function exportTriOption({ title }) {
    const b = state.bounds;
    const t = windowValues(state.xPct, b.t);
    const opt = baseOption();
    const top = title ? 96 : 56;
    const left = 92;
    const right = 32;
    delete opt.dataZoom;
    opt.backgroundColor = theme.bg;
    opt.tooltip = { show: false };
    const grids = Calc.lanes(top, stripBelow() + 62, EXPORT_H, state.lanes.length, LANE_GAP)
      .map((g) => ({ left, right, top: g.top, height: g.height }));
    opt.grid = grids;
    opt.xAxis = opt.xAxis.map((x, i) => Object.assign({}, x, {
      min: t[0],
      max: t[1],
      axisLabel: i === state.lanes.length - 1 ? Object.assign({}, x.axisLabel, { formatter: timeLabel(() => ({ span: t[1] - t[0] })) }) : x.axisLabel,
    }));
    opt.yAxis = opt.yAxis.map((y, i) => Object.assign({}, y, { name: y.name || state.lanes[i].info.unit }));
    Object.assign(opt.visualMap, { right, top: title ? 26 : 18 });
    const graphic = laneTitles(grids, false);
    if (title) {
      opt.title = { text: title, left, top: 20, textStyle: { color: theme.text, fontSize: 22, fontWeight: 600, fontFamily: FONT } };
    }
    const data = new Map(state.series.map((x) => [x.id, x.data]));
    for (const x of stripData()) data.set(x.id, x.data);
    opt.series = opt.series.map((x) => Object.assign({}, x, { data: data.get(x.id) || [], silent: true })).concat(exportHrLines(), goalSeries());
    // Metric lanes: the km keys as in one plot; triathlon: a sport key (strip colours) bottom right.
    if (!isTri()) {
      opt.graphic = graphic.concat(state.volumeRef ? exportVolumeKeys(right) : []);
      return opt;
    }
    const y0 = EXPORT_H - 20;
    LANES.slice().reverse().forEach((k, i) => {
      const x = EXPORT_W - right - 110 - i * 120;
      graphic.push(
        { type: "rect", shape: { x, y: y0 - 5, width: 12, height: 10, r: 2 }, style: { fill: theme.sport[k] } },
        { type: "text", x: x + 18, y: y0, style: { text: SPORTS[k].label, fill: theme.text2, font: `13px ${FONT}`, verticalAlign: "middle" } },
      );
    });
    graphic.push({ type: "text", x: EXPORT_W - right - 110 - LANES.length * 120 + 100, y: y0, style: { text: "Stunden", fill: theme.text2, font: `13px ${FONT}`, align: "right", verticalAlign: "middle" } });
    opt.graphic = graphic;
    return opt;
  }

  // API for the settings dialog and wizard (settings.js).
  const LaufApp = {
    get key() { return store.key; },
    get accounts() { return store.accounts.map((a) => ({ id: a.id, alias: a.alias, hint: Local.keyHint(a.key), active: a.id === store.active })); },
    get loading() { return store.loading; },
    addAccount,
    switchAccount,
    renameAccount,
    removeAccount,
    get settings() { return store.settings; },
    get data() { return store.data; },
    get syncing() { return sync.running && sync.account === store.active; },
    get syncBusy() { return sync.running; },
    get demoZones() { return store.demo && store.demo.hr_zones; },
    // Körper tab: own source (URL shown, token never), state of the last fetch.
    get body() {
      const src = bodySource();
      return { url: src ? src.url : "", configured: Boolean(src), days: body.rows.length, weights: body.rows.filter((r) => r.weight != null).length, error: body.error, loading: body.loading, at: body.at };
    },
    // Smoothed weight [[t, kg]] from the own source; null without weight (also with demo days).
    get weightTrend() { return hasWeight() ? body.trend : null; },
    setBodySource,
    refreshBody: () => loadBody(),
    keyHint: () => Local.keyHint(store.key),
    checkKey,
    setKey,
    removeKey,
    saveSettings,
    syncNow,
    currentZones,
    onChange: (fn) => listeners.add(fn),
    onView: (fn) => viewListeners.add(fn),
    // The plot's visible part [a, b] (ms); setView moves it like the frame under the plot.
    get view() { return view ? view.slice() : null; },
    // As far as Entwicklungszeitraum (the data) and Sichtbereich (the axis) can reach.
    get dataRange() { return state.bounds.t.slice(); },
    get axisRange() { return axisT(); },
    setView: (v) => { if (chart && state.bounds) setViewManual(v); },
    // The lanes in "Entwicklung" zoom and move their bars like the slider under the plot.
    bindBar, bindLaneWheel, rememberBar,
    onViewFrame: (fn) => viewFrameListeners.add(fn),
    // For the keyboard and Shift/Alt drag (keys.js): the plot area in px relative to #chart (all
    // lanes in Triathlon), the time at an x of it, and the comparison set by dates.
    plotBox: () => {
      const r = chart && state.bounds && state.runs.length ? plotRects() : null;
      return r ? { left: r.top.x, top: r.top.y, width: r.top.width, height: r.bottom.y + r.bottom.height - r.top.y } : null;
    },
    timeAt: (x) => (chart ? chart.convertFromPixel({ xAxisIndex: 0 }, x) : NaN),
    setCompareRange: ([a, b]) => {
      if (!chart || !state.bounds) return;
      if (!compareOn()) { state.compareBySport[state.sport] = true; compareChanged(); }
      if (compareHook) compareHook.setCustom([a, b], true);
    },
    // Input for the trends panel: the current sport's activities and time window.
    // Sets the time window by dates (from the trends timeline), clamped to the axis like the slider.
    // Moves the chart's time window. resize: each end stops at the data's edge; otherwise the
    // window keeps its length and slides. Returns the window actually set.
    zoomUnit,
    // Hover in "Entwicklung": [a, b) marked in the plot as band and line; null removes it.
    markTime,
    // Hover over the plot: fn(t) with the time under the pointer, null when it leaves.
    onChartHover: (fn) => chartHoverListeners.add(fn),
    // "Vergleich" in the header (global): with it the plot and the slider show the comparison.
    get compareOn() { return compareOn(); }, // for the current sport
    // From insights.js: range(input) -> the comparison [a, b] or null; setCustom([a, b], final)
    // when its band is dragged in the time slider.
    useCompare: (hook) => { compareHook = hook; applyView(); },
    // The comparison choice changed: the plot's view and bands follow.
    refreshView: () => applyView(),
    // The active rolling preset's unit (set by a header preset or a Vor- jump), else null.
    get rollingUnit() { return state.block && !state.block.calendar ? state.block.unit : null; },
    setTimeWindow: ([a, b], resize = false) => {
      if (!chart || !state.bounds) return null;
      const [lo, hi] = state.bounds.t;
      if (resize) { a = Math.max(lo, a); b = Math.min(hi, b); }
      const span = Math.min(hi - lo, Math.max(7 * DAY, b - a));
      const start = Math.max(lo, Math.min(hi - span, a));
      const pct = (t) => ((t - lo) / (hi - lo)) * 100;
      movedByHand();
      pinView();
      setWindowPct([pct(start), pct(start + span)]);
      return [start, start + span];
    },
    prognoseInput,
    get cmpRange() { return state.cmpRange ? state.cmpRange.slice() : null; },
    loadPredictions: () => loadPredictions(true),
    trendInput: () => (state.bounds ? {
      sport: state.sport,
      info: SPORTS[state.sport],
      runs: state.runs,
      window: windowValues(state.xPct, state.bounds.t),
      zones: state.zones,
      metrics: selectedMetrics(),
      laneZones: isTri() ? Object.fromEntries(LANES.map((k) => [k, laneZones(k)])) : null,
      sportInfo: SPORTS,
      garminZones: store.settings.garminZones,
      units: store.settings.units,
    } : null),
    formatDate: (t) => shortDate.format(t),
    get sport() { return state.sport; },
    get sportLabel() { return SPORTS[state.sport].label; },
    get hasChart() { return Boolean(chart && state.bounds && state.runs.length); },
    exportSize: [EXPORT_W, EXPORT_H],
    exportOption,
    fontFamily: FONT,
    exportTitle,
    exportName,
    get background() { return theme.bg; },
    get ramp() { return theme.ramp; },
    openSettings: () => {},
    openWizard: () => {},
  };
  window.LaufApp = LaufApp;

  loadStore();
  el.source.addEventListener("click", onStatusClick);
  // Pencil next to the pill (shown on hover): rename the active account in place.
  function editAlias() {
    const acc = activeAccount();
    if (!acc) return;
    editingAlias = true;
    hideStatusPop();
    el.sourceAlias.value = acc.alias;
    el.sourceAlias.style.width = `${Math.max(10, acc.alias.length + 2)}ch`;
    el.sourceAlias.hidden = false;
    renderStatus();
    el.sourceAlias.focus();
    el.sourceAlias.select();
  }
  function endAlias(save) {
    if (!editingAlias) return;
    editingAlias = false;
    const acc = activeAccount();
    el.sourceAlias.hidden = true;
    if (save && acc && el.sourceAlias.value.trim() && el.sourceAlias.value.trim() !== acc.alias) renameAccount(acc.id, el.sourceAlias.value);
    renderStatus();
    el.sourceEdit.focus({ preventScroll: true });
  }
  el.sourceEdit.addEventListener("click", editAlias);
  el.presets.addEventListener("click", (e) => {
    const step = e.target.closest("[data-step]");
    if (step) presetStep(Number(step.dataset.step));
    else if (e.target.closest(".preset__main")) {
      const unit = e.target.closest(".preset").dataset.unit;
      if (unit === "all") allClick();
      else presetClick(unit);
    }
  });
  el.sourceAlias.addEventListener("input", () => { el.sourceAlias.style.width = `${Math.max(10, el.sourceAlias.value.length + 2)}ch`; });
  el.sourceAlias.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); endAlias(true); }
    else if (e.key === "Escape") { e.stopPropagation(); endAlias(false); }
  });
  el.sourceAlias.addEventListener("blur", () => endAlias(true));
  document.getElementById("status-pop-close").addEventListener("click", hideStatusPop);
  document.getElementById("status-pop-retry").addEventListener("click", () => { hideStatusPop(); syncNow(); });
  document.getElementById("status-pop-settings").addEventListener("click", () => { hideStatusPop(); LaufApp.openSettings(); });
  document.getElementById("status-pop-switch").addEventListener("click", showAccountPop);
  document.getElementById("account-pop-close").addEventListener("click", hideStatusPop);
  document.getElementById("account-pop-manage").addEventListener("click", () => { hideStatusPop(); LaufApp.openSettings(); });
  document.addEventListener("pointerdown", (e) => {
    for (const pop of [document.getElementById("status-pop"), document.getElementById("account-pop")]) {
      if (!pop.hidden && !pop.contains(e.target) && !el.source.contains(e.target)) hideStatusPop();
    }
  }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !document.getElementById("account-pop").hidden) { hideStatusPop(); el.source.focus(); }
  });
  if (window.Theme) Theme.onChange(applyTheme);
  renderStatus();
  loadData(); // shows the data (and syncs if due) once read
  showData();
  setInterval(checkAutoSync, SYNC_CHECK_MS);
  loadBody();
  setInterval(() => { if (!document.hidden && bodySource()) loadBody(); }, BODY_REFRESH_MS);
  document.addEventListener("visibilitychange", checkAutoSync);
  // After settings.js has set up the dialogs: first visit without key opens the wizard.
  window.addEventListener("load", () => {
    if (!store.key && !Local.load("wizardSkipped")) LaufApp.openWizard();
    checkAutoSync();
  });
})();
