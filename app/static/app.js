(function () {
  "use strict";

  const MAX_GROUP = 50;
  const POLL_MS = 60 * 1000;
  const DAY = 24 * 60 * 60 * 1000;
  const MONTHS = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
  const dayFormat = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });
  const shortDate = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit" });
  const number1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  const el = {
    chart: document.getElementById("chart"),
    stats: document.getElementById("stats"),
    source: document.getElementById("source"),
    keyMin: document.getElementById("key-min"),
    keyMax: document.getElementById("key-max"),
    group: document.getElementById("group"),
    groupValue: document.getElementById("group-value"),
    reset: document.getElementById("reset"),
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
    ramp: ["--hr-1", "--hr-2", "--hr-3", "--hr-4", "--hr-5"].map(token),
  };

  const state = {
    runs: [],
    clusters: [],
    bounds: null,
    xPct: [0, 100],
    yPct: [0, 100],
    group: 1,
    frame: 0,
    version: null,
  };

  let chart = null;

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function pace(durationMin, distanceKm) {
    if (!distanceKm) return "–";
    const perKm = durationMin / distanceKm;
    let min = Math.floor(perKm);
    let sec = Math.round((perKm - min) * 60);
    if (sec === 60) { min += 1; sec = 0; }
    return `${min}:${String(sec).padStart(2, "0")} min/km`;
  }

  function windowValues(pct, [lo, hi]) {
    return [lo + (pct[0] / 100) * (hi - lo), lo + (pct[1] / 100) * (hi - lo)];
  }

  function isNarrow() {
    return el.chart.clientWidth < 560;
  }

  function layout() {
    const narrow = isNarrow();
    return {
      grid: { left: narrow ? 70 : 92, right: narrow ? 12 : 20, top: 18, bottom: 72 },
      yZoom: { left: narrow ? 4 : 8, width: narrow ? 22 : 26, top: 18, bottom: 72 },
      xZoom: { left: narrow ? 70 : 92, right: narrow ? 12 : 20, bottom: 12, height: narrow ? 30 : 28 },
      // On phones the slider sits where the axis title would be; the header key names the unit.
      yName: narrow ? "" : "Ø Herzfrequenz (bpm)",
    };
  }

  function symbolSize(value) {
    const n = value[2];
    return n <= 1 ? 9 : Math.min(36, 9 + 3.4 * Math.sqrt(n - 1));
  }

  function tooltip(params) {
    const c = state.clusters[params.value[3]];
    if (!c) return "";
    if (c.n === 1) {
      const r = c.members[0];
      return `<div class="tt"><strong>${escapeHtml(dayFormat.format(r.t))}</strong>`
        + `<span>${escapeHtml(r.name)}</span>`
        + `<span>Ø HF <b>${Math.round(r.hr)}</b> bpm</span>`
        + `<span>${number1.format(r.distance)} km · ${pace(r.duration, r.distance)}</span></div>`;
    }
    return `<div class="tt"><strong>${c.n} Läufe</strong>`
      + `<span>Ø HF <b>${Math.round(c.hr)}</b> bpm (${Math.round(c.hrMin)}–${Math.round(c.hrMax)})</span>`
      + `<span>${shortDate.format(c.tMin)} – ${shortDate.format(c.tMax)}</span>`
      + `<span>Ø ${number1.format(c.distance)} km</span></div>`;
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
      dataBackground: { lineStyle: { color: theme.muted, opacity: 0.5 }, areaStyle: { color: theme.muted, opacity: 0.15 } },
      selectedDataBackground: { lineStyle: { color: theme.accent }, areaStyle: { color: theme.accent, opacity: 0.2 } },
      handleStyle: { color: theme.text, borderColor: theme.surface },
      moveHandleStyle: { color: theme.accent, opacity: 0.6 },
      emphasis: { handleStyle: { color: theme.accent }, moveHandleStyle: { color: theme.accent, opacity: 1 } },
      textStyle: { color: theme.text2, fontSize: 12 },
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
        splitLine: { show: true, lineStyle: { color: theme.grid } },
        axisLabel: {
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
        min: b.hr[0],
        max: b.hr[1],
        name: l.yName,
        nameLocation: "middle",
        nameGap: 34,
        nameTextStyle: { color: theme.text2, fontSize: 13 },
        axisLine: { show: false },
        splitLine: { lineStyle: { color: theme.grid } },
        axisLabel: { color: theme.text2, fontSize: 13, showMinLabel: false, showMaxLabel: false, formatter: (v) => Math.round(v) },
      },
      dataZoom: [
        Object.assign({}, zoomStyle, l.xZoom, {
          id: "dzX",
          type: "slider",
          xAxisIndex: 0,
          start: state.xPct[0],
          end: state.xPct[1],
          minValueSpan: 7 * DAY,
          showDataShadow: false,
          labelFormatter: (v) => shortDate.format(v),
        }),
        Object.assign({}, zoomStyle, l.yZoom, {
          id: "dzY",
          type: "slider",
          yAxisIndex: 0,
          orient: "vertical",
          start: state.yPct[0],
          end: state.yPct[1],
          minValueSpan: 2,
          showDataShadow: false,
          labelFormatter: (v) => Math.round(v),
        }),
      ],
      visualMap: {
        type: "continuous",
        show: false,
        seriesIndex: 0,
        dimension: 1,
        min: b.hr[0],
        max: b.hr[1],
        inRange: { color: theme.ramp },
      },
      tooltip: {
        trigger: "item",
        confine: true,
        backgroundColor: theme.surface2,
        borderColor: theme.border,
        textStyle: { color: theme.text, fontSize: 14 },
        formatter: tooltip,
      },
      series: [
        {
          type: "scatter",
          data: [],
          symbolSize,
          itemStyle: { opacity: 0.9, borderColor: theme.surface, borderWidth: 1 },
          emphasis: { scale: 1.35, itemStyle: { borderColor: theme.text, borderWidth: 2 } },
        },
      ],
    };
  }

  // Slider drags carry the new window in the event; only fall back to the (cloning) getOption.
  function onDataZoom(params) {
    let known = true;
    for (const item of params.batch || [params]) {
      if (item.start == null || item.end == null) known = false;
      else if (item.dataZoomId === "dzX") state.xPct = [item.start, item.end];
      else if (item.dataZoomId === "dzY") state.yPct = [item.start, item.end];
      else known = false;
    }
    if (!known) readWindows();
    scheduleRender();
  }

  function readWindows() {
    const zooms = chart.getOption().dataZoom || [];
    for (const dz of zooms) {
      if (dz.id === "dzX") state.xPct = [dz.start, dz.end];
      if (dz.id === "dzY") state.yPct = [dz.start, dz.end];
    }
  }

  function render() {
    state.frame = 0;
    const [t0, t1] = windowValues(state.xPct, state.bounds.t);
    const [h0, h1] = windowValues(state.yPct, state.bounds.hr);
    const visible = RunCluster.filterWindow(state.runs, t0, t1, h0, h1);

    const maxGroup = Math.max(1, Math.min(MAX_GROUP, visible.length));
    el.group.max = String(maxGroup);
    if (state.group > maxGroup) state.group = maxGroup;
    el.group.value = String(state.group);
    el.groupValue.textContent = String(state.group);
    el.group.setAttribute("aria-valuetext", state.group === 1 ? "1 Lauf je Punkt" : `${state.group} Läufe je Punkt`);

    state.clusters = RunCluster.clusterByHr(visible, state.group);
    chart.setOption(
      {
        visualMap: { min: h0, max: h1 },
        series: [{ data: state.clusters.map((c, i) => [c.t, c.hr, c.n, i]) }],
      },
      { silent: true },
    );

    el.keyMin.textContent = Math.round(h0);
    el.keyMax.textContent = Math.round(h1);
    const points = state.clusters.length;
    el.stats.textContent = `${visible.length} von ${state.runs.length} Läufen · ${shortDate.format(t0)} – ${shortDate.format(t1)}`
      + (state.group > 1 ? ` · ${points} Cluster` : "");
  }

  function scheduleRender() {
    if (!state.frame) state.frame = requestAnimationFrame(render);
  }

  function resetView() {
    state.xPct = [0, 100];
    state.yPct = [0, 100];
    state.group = 1;
    chart.dispatchAction({ type: "dataZoom", dataZoomId: "dzX", start: 0, end: 100 });
    chart.dispatchAction({ type: "dataZoom", dataZoomId: "dzY", start: 0, end: 100 });
    scheduleRender();
  }

  const timeFormat = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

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
      .map((r) => ({
        id: r.id,
        t: Date.parse(r.start),
        hr: Number(r.avg_hr),
        name: r.name || "Lauf",
        distance: Number(r.distance_km) || 0,
        duration: Number(r.duration_min) || 0,
      }))
      .filter((r) => Number.isFinite(r.t) && Number.isFinite(r.hr));
  }

  function computeBounds(runs) {
    let tMin = Infinity, tMax = -Infinity, hMin = Infinity, hMax = -Infinity;
    for (const r of runs) {
      if (r.t < tMin) tMin = r.t;
      if (r.t > tMax) tMax = r.t;
      if (r.hr < hMin) hMin = r.hr;
      if (r.hr > hMax) hMax = r.hr;
    }
    return { t: [tMin - 7 * DAY, tMax + 7 * DAY], hr: [Math.floor(hMin) - 2, Math.ceil(hMax) + 2] };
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

    let narrow = isNarrow();
    new ResizeObserver(() => {
      chart.resize();
      if (isNarrow() !== narrow) {
        narrow = !narrow;
        const l = layout();
        chart.setOption({ grid: l.grid, yAxis: { name: l.yName }, dataZoom: [Object.assign({ id: "dzX" }, l.xZoom), Object.assign({ id: "dzY" }, l.yZoom)] });
      }
    }).observe(el.chart);

    el.group.addEventListener("input", () => {
      state.group = Number(el.group.value) || 1;
      scheduleRender();
    });
    el.reset.addEventListener("click", resetView);
  }

  function applyData(payload) {
    showStatus(payload);
    state.version = payload.version;
    const runs = parseRuns(payload);
    if (!runs.length) {
      el.stats.textContent = payload.source === "garmin" ? "Noch keine Läufe synchronisiert." : "Noch keine Läufe vorhanden.";
      return;
    }
    const bounds = computeBounds(runs);
    if (chart && state.bounds) {
      state.xPct = rebaseWindow(state.xPct, state.bounds.t, bounds.t);
      state.yPct = rebaseWindow(state.yPct, state.bounds.hr, bounds.hr);
    }
    state.runs = runs;
    state.bounds = bounds;
    if (!chart) {
      createChart();
    } else {
      chart.setOption({
        xAxis: { min: bounds.t[0], max: bounds.t[1] },
        yAxis: { min: bounds.hr[0], max: bounds.hr[1] },
        dataZoom: [
          { id: "dzX", start: state.xPct[0], end: state.xPct[1] },
          { id: "dzY", start: state.yPct[0], end: state.yPct[1] },
        ],
      });
    }
    render();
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
