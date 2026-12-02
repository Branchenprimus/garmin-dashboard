// "Entwicklung" panel: key figures of the time window vs. the period before, as tiles with a trend.
(function () {
  "use strict";

  const app = window.LaufApp;
  if (!app) return;
  const $ = (id) => document.getElementById(id);
  const SVG = "http://www.w3.org/2000/svg";
  const n0 = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });
  const n1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const n2 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const ui = { period: $("insights-period"), compare: $("insights-compare"), groups: $("insights-groups") };
  const UNITS = { load: "", elevation: "m" };

  function fmtPace(v) {
    let min = Math.floor(v);
    let sec = Math.round((v - min) * 60);
    if (sec === 60) { min += 1; sec = 0; }
    return `${min}:${String(sec).padStart(2, "0")}`;
  }

  // [value, unit] of a figure value.
  function show(f, v, info) {
    switch (f.format) {
      case "metric": return [info.fmt(v), info.unit];
      case "ef": return [n2.format(v), "m"];
      case "km": return [v >= 100 ? n0.format(v) : n1.format(v), "km"];
      case "hours": return [n1.format(v), "h"];
      case "pct": return [n0.format(v), "%"];
      case "weeks": return [n0.format(v), v === 1 ? "Woche" : "Wochen"];
      case "days": return [n0.format(v), v === 1 ? "Tag" : "Tage"];
      case "num1": return [n1.format(v), ""];
      case "num0": return [n0.format(v), ""];
      default: return [n0.format(v), UNITS[f.key] || ""];
    }
  }

  // Text of the change, e.g. "+6,2 %", "0:08 schneller", "+5 Pkt.".
  function changeText(f, c, info) {
    if (c.level || show(f, Math.abs(c.diff), info)[0].replace(/[^1-9]/g, "") === "") return "unverändert";
    const sign = c.diff > 0 ? "+" : "−";
    const abs = Math.abs(c.diff);
    if (f.delta === "pct" && c.rel != null) return `${sign}${n1.format(Math.abs(c.rel) * 100)} %`;
    switch (f.format) {
      case "metric": {
        const faster = info.inverse ? c.diff < 0 : c.diff > 0;
        const amount = info.inverse ? fmtPace(abs) : `${n1.format(abs)} km/h`;
        return `${amount} ${faster ? "schneller" : "langsamer"}`;
      }
      case "pct": return `${sign}${n0.format(abs)} Pkt.`;
      case "num1": return `${sign}${n1.format(abs)}`;
      default: {
        const [v, unit] = show(f, abs, info);
        return `${sign}${v}${unit ? ` ${unit}` : ""}`;
      }
    }
  }

  // Sparkline: higher always means better (pace-like figures are flipped). Weeks without a value
  // (no activity in that HR band, no VO2max) are bridged; sums are 0 there, not missing.
  function sparkline(values, flip) {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 100 28");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("class", "tile__spark");
    svg.setAttribute("aria-hidden", "true");
    const nums = values.filter((v) => v != null);
    let lo = Math.min(...nums);
    let hi = Math.max(...nums);
    if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
    const x = (i) => (values.length === 1 ? 50 : (i / (values.length - 1)) * 100);
    const y = (v) => {
      const f = (v - lo) / (hi - lo);
      return 25 - (flip ? 1 - f : f) * 22;
    };
    let seg = [];
    const flush = () => {
      if (seg.length > 1) {
        const line = document.createElementNS(SVG, "polyline");
        line.setAttribute("points", seg.join(" "));
        svg.append(line);
      } else if (seg.length === 1) {
        const [cx, cy] = seg[0].split(",");
        const dot = document.createElementNS(SVG, "circle");
        dot.setAttribute("cx", cx);
        dot.setAttribute("cy", cy);
        dot.setAttribute("r", "1.2");
        svg.append(dot);
      }
      seg = [];
    };
    values.forEach((v, i) => {
      if (v != null) seg.push(`${x(i).toFixed(2)},${y(v).toFixed(2)}`);
    });
    flush();
    return svg;
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function tile(f, info, cmp) {
    const t = el("div", "tile");
    const label = f.format === "metric" ? `${info.metric} ${f.label}` : f.label;
    t.append(el("div", "tile__label", label));
    const short = cmp ? cmp.short : "davor";
    const tip = [];
    if (f.hint) tip.push(f.hint);
    if (cmp) {
      const [a, b] = cmp.range;
      tip.push(`Vergleich: ${app.formatDate(a)} – ${app.formatDate(b)} (${cmp.label}, ${cmp.count} ${cmp.count === 1 ? info.one : info.many})`);
      tip.push("Ein Pfeil erscheint nur, wenn die Änderung größer ist als die übliche Schwankung.");
    }
    if (tip.length) t.title = tip.join("\n");
    const value = el("div", "tile__value");
    if (f.value != null) {
      const [v, unit] = show(f, f.value, info);
      value.append(v);
      if (unit) value.append(" ", el("span", "tile__unit", unit));
    } else {
      value.append(el("span", "tile__none", "keine Daten"));
    }
    t.append(value);
    const c = Trends.change(f);
    const delta = el("div", "tile__delta");
    if (c) {
      const text = changeText(f, c, info);
      // Pace: the arrow points up when faster, like the chart (faster on top).
      const up = f.format === "metric" && info.inverse ? c.diff < 0 : c.diff > 0;
      const arrow = text === "unverändert" ? "＝" : up ? "▲" : "▼";
      if (text === "unverändert") c.good = null;
      delta.classList.add(c.good === true ? "is-good" : c.good === false ? "is-bad" : "is-neutral");
      delta.append(el("b", null, `${arrow} ${text}`), ` · ${short} ${show(f, f.prev, info)[0]}`);
    } else if (f.prev != null) {
      const [pv, pu] = show(f, f.prev, info);
      delta.append(`${short} ${pv}${pu ? ` ${pu}` : ""}`);
      delta.classList.add("is-neutral");
    } else {
      delta.append("kein Vergleich");
      delta.classList.add("is-neutral");
    }
    t.append(delta);
    if (f.spark) t.append(sparkline(f.spark, f.better === "down"));
    return t;
  }

  function render() {
    renderTimer = 0;
    if (!Panel.isOpen("insights")) return;
    const input = app.trendInput();
    if (!input) {
      ui.period.textContent = "Noch keine Daten.";
      ui.compare.textContent = "";
      ui.groups.replaceChildren();
      return;
    }
    const { info } = input;
    const res = Trends.compute({ runs: input.runs, window: input.window, zones: input.zones, sport: input.sport, inverse: info.inverse });
    const cmp = res.comparison;
    const weeks = Math.round(res.weeks);
    const d = app.formatDate;
    ui.period.textContent = `${info.label} · ${d(res.current[0])} – ${d(res.current[1])} · ${weeks} ${weeks === 1 ? "Woche" : "Wochen"} · ${res.count} ${res.count === 1 ? info.one : info.many}`;
    ui.compare.textContent = cmp
      ? `Verglichen mit ${cmp.label}: ${d(cmp.range[0])} – ${d(cmp.range[1])} (${cmp.count} ${cmp.count === 1 ? info.one : info.many}). Gewählt, weil: ${cmp.reason}. Pfeile nur bei Änderungen über der üblichen Schwankung.`
      : res.weeks > 52
        ? `Kein Vergleich: Das Zeitfenster ist länger als ein Jahr, und davor gibt es nicht genug Daten. Fenster verkleinern, um zu vergleichen.`
        : `Kein Vergleich: weder davor noch im Vorjahr gibt es genug Daten (mind. 3 ${info.many}).`;
    ui.groups.replaceChildren(...res.groups.map((g) => {
      const sec = el("section", "dialog__section");
      sec.append(el("h3", null, g.title));
      const tiles = el("div", "tiles");
      tiles.append(...g.figures.map((f) => tile(f, info, cmp)));
      sec.append(tiles);
      if (g.key === "garmin") {
        sec.append(el("p", "setting__hint", "Werte aus Garmin Connect, soweit Uhr und Aktivität sie liefern. VO2max: letzter Wert im Zeitraum."));
      }
      return sec;
    }));
  }

  // Live: at most once per frame, so the tiles follow the time window while it is dragged.
  let renderTimer = 0;
  function scheduleRender() {
    if (!Panel.isOpen("insights") || renderTimer) return;
    renderTimer = requestAnimationFrame(render);
  }

  Panel.onOpen("insights", render);
  app.onView(scheduleRender);
  app.onChange(scheduleRender); // new data after a sync, other zones
  $("open-insights").addEventListener("click", () => Panel.toggle("insights"));
})();
