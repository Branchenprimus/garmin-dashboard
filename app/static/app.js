(function () {
  "use strict";

  const STORAGE_KEY = "laufanalyse.view";
  const SAVE_DELAY_MS = 300;
  const WHEEL_ZOOM_RATE = 0.01; // zoom factor = exp(delta * rate)
  const WHEEL_ZOOM_MAX = 40; // per frame: one mouse-wheel notch (~100) zooms at most ~1.5x
  const GARMIN_ACTIVITY_URL = "https://connect.garmin.com/app/activity/";
  const OPEN_ALL_WITHOUT_ASKING = 10;
  const POLL_MS = 60 * 1000;
  const DAY = 24 * 60 * 60 * 1000;
  const MONTHS = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
  const dayFormat = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });
  const shortDate = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit" });
  const timeFormat = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const number1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  const el = {
    chart: document.getElementById("chart"),
    stats: document.getElementById("stats"),
    source: document.getElementById("source"),
    levels: document.getElementById("group-levels"),
    reset: document.getElementById("reset"),
    popover: document.getElementById("popover"),
    popoverTitle: document.getElementById("popover-title"),
    popoverHint: document.getElementById("popover-hint"),
    popoverList: document.getElementById("popover-list"),
    popoverAll: document.getElementById("popover-all"),
    popoverClose: document.getElementById("popover-close"),
  };

  const css = getComputedStyle(document.documentElement);
  const token = (name) => css.getPropertyValue(name).trim();
  const theme = {
    surface: token("--surface-1"),
    surface2: token("--surface-2"),
    border: token("--border"),
    grid: token("--grid"),
    text: token("--text-primary"),
    text2: token("--text-secondary"),
    muted: token("--text-muted"),
    accent: token("--accent"),
    weekLine: token("--week-line"),
    ramp: ["--hr-1", "--hr-2", "--hr-3", "--hr-4", "--hr-5"].map(token),
  };

  const state = {
    runs: [],
    clusters: [],
    bounds: null, // { t, pace, hr } axis/scale extents
    outliers: 0, // runs slower than the pace extent
    xPct: [0, 100],
    yPct: [0, 100],
    hrRange: null, // selected HR filter [lo, hi]; null = everything
    weeks: [], // weekly volume of all runs
    volumeRef: null, // weekly km shown with the lightest colour
    zones: null, // personal Garmin HR zones {floors: [z1..z5]}
    bands: [], // HR bands (zones) used to split and connect points
    group: 1,
    hiddenBands: new Set(), // band keys switched off in the legend
    dataFrame: 0,
    statsFrame: 0,
    filtered: [],
    version: null,
    source: null,
  };

  let chart = null;

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  // 5.75 -> "5:45"
  function fmtPace(minPerKm) {
    if (!Number.isFinite(minPerKm)) return "–";
    let min = Math.floor(minPerKm);
    let sec = Math.round((minPerKm - min) * 60);
    if (sec === 60) { min += 1; sec = 0; }
    return `${min}:${String(sec).padStart(2, "0")}`;
  }

  function windowValues(pct, [lo, hi]) {
    return [lo + (pct[0] / 100) * (hi - lo), lo + (pct[1] / 100) * (hi - lo)];
  }

  function hrRange() {
    return state.hrRange || state.bounds.hr;
  }

  function isNarrow() {
    return el.chart.clientWidth < 560;
  }

  function layout() {
    const narrow = isNarrow();
    const top = narrow ? 96 : 64;
    return {
      grid: { left: narrow ? 70 : 92, right: narrow ? 12 : 20, top, bottom: 72 + STRIP_GAP + STRIP_H },
      yZoom: { left: narrow ? 4 : 8, width: narrow ? 22 : 26, top, bottom: 72 + STRIP_GAP + STRIP_H },
      xZoom: { left: narrow ? 70 : 92, right: narrow ? 12 : 20, bottom: 12, height: narrow ? 30 : 28 },
      visualMap: { right: narrow ? 40 : 56, top: 14, itemHeight: narrow ? 150 : 260 },
      // Phones show only the zone name; its bpm range is in the tooltip.
      legend: narrow
        ? { left: 8, width: el.chart.clientWidth - 16, top: 54, formatter: (name) => name.split(" ")[0] }
        : { left: 92, width: Math.max(160, el.chart.clientWidth - 92 - 440), top: 16, formatter: "{name}" },
      // On phones the slider sits where the axis title would be.
      yName: narrow ? "" : "Pace (min/km, höhenbereinigt)",
    };
  }

  function symbolSize(value) {
    const n = value[2];
    return n <= 1 ? 9 : Math.min(36, 9 + 3.4 * Math.sqrt(n - 1));
  }

  // Weekly volume strip below the plot: one cell per week, colour = km, number when it fits.
  const STRIP_GAP = 4;
  const STRIP_H = 22;
  // Sequential green (deliberately not the HR ramp), dark -> light = less -> more km.
  const VOLUME_RAMP = ["#22392e", "#2f5a45", "#4a8a69", "#7dbb98", "#bfe5cf"];

  function volumeColor(km) {
    if (!(km > 0)) return null;
    const x = Math.min(1, km / (state.volumeRef || 1)) * (VOLUME_RAMP.length - 1);
    const i = Math.min(VOLUME_RAMP.length - 2, Math.floor(x));
    const lo = hexToRgb(VOLUME_RAMP[i]);
    const hi = hexToRgb(VOLUME_RAMP[i + 1]);
    const f = x - i;
    return lo.map((v, k) => Math.round(v + (hi[k] - v) * f));
  }

  function renderWeek(params, api) {
    const cs = params.coordSys;
    const x0 = api.coord([api.value(0), state.bounds.pace[0]])[0];
    const x1 = api.coord([api.value(1), state.bounds.pace[0]])[0];
    const left = Math.max(cs.x, x0);
    const right = Math.min(cs.x + cs.width, x1);
    if (right <= left) return null;
    const children = [];
    // Week lines only when weeks are at least 6 px apart; zoomed out the strip alone shows the weeks.
    if (x1 - x0 >= 6 && x0 >= cs.x && x0 <= cs.x + cs.width) {
      children.push({
        type: "line",
        silent: true,
        shape: { x1: x0, y1: cs.y, x2: x0, y2: cs.y + cs.height },
        style: { stroke: theme.weekLine, lineWidth: 1 },
      });
    }
    const km = api.value(2);
    const rgb = volumeColor(km);
    const y = cs.y + cs.height + STRIP_GAP;
    const width = Math.max(0, right - left - 1);
    children.push({
      type: "rect",
      shape: { x: left + 0.5, y, width, height: STRIP_H, r: 2 },
      style: rgb ? { fill: `rgb(${rgb.join(",")})` } : { fill: theme.surface2, stroke: theme.border, lineWidth: 1 },
    });
    const label = String(Math.round(km));
    if (width >= label.length * 7 + 8) {
      const light = rgb && rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114 > 140;
      children.push({
        type: "text",
        silent: true,
        style: {
          text: label,
          x: left + width / 2,
          y: y + STRIP_H / 2,
          align: "center",
          verticalAlign: "middle",
          fill: !rgb ? theme.muted : light ? "#0d110f" : theme.text,
          font: "600 12px " + getComputedStyle(document.body).fontFamily,
        },
      });
    }
    return { type: "group", children };
  }

  function renderVolumeKey() {
    const key = document.getElementById("volume-key");
    if (!state.volumeRef) { key.hidden = true; return; }
    key.querySelector(".volume-key__ramp").style.background = `linear-gradient(90deg, ${VOLUME_RAMP.join(", ")})`;
    key.querySelector(".volume-key__max").textContent = `${Math.round(state.volumeRef)}+`;
    key.hidden = false;
  }

  function weekTooltip(params) {
    const w = state.weeks[params.value[4]];
    if (!w) return "";
    const { week, year } = RunCluster.isoWeek(w.start);
    const last = new Date(w.end - DAY / 2);
    return `<div class="tt"><strong>KW ${week}/${year}</strong>`
      + `<span>${shortDate.format(w.start)} – ${shortDate.format(last)}</span>`
      + `<span><b>${number1.format(w.km)}</b> km · ${w.runs} ${w.runs === 1 ? "Lauf" : "Läufe"}</span></div>`;
  }

  function tooltip(params) {
    if (params.seriesId === "weeks") return weekTooltip(params);
    if (!String(params.seriesId).startsWith("pts-")) return "";
    const c = state.clusters[params.value[4]];
    if (!c) return "";
    const zone = state.bands[c.band] ? `<span>${escapeHtml(bandName(state.bands[c.band]))}</span>` : "";
    if (c.n === 1) {
      const r = c.members[0];
      const real = Math.abs(r.realPace - r.pace) * 60 >= 2 ? ` <span>(real ${fmtPace(r.realPace)})</span>` : "";
      return `<div class="tt"><strong>${escapeHtml(dayFormat.format(r.t))}</strong>`
        + `<span>${escapeHtml(r.name)}</span>`
        + `<span>Pace <b>${fmtPace(r.pace)}</b> min/km${real}</span>`
        + `<span>Ø HF <b>${Math.round(r.hr)}</b> bpm</span>${zone}`
        + `<span>${number1.format(r.distance)} km</span>${clickHint(1)}</div>`;
    }
    return `<div class="tt"><strong>${c.n} Läufe · ${shortDate.format(c.tMin)} – ${shortDate.format(c.tMax)}</strong>`
      + `<span>Ø Pace <b>${fmtPace(c.pace)}</b> min/km (${fmtPace(c.paceMin)}–${fmtPace(c.paceMax)})</span>`
      + `<span>Ø HF <b>${Math.round(c.hr)}</b> bpm (${Math.round(c.hrMin)}–${Math.round(c.hrMax)})</span>${zone}`
      + `<span>Ø ${number1.format(c.distance)} km je Lauf · ${number1.format(c.totalDistance)} km gesamt</span>${clickHint(c.n)}</div>`;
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
    el.popoverTitle.textContent = `${linked.length} Läufe`;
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
      meta.textContent = `${fmtPace(run.pace)} · ${Math.round(run.hr)} bpm`;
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

  function onPointClick(params) {
    if (state.source !== "garmin" || !String(params.seriesId).startsWith("pts-")) return;
    const e = params.event && params.event.event;
    // A drag that started on a point pans the chart; it is not a click.
    if (pressAt && e && Math.hypot(e.clientX - pressAt[0], e.clientY - pressAt[1]) > 4) return;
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

  function hexToRgb(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  // Colour of an HR value on the same ramp the visualMap uses.
  function rampColor(hr) {
    const [lo, hi] = state.bounds.hr;
    const x = Math.max(0, Math.min(1, (hr - lo) / (hi - lo))) * (theme.ramp.length - 1);
    const i = Math.min(theme.ramp.length - 2, Math.floor(x));
    const a = hexToRgb(theme.ramp[i]);
    const b = hexToRgb(theme.ramp[i + 1]);
    const f = x - i;
    return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(",")})`;
  }

  function bandColor(band) {
    const [lo, hi] = state.bounds.hr;
    const a = Math.max(lo, band.lo);
    const b = Math.min(hi, band.hi);
    return rampColor((a + b) / 2);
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
    state.bands.forEach((band) => {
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
        // Slightly translucent with a surface ring, so overlapping long runs stay visible.
        itemStyle: { opacity: 0.82, borderColor: theme.surface, borderWidth: 1 },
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
        lineStyle: { color, width: 2, opacity: 0.75 },
        emphasis: { disabled: true },
      });
    });
    defs.push({
      id: "weeks",
      type: "custom",
      renderItem: renderWeek,
      data: [],
      encode: { x: [0, 1] },
      clip: false, // the volume strip sits below the plot; renderWeek clips horizontally itself
      z: 0,
    });
    return defs;
  }

  function scatterIndices() {
    return state.bands.map((_, i) => 1 + i * 2);
  }

  function baseOption() {
    const b = state.bounds;
    const l = layout();
    const zoomStyle = {
      filterMode: "none",
      realtime: true,
      // Default 100 ms throttling lets the window fall behind the pointer and lose movement.
      throttle: 0,
      brushSelect: false,
      backgroundColor: theme.surface2,
      borderColor: theme.border,
      fillerColor: "rgba(154, 209, 180, 0.16)",
      handleStyle: { color: theme.text, borderColor: theme.surface },
      moveHandleStyle: { color: theme.accent, opacity: 0.6 },
      emphasis: { handleStyle: { color: theme.accent }, moveHandleStyle: { color: theme.accent, opacity: 1 } },
      textStyle: { color: theme.text2, fontSize: 12 },
      showDataShadow: false,
    };
    return {
      animation: false,
      backgroundColor: "transparent",
      textStyle: { fontFamily: getComputedStyle(document.body).fontFamily, color: theme.text2 },
      grid: l.grid,
      xAxis: {
        type: "time",
        min: b.t[0],
        max: b.t[1],
        axisLine: { lineStyle: { color: theme.border } },
        axisTick: { show: false },
        splitLine: { show: false }, // week lines from the volume series replace the month grid
        axisLabel: {
          margin: STRIP_GAP + STRIP_H + 8,
          color: theme.text2,
          fontSize: 13,
          hideOverlap: true,
          formatter: (v) => {
            const d = new Date(v);
            return `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
          },
        },
      },
      yAxis: {
        type: "value",
        inverse: true, // faster pace at the top
        min: b.pace[0],
        max: b.pace[1],
        name: l.yName,
        nameLocation: "middle",
        nameGap: 44,
        nameTextStyle: { color: theme.text2, fontSize: 13 },
        axisLine: { show: false },
        splitLine: { lineStyle: { color: theme.grid } },
        axisLabel: { color: theme.text2, fontSize: 13, showMinLabel: false, showMaxLabel: false, formatter: fmtPace },
      },
      dataZoom: [
        Object.assign({}, zoomStyle, l.xZoom, {
          id: "dzX",
          type: "slider",
          xAxisIndex: 0,
          start: state.xPct[0],
          end: state.xPct[1],
          minValueSpan: 7 * DAY,
          labelFormatter: (v) => shortDate.format(v),
        }),
        Object.assign({}, zoomStyle, l.yZoom, {
          id: "dzY",
          type: "slider",
          yAxisIndex: 0,
          orient: "vertical",
          start: state.yPct[0],
          end: state.yPct[1],
          minValueSpan: 0.25,
          labelFormatter: fmtPace,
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
        {
          id: "inY",
          type: "inside",
          yAxisIndex: 0,
          filterMode: "none",
          throttle: 0,
          minValueSpan: 0.25,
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
        calculable: true,
        realtime: true,
        hoverLink: false,
        seriesIndex: scatterIndices(),
        dimension: 3,
        precision: 0,
        text: ["bpm", "Ø HF"],
        textGap: 10,
        textStyle: { color: theme.text2, fontSize: 13 },
        inRange: { color: theme.ramp },
        outOfRange: { color: theme.muted, opacity: 0.25 },
        indicatorStyle: { borderColor: theme.surface },
        handleStyle: { color: theme.text, borderColor: theme.surface },
        formatter: (v) => Math.round(v),
      },
      legend: Object.assign({
        type: "scroll",
        data: [],
        icon: "roundRect",
        itemWidth: 14,
        itemHeight: 4,
        itemGap: 14,
        textStyle: { color: theme.text2, fontSize: 13 },
        inactiveColor: theme.muted,
        pageTextStyle: { color: theme.text2 },
        pageIconColor: theme.text2,
        pageIconInactiveColor: theme.border,
      }, l.legend),
      tooltip: {
        trigger: "item",
        confine: true,
        backgroundColor: theme.surface2,
        borderColor: theme.border,
        textStyle: { color: theme.text, fontSize: 14 },
        formatter: tooltip,
      },
      series: seriesDefs(),
    };
  }

  // Slider drags carry the new window in the event; only fall back to the (cloning) getOption.
  function onDataZoom(params) {
    let known = true;
    for (const item of params.batch || [params]) {
      if (item.start == null || item.end == null) known = false;
      else if (item.dataZoomId === "dzX" || item.dataZoomId === "inX") state.xPct = [item.start, item.end];
      else if (item.dataZoomId === "dzY" || item.dataZoomId === "inY") state.yPct = [item.start, item.end];
      else known = false;
    }
    if (!known) readWindows();
    scheduleStats();
    scheduleSave();
  }

  function readWindows() {
    const zooms = chart.getOption().dataZoom || [];
    for (const dz of zooms) {
      if (dz.id === "dzX") state.xPct = [dz.start, dz.end];
      if (dz.id === "dzY") state.yPct = [dz.start, dz.end];
      if (dz.id === "inX" && !zooms.some((z) => z.id === "dzX")) state.xPct = [dz.start, dz.end];
    }
  }

  function onHrRange(params) {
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
    const hr = hrRange();
    state.filtered = state.runs.filter((r) => r.hr >= hr[0] && r.hr <= hr[1] && r.pace <= state.bounds.pace[1]);

    syncLevels();

    const perBand = RunCluster.clusterByBand(state.filtered, state.bands, state.group);
    state.clusters = [];
    const series = [{ id: "context", data: state.group > 1 ? state.filtered.map((r) => [r.t, r.pace]) : [] }];
    const legend = [];
    perBand.forEach((clusters, b) => {
      const band = state.bands[b];
      const points = clusters.map((c) => {
        c.band = b;
        state.clusters.push(c);
        return [c.t, c.pace, c.n, c.hr, state.clusters.length - 1];
      });
      series.push({ id: `pts-${band.key}`, data: points });
      // A line needs at least two points; it connects the band's points in time.
      series.push({ id: `line-${band.key}`, data: points.length > 1 ? points.map((v) => [v[0], v[1]]) : [] });
      if (points.length) legend.push(bandName(band));
    });
    chart.setOption({ series, legend: { data: legend, selected: legendSelected() } }, { silent: true });
    updateStats();
  }

  function updateStats() {
    state.statsFrame = 0;
    const t = windowValues(state.xPct, state.bounds.t);
    const p = windowValues(state.yPct, state.bounds.pace);
    const hr = hrRange();
    const visible = RunCluster.filterRuns(state.filtered, { t, pace: p, hr });
    const parts = [
      `${visible.length} von ${state.runs.length} Läufen`,
      `${shortDate.format(t[0])} – ${shortDate.format(t[1])}`,
      `HF ${Math.round(hr[0])}–${Math.round(hr[1])}`,
    ];
    if (state.group > 1) parts.push(`${state.clusters.length} Punkte à ${state.group}`);
    if (state.outliers) parts.push(`${state.outliers} Ausreißer ausgeblendet`);
    el.stats.textContent = parts.join(" · ");
  }

  function scheduleRecompute() {
    if (!state.dataFrame) state.dataFrame = requestAnimationFrame(recompute);
  }

  function scheduleStats() {
    if (!state.statsFrame) state.statsFrame = requestAnimationFrame(updateStats);
  }

  function resetView() {
    state.xPct = [0, 100];
    state.yPct = [0, 100];
    state.group = 1;
    state.hiddenBands.clear(); // legendAllSelect emits legendselectall, not legendselectchanged
    chart.dispatchAction({ type: "dataZoom", dataZoomId: "dzX", start: 0, end: 100 });
    chart.dispatchAction({ type: "dataZoom", dataZoomId: "dzY", start: 0, end: 100 });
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
    state.yPct = view.yPct;
    state.hrRange = view.hrRange;
    state.group = view.group;
    state.hiddenBands = new Set(view.hiddenBands);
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
      label.title = n === 1 ? "Jeder Lauf ein Punkt" : `${n} aufeinanderfolgende Läufe je Punkt`;
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "group";
      input.value = String(n);
      input.setAttribute("aria-label", n === 1 ? "1 Lauf je Punkt" : `${n} Läufe je Punkt`);
      input.addEventListener("change", () => {
        if (!input.checked) return;
        state.group = n;
        syncLevels();
        scheduleRecompute();
        scheduleSave();
      });
      const num = document.createElement("span");
      num.className = "level__n";
      num.textContent = String(n);
      label.insertAdjacentHTML("beforeend", levelIcon(n));
      label.prepend(input);
      label.append(num);
      return label;
    }));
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
    return chart.containPixel("grid", [x, y]) ? [x, y] : null;
  }

  function queueZoom(delta, at, pace) {
    const g = gridRect();
    wheel.zoom += delta;
    wheel.zoomPace = pace;
    wheel.anchor = [(at[0] - g.left) / g.width, (at[1] - g.top) / g.height];
    if (!wheel.frame) wheel.frame = requestAnimationFrame(applyWheel);
  }

  function onWheel(e) {
    if (!state.bounds) return;
    // Pinch must never zoom the whole page, even over the legend or the sliders.
    if (e.ctrlKey) e.preventDefault();
    const at = pointerInGrid(e);
    if (!at) return;
    e.preventDefault();
    // Firefox reports line units only if deltaMode is read before the deltas.
    const mode = e.deltaMode;
    const unit = mode === 1 ? 16 : mode === 2 ? gridRect().height : 1;
    let dx = e.deltaX * unit;
    let dy = e.deltaY * unit;
    if (e.ctrlKey) {
      queueZoom(dy || dx, at, e.shiftKey);
      return;
    }
    if (e.shiftKey && dx === 0) { dx = dy; dy = 0; } // Shift+mouse wheel scrolls sideways
    wheel.dx += dx;
    wheel.dy += dy;
    if (!wheel.frame) wheel.frame = requestAnimationFrame(applyWheel);
  }

  function applyWheel() {
    wheel.frame = 0;
    const g = gridRect();
    const b = state.bounds;
    let x = state.xPct;
    let y = state.yPct;
    // Content follows like a scrolled page: positive dx -> later dates, positive dy -> slower pace (y is inverted).
    if (wheel.dx) x = RunView.panWindow(x, (wheel.dx / g.width) * (x[1] - x[0]));
    if (wheel.dy) y = RunView.panWindow(y, (wheel.dy / g.height) * (y[1] - y[0]));
    if (wheel.zoom) {
      const delta = Math.max(-WHEEL_ZOOM_MAX, Math.min(WHEEL_ZOOM_MAX, wheel.zoom));
      const factor = Math.exp(delta * WHEEL_ZOOM_RATE);
      // Same minimum spans as the dataZoom minValueSpan, so state matches the real window.
      if (wheel.zoomPace) y = RunView.zoomWindow(y, factor, wheel.anchor[1], (0.25 / (b.pace[1] - b.pace[0])) * 100);
      else x = RunView.zoomWindow(x, factor, wheel.anchor[0], ((7 * DAY) / (b.t[1] - b.t[0])) * 100);
    }
    wheel.dx = 0;
    wheel.dy = 0;
    wheel.zoom = 0;
    const batch = [];
    if (x[0] !== state.xPct[0] || x[1] !== state.xPct[1]) batch.push({ dataZoomId: "dzX", start: x[0], end: x[1] });
    if (y[0] !== state.yPct[0] || y[1] !== state.yPct[1]) batch.push({ dataZoomId: "dzY", start: y[0], end: y[1] });
    if (batch.length) chart.dispatchAction({ type: "dataZoom", batch });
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

  function showStatus(status) {
    el.source.classList.toggle("badge--error", Boolean(status.error));
    if (status.source === "demo") {
      el.source.textContent = "Demodaten";
      el.source.title = "";
    } else if (status.error) {
      el.source.textContent = "Sync-Fehler";
      el.source.title = status.error;
    } else if (status.last_success) {
      el.source.textContent = `Garmin · ${timeFormat.format(new Date(status.last_success))}`;
      el.source.title = "Letzte erfolgreiche Synchronisierung";
    } else {
      el.source.textContent = "Garmin · erster Sync läuft";
      el.source.title = "";
    }
    el.source.hidden = false;
  }

  function parseRuns(payload) {
    return payload.runs
      .map((r) => {
        const real = Number(r.pace_min_km);
        const gap = Number(r.gap_min_km);
        return {
          id: r.id,
          t: Date.parse(r.start),
          hr: Number(r.avg_hr),
          pace: Number.isFinite(gap) && gap > 0 ? gap : real,
          realPace: real,
          name: r.name || "Lauf",
          distance: Number(r.distance_km) || 0,
        };
      })
      .filter((r) => Number.isFinite(r.t) && Number.isFinite(r.hr) && Number.isFinite(r.pace) && r.pace > 0);
  }

  function quantile(sorted, q) {
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
  }

  // Pace extent ends shortly after the slowest 2 %, so walking breaks or GPS glitches
  // (e.g. 36 min/km) don't squeeze every real run into a thin band.
  function computeBounds(runs) {
    let tMin = Infinity, tMax = -Infinity, hMin = Infinity, hMax = -Infinity;
    const paces = [];
    for (const r of runs) {
      if (r.t < tMin) tMin = r.t;
      if (r.t > tMax) tMax = r.t;
      if (r.hr < hMin) hMin = r.hr;
      if (r.hr > hMax) hMax = r.hr;
      paces.push(r.pace);
    }
    paces.sort((a, b) => a - b);
    const slowest = Math.min(paces[paces.length - 1], quantile(paces, 0.98) + 0.75);
    return {
      t: [tMin - 7 * DAY, tMax + 7 * DAY],
      pace: [Math.floor((paces[0] - 0.1) * 4) / 4, Math.ceil((slowest + 0.1) * 4) / 4],
      hr: [Math.floor(hMin) - 1, Math.ceil(hMax) + 1],
    };
  }

  // Re-express a window in the new axis bounds. A window touching an edge stays
  // pinned to it, so newly synced runs appear without moving the sliders.
  function rebaseWindow(pct, oldBounds, newBounds) {
    const [v0, v1] = windowValues(pct, oldBounds);
    const span = newBounds[1] - newBounds[0];
    const toPct = (v) => Math.max(0, Math.min(100, ((v - newBounds[0]) / span) * 100));
    const start = pct[0] <= 0 ? 0 : toPct(v0);
    const end = pct[1] >= 100 ? 100 : toPct(v1);
    return end > start ? [start, end] : [0, 100];
  }

  function createChart() {
    chart = echarts.init(el.chart, null, { renderer: "canvas" });
    chart.setOption(baseOption());
    chart.on("datazoom", onDataZoom);
    chart.on("datarangeselected", onHrRange);
    chart.on("click", onPointClick);
    chart.on("legendselectchanged", onLegendChange);
    el.chart.addEventListener("wheel", onWheel, { passive: false });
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
    new ResizeObserver(() => {
      chart.resize();
      if (isNarrow() !== narrow) {
        narrow = !narrow;
        const l = layout();
        chart.setOption({
          grid: l.grid,
          yAxis: { name: l.yName },
          dataZoom: [Object.assign({ id: "dzX" }, l.xZoom), Object.assign({ id: "dzY" }, l.yZoom)],
          visualMap: Object.assign({ range: hrRange().slice() }, l.visualMap),
          legend: l.legend,
        });
      } else {
        chart.setOption({ legend: layout().legend });
      }
    }).observe(el.chart);

    buildLevels();
    el.reset.addEventListener("click", resetView);
  }

  function applyData(payload) {
    showStatus(payload);
    state.source = payload.source;
    state.version = payload.version;
    const runs = parseRuns(payload);
    if (!runs.length) {
      el.stats.textContent = payload.source === "garmin" ? "Noch keine Läufe synchronisiert." : "Noch keine Läufe vorhanden.";
      return;
    }
    const bounds = computeBounds(runs);
    if (chart && state.bounds) {
      state.xPct = rebaseWindow(state.xPct, state.bounds.t, bounds.t);
      state.yPct = rebaseWindow(state.yPct, state.bounds.pace, bounds.pace);
      if (state.hrRange) {
        const lo = Math.max(bounds.hr[0], state.hrRange[0]);
        const hi = Math.min(bounds.hr[1], state.hrRange[1]);
        state.hrRange = hi > lo ? [lo, hi] : null;
      }
    }
    state.runs = runs;
    state.bounds = bounds;
    state.outliers = runs.filter((r) => r.pace > bounds.pace[1]).length;
    // Weekly volume counts every run (independent of the HR filter): it is the total training load.
    state.weeks = RunCluster.weeklyVolume(runs);
    const weekKms = state.weeks.map((w) => w.km).filter((km) => km > 0).sort((x, y) => x - y);
    state.volumeRef = weekKms.length ? Math.max(5, quantile(weekKms, 0.95)) : null;
    renderVolumeKey();
    state.zones = payload.hr_zones || null;
    const bands = RunCluster.hrBands(state.zones, bounds.hr[0], bounds.hr[1]);
    const bandsChanged = bands.map((b) => `${b.key}:${b.lo}:${b.hi}`).join() !== state.bands.map((b) => `${b.key}:${b.lo}:${b.hi}`).join();
    state.bands = bands;
    const weekData = state.weeks.map((w, i) => [w.start, w.end, w.km, w.runs, i]);
    if (!chart) {
      restoreView();
      createChart();
      chart.setOption({ series: [{ id: "weeks", data: weekData }] });
    } else {
      if (bandsChanged) {
        chart.setOption({ series: seriesDefs(), visualMap: { seriesIndex: scatterIndices() } }, { replaceMerge: ["series"] });
      }
      chart.setOption({ series: [{ id: "weeks", data: weekData }] });
      chart.setOption({
        xAxis: { min: bounds.t[0], max: bounds.t[1] },
        yAxis: { min: bounds.pace[0], max: bounds.pace[1] },
        visualMap: { min: bounds.hr[0], max: bounds.hr[1], range: hrRange().slice() },
        dataZoom: [
          { id: "dzX", start: state.xPct[0], end: state.xPct[1] },
          { id: "dzY", start: state.yPct[0], end: state.yPct[1] },
        ],
      });
    }
    recompute();
    scheduleSave();
  }

  function getJson(url) {
    return fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" }).then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    });
  }

  function poll() {
    getJson("/api/status")
      .then((status) => {
        if (status.version !== state.version) return getJson("/api/runs").then(applyData);
        showStatus(status);
      })
      .catch(() => {})
      .finally(() => setTimeout(poll, POLL_MS));
  }

  getJson("/api/runs")
    .then((payload) => {
      applyData(payload);
      if (payload.source !== "demo") setTimeout(poll, POLL_MS);
    })
    .catch(() => {
      el.stats.textContent = "Läufe konnten nicht geladen werden.";
    });
})();
