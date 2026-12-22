// "Prognose" in Entwicklung: predicted race times over time for the current sport's events
// (model in prognose.js). The chart shows the time window; the value is the one at its end,
// compared with the end of the comparison (or the window's start without one).
(function () {
  "use strict";

  const app = window.LaufApp;
  if (!app || !window.Prognose || !window.echarts) return;
  const P = window.Prognose;
  const $ = (id) => document.getElementById(id);
  const root = $("insights-prognose");
  const DEFAULT = { run: "10k", bike: "b100", swim: "s2000", tri: "t703" };
  const SRC_TEXT = { garmin: "Garmin", "garmin-ftp": "Eigenes Modell · FTP von Garmin", "garmin-run": "Eigenes Modell · Laufteil von Garmin", own: "Eigenes Modell" };
  let picked = {};
  try { picked = JSON.parse(localStorage.getItem("laufanalyse.prognoseEvent") || "{}") || {}; } catch (e) { picked = {}; }
  let result = null;
  let resultKey = "";
  let chart = null;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  // Skeleton once: title, chips, value row, chart, hint.
  const ui = {};
  function build() {
    root.className = "dialog__section prognose";
    const head = el("div", "prognose__head");
    head.append(el("h3", null, "Prognose"), ui.src = el("span", "prognose__src"));
    ui.chips = el("div", "prognose__chips");
    ui.chips.setAttribute("role", "group");
    ui.chips.setAttribute("aria-label", "Wettkampf");
    const row = el("div", "prognose__row");
    ui.value = el("span", "prognose__value");
    ui.delta = el("span", "tile__delta prognose__delta");
    ui.range = el("span", "prognose__range");
    row.append(ui.value, ui.delta, ui.range);
    ui.parts = el("p", "prognose__parts");
    ui.chart = el("div", "prognose__chart");
    ui.hint = el("p", "setting__hint prognose__hint");
    root.append(head, ui.chips, row, ui.parts, ui.chart, ui.hint);
  }

  function token(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function eventKey(sport) {
    const list = P.eventsFor(sport);
    const k = picked[sport];
    return list.some((e) => e.key === k) ? k : DEFAULT[sport];
  }

  function renderChips(sport) {
    const key = eventKey(sport);
    const list = P.eventsFor(sport);
    if (ui.chips.dataset.sport !== sport) {
      ui.chips.dataset.sport = sport;
      ui.chips.replaceChildren(...list.map((e) => {
        const b = el("button", "chip", e.label);
        b.type = "button";
        b.dataset.event = e.key;
        if (e.long) b.title = e.long;
        return b;
      }));
    }
    for (const b of ui.chips.children) b.setAttribute("aria-pressed", String(b.dataset.event === key));
  }

  ui.onChip = (e) => {
    const b = e.target.closest("[data-event]");
    if (!b) return;
    picked[app.sport === "tri" ? "tri" : app.sport] = b.dataset.event;
    try { localStorage.setItem("laufanalyse.prognoseEvent", JSON.stringify(picked)); } catch (err) { /* private mode */ }
    if (window.Account) Account.changed("prognoseEvent");
    render();
  };

  function basisText(ev, last, input, info) {
    if (!last) return "";
    const out = [];
    if (last.src === "garmin") {
      out.push("Garmins Prognose (aus VO2max und Trainingsverlauf).");
    } else {
      const b = last.basis || {};
      if (ev.sport === "run" && b.vdot) out.push(`VDOT ${b.vdot.toFixed(1)} aus ${b.runs} Läufen der letzten 6 Wochen${ev.km > 25 ? `, ${Math.round(b.kmWeek)} km/Woche` : ""}.`);
      if (ev.sport === "bike") {
        out.push(b.kind === "power"
          ? `FTP ${Math.round(b.ftp)} W${b.garmin ? " (Garmin)" : " (aus Leistungsdaten)"}, ${b.weight ? `${b.weight.toFixed(1)} kg` : "75 kg (kein Gewicht)"} + 9 kg Rad, flache Strecke.`
          : `Tempo aus HF und Geschwindigkeit von ${b.rides} flachen Outdoor-Fahrten (kein Leistungsmesser).`);
      }
      if (ev.sport === "swim" && b.swims) out.push(`Aus ${b.swims} Schwimmeinheiten, schnellstes Viertel.`);
      if (ev.sport === "tri") out.push("Teilzeiten aus den Modellen je Sportart mit Ermüdungsfaktoren und Wechselzeiten.");
      out.push(last.n ? `Kalibriert mit ${last.n} eigenen ${last.n === 1 ? "Wettkampf" : "Wettkämpfen"}${last.factor && Math.abs(last.factor - 1) > 0.005 ? ` (Faktor ${last.factor.toFixed(2).replace(".", ",")})` : ""}.` : "Noch keine eigenen Wettkämpfe: Literaturwerte, breiteres Band.");
    }
    if (input.source === "garmin" && ev.sport === "run" && !input.garminAvailable) {
      out.unshift(input.demo ? "" : input.garminChecked ? "Garmin liefert für diesen Schlüssel keine Prognose – eigenes Modell." : "Garmin-Prognose wird geladen …");
    }
    if (info.own) out.push("Gestrichelt: eigenes Modell zum Vergleich.");
    if (info.races) out.push(`Punkte: ${info.races === 1 ? "1 eigener Wettkampf" : `${info.races} eigene Wettkämpfe`} über diese Distanz.`);
    return out.filter(Boolean).join(" ");
  }

  function render() {
    if (!Panel.isOpen("insights")) return;
    const sport = app.sport;
    const input = app.prognoseInput();
    const trend = app.trendInput();
    if (!input || !trend || !P.eventsFor(sport).length) { root.hidden = true; return; }
    root.hidden = false;
    if (!ui.chips) { build(); ui.chips.addEventListener("click", ui.onChip); }
    if (input.key !== resultKey) {
      resultKey = input.key;
      result = P.compute(input);
    }
    renderChips(sport);
    const ev = P.EVENTS.find((e) => e.key === eventKey(sport));
    const data = result.events[ev.key];
    const [a, b] = trend.window;
    const end = Math.min(b, Date.now());
    const now = P.valueAt(data.points, end);
    const cmp = app.compareOn ? app.cmpRange : null;
    const ref = cmp ? P.valueAt(data.points, cmp[1])
      : P.valueAt(data.points, a) || data.points.find((p) => p.t >= a && p.t <= end) || null;
    ui.value.textContent = now ? P.timeText(now.real) : "–";
    ui.src.textContent = now ? SRC_TEXT[now.src] || "" : "";
    if (now && ref && ref !== now) {
      const d = now.real - ref.real;
      const neutral = Math.abs(d) / ref.real < 0.005;
      ui.delta.className = `tile__delta prognose__delta ${neutral ? "is-neutral" : d < 0 ? "is-good" : "is-bad"}`;
      ui.delta.replaceChildren(el("b", null, neutral ? "≈" : P.deltaText(d)), document.createTextNode(cmp ? " ggü. Vergleich" : " ggü. Fensteranfang"));
    } else {
      ui.delta.replaceChildren();
    }
    ui.range.textContent = now && now.opt ? `${P.timeText(now.opt)} – ${P.timeText(now.pess)}` : "";
    ui.range.title = "Spanne optimistisch – pessimistisch";
    ui.parts.hidden = !(now && now.parts);
    if (now && now.parts) {
      const p = now.parts;
      ui.parts.textContent = `Schwimmen ${P.timeText(p.swim)} · Rad ${P.timeText(p.bike)} · Laufen ${P.timeText(p.run)} · Wechsel ${P.timeText(now.transitions)}`;
    }
    const inWin = data.races.filter((r) => r.t >= a && r.t <= b);
    ui.hint.textContent = now ? basisText(ev, now, input, { races: inWin.length, own: Boolean(data.own && data.own.length) })
      : "Zu wenig Daten im Zeitraum für eine Prognose (Laufen: 3 geeignete Läufe in 6 Wochen; Rad, Schwimmen: einige Einheiten in 8–16 Wochen).";
    drawChart(data, [a, b], cmp, ev);
  }

  // German dates on the time axis: the year at its start, months, days in short windows.
  function axisDate(t) {
    const d = new Date(t);
    if (d.getDate() !== 1) return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
    return d.getMonth() ? d.toLocaleDateString("de-DE", { month: "short" }) : String(d.getFullYear());
  }

  function drawChart(data, win, cmp, ev) {
    if (!chart) {
      chart = echarts.init(ui.chart, null, { renderer: "canvas" });
      new ResizeObserver(() => chart && chart.resize()).observe(ui.chart);
    }
    const pad = 3 * 864e5;
    const pts = data.points.filter((p) => p.t >= win[0] - 7 * 864e5 && p.t <= win[1] + 7 * 864e5);
    const races = data.races.filter((r) => r.t >= win[0] && r.t <= win[1]);
    const own = (data.own || []).filter((p) => p.t >= win[0] - 7 * 864e5 && p.t <= win[1] + 7 * 864e5);
    const accent = token("--accent");
    const muted = token("--text-muted");
    const text2 = token("--text-secondary");
    const grid = token("--grid") || token("--border");
    const sportColor = token(`--sport-${ev.sport === "tri" ? "run" : ev.sport}`) || accent;
    const vals = pts.flatMap((p) => [p.real, p.opt, p.pess]).concat(races.map((r) => r.time), own.map((p) => p.real)).filter((v) => Number.isFinite(v));
    const lo = vals.length ? Math.min(...vals) : 0;
    const hi = vals.length ? Math.max(...vals) : 1;
    const span = Math.max(hi - lo, hi * 0.02);
    const fmtAxis = (v) => { const s = P.timeText(v); return v >= 60 ? s.replace(/:\d\d$/, "") : s; };
    const series = [
      // Band: invisible base (optimistic) plus the stacked difference up to the pessimistic time.
      { type: "line", data: pts.filter((p) => p.opt).map((p) => [p.t, p.opt]), stack: "band", symbol: "none", lineStyle: { opacity: 0 }, silent: true, z: 1 },
      { type: "line", data: pts.filter((p) => p.opt).map((p) => [p.t, p.pess - p.opt]), stack: "band", symbol: "none", lineStyle: { opacity: 0 }, areaStyle: { color: sportColor, opacity: 0.16 }, silent: true, z: 1 },
      { name: "Prognose", type: "line", data: pts.map((p) => [p.t, p.real]), symbol: "none", lineStyle: { color: sportColor, width: 2 }, z: 3 },
    ];
    if (own.length) series.push({ name: "Eigenes Modell", type: "line", data: own.map((p) => [p.t, p.real]), symbol: "none", lineStyle: { color: muted, width: 1.2, type: "dashed" }, z: 2 });
    series.push({ name: "Wettkampf", type: "scatter", data: races.map((r) => ({ value: [r.t, r.time], name: r.name })), symbolSize: 9, itemStyle: { color: token("--accent-2") || accent, borderColor: token("--surface-2"), borderWidth: 1.5 }, z: 4 });
    if (cmp) series[2].markArea = { silent: true, itemStyle: { color: muted, opacity: 0.12 }, data: [[{ xAxis: cmp[0] }, { xAxis: cmp[1] }]] };
    chart.setOption({
      animation: false,
      grid: { left: 52, right: 10, top: 8, bottom: 24 },
      xAxis: { type: "time", min: win[0] - pad, max: win[1] + pad, axisLine: { lineStyle: { color: grid } }, axisLabel: { color: muted, fontSize: 10, hideOverlap: true, formatter: axisDate }, splitLine: { show: false } },
      yAxis: { type: "value", inverse: true, min: lo - span * 0.12, max: hi + span * 0.12, splitNumber: 3, axisLabel: { color: muted, fontSize: 10, formatter: fmtAxis, showMinLabel: false, showMaxLabel: false }, splitLine: { lineStyle: { color: grid, opacity: 0.6 } } },
      tooltip: {
        trigger: "axis", backgroundColor: token("--surface-2"), borderColor: token("--border"), textStyle: { color: token("--text-primary"), fontSize: 12 },
        formatter: (items) => {
          const t = items[0] && items[0].value[0];
          const date = new Date(t).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
          const p = P.valueAt(pts, t);
          const rows = [`<b>${date}</b>`];
          if (p) rows.push(`Prognose ${P.timeText(p.real)}${p.opt ? ` <span style="color:${text2}">(${P.timeText(p.opt)} – ${P.timeText(p.pess)})</span>` : ""}`);
          for (const it of items) {
            if (it.seriesName === "Eigenes Modell") rows.push(`Eigenes Modell ${P.timeText(it.value[1])}`);
            if (it.seriesName === "Wettkampf") rows.push(`${it.name || "Wettkampf"}: ${P.timeText(it.value[1])}`);
          }
          return rows.join("<br>");
        },
      },
      series,
    }, true);
  }

  let frame = 0;
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); };
  Panel.onOpen("insights", schedule);
  app.onView(schedule);
  app.onChange(schedule);
  if (window.Theme && Theme.onChange) Theme.onChange(schedule);
})();
