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
  const ui = {
    period: $("insights-period"),
    compare: $("insights-compare"),
    groups: $("insights-groups"),
    chips: $("cmp-chips"),
    line: $("cmp-line"),
    ticks: $("cmp-ticks"),
    win: $("cmp-win"),
    band: $("cmp-band"),
    years: $("cmp-years"),
  };
  const DAY = 864e5;
  const WEEK = 7 * DAY;
  const MIN_LEN = WEEK;
  const MODES = ["auto", "base", "prev", "yoy", "custom"];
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
    if (f.approx) tip.push("≈ ungefähr: Der Vergleich ist anders lang als das Fenster, dieser Wert hängt von der Länge ab.");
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
      delta.append(el("b", null, `${arrow} ${text}`), ` · ${short} ${f.approx ? "≈" : ""}${show(f, f.prev, info)[0]}`);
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
    const res = Trends.compute({ runs: input.runs, window: input.window, zones: input.zones, sport: input.sport, inverse: info.inverse, compare: choiceFor(input.sport) });
    const cmp = res.comparison;
    renderTimeline(input, res);
    const weeks = Math.round(res.weeks);
    const d = app.formatDate;
    ui.period.textContent = `${info.label} · ${d(res.current[0])} – ${d(res.current[1])} · ${weeks} ${weeks === 1 ? "Woche" : "Wochen"} · ${res.count} ${res.count === 1 ? info.one : info.many}`;
    ui.compare.textContent = compareText(res, info);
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

  // ---------------- comparison: choice per sport, chips and timeline ----------------

  // {run: {mode, range?}, ...}; stored under its own key, never touching key or settings.
  const choices = (() => {
    const raw = Local.load("compare");
    const out = {};
    if (raw && typeof raw === "object") {
      for (const [sport, c] of Object.entries(raw)) {
        if (!c || !MODES.includes(c.mode)) continue;
        if (c.mode === "custom") {
          if (Array.isArray(c.range) && c.range.length === 2 && c.range.every(Number.isFinite) && c.range[1] - c.range[0] >= MIN_LEN) out[sport] = { mode: "custom", range: c.range.slice() };
        } else {
          out[sport] = { mode: c.mode };
        }
      }
    }
    return out;
  })();

  function choiceFor(sport) {
    return choices[sport] || { mode: "auto" };
  }

  function setChoice(sport, choice, save) {
    if (choice.mode === "auto") delete choices[sport];
    else choices[sport] = choice;
    if (save) Local.save("compare", choices);
    scheduleRender();
  }

  function compareText(res, info) {
    const cmp = res.comparison;
    const d = app.formatDate;
    if (!cmp) {
      return res.weeks > 52
        ? "Kein Vergleich: Das Zeitfenster ist länger als ein Jahr, und davor gibt es nicht genug Daten. Fenster verkleinern oder oben einen Vergleich wählen."
        : `Kein Vergleich: weder davor noch im Vorjahr gibt es genug Daten (mind. 3 ${info.many}). Oben lässt sich trotzdem ein Zeitraum wählen.`;
    }
    const n = `${cmp.count} ${cmp.count === 1 ? info.one : info.many}`;
    let text = `Vergleich: ${d(cmp.range[0])} – ${d(cmp.range[1])} · ${n} · ${cmp.label}. `;
    if (cmp.mode === "auto") text += `Auto: ${cmp.reason}.`;
    else if (cmp.mode === "custom") text += "Selbst gesetzt, bleibt beim Verschieben des Fensters fest. „Auto“ setzt zurück.";
    else text += "Selbst gewählt. „Auto“ setzt zurück.";
    if (cmp.clipped) text += " Gerechnet ab deiner ersten Aktivität.";
    if (cmp.count < 3) text += " Wenig Daten im Vergleich: Pfeile sind unsicher.";
    const [t0, t1] = res.current;
    if (cmp.range[0] < t1 && cmp.range[1] > t0) text += " Überschneidet sich mit dem Zeitfenster.";
    return text;
  }

  // Timeline extent; frozen while the comparison is dragged so the scale doesn't move under the pointer.
  let extent = null;
  let dragging = null;
  let ticksKey = "";
  let last = null; // {sport, window, range} of the last render, for dragging and keys

  function pct(t) {
    return ((t - extent[0]) / (extent[1] - extent[0])) * 100;
  }

  function place(node, a, b) {
    const l = Math.max(0, pct(a));
    const r = Math.min(100, pct(b));
    node.style.left = `${l}%`;
    node.style.width = `${Math.max(0.6, r - l)}%`;
  }

  function renderTimeline(input, res) {
    const cmp = res.comparison;
    const runs = input.runs;
    if (!dragging) {
      let lo = Math.min(res.current[0], ...(cmp ? [cmp.range[0]] : []));
      let hi = Math.max(res.current[1], ...(cmp ? [cmp.range[1]] : []));
      for (const r of runs) { if (r.t < lo) lo = r.t; if (r.t > hi) hi = r.t; }
      const pad = (hi - lo) * 0.02 || DAY;
      extent = [lo - pad, hi + pad];
    }
    // Activity ticks, rebuilt only when the data or the scale change.
    const key = `${input.sport}|${runs.length}|${extent[0]}|${extent[1]}`;
    if (key !== ticksKey) {
      ticksKey = key;
      const SVG = "http://www.w3.org/2000/svg";
      ui.ticks.replaceChildren(...runs.map((r) => {
        const x = (pct(r.t) * 10).toFixed(1);
        const l = document.createElementNS(SVG, "line");
        l.setAttribute("x1", x);
        l.setAttribute("x2", x);
        l.setAttribute("y1", "0");
        l.setAttribute("y2", "10");
        return l;
      }));
      const years = [];
      const first = new Date(extent[0]).getFullYear() + 1;
      const lastYear = new Date(extent[1]).getFullYear();
      for (let y = first; y <= lastYear; y++) {
        const t = new Date(y, 0, 1).getTime();
        const span = el("span", "cmp__year", String(y));
        span.style.left = `${pct(t)}%`;
        years.push(span);
      }
      ui.years.replaceChildren(...years);
    }
    place(ui.win, res.current[0], res.current[1]);
    ui.band.hidden = !cmp;
    if (cmp) {
      place(ui.band, cmp.range[0], cmp.range[1]);
      ui.band.classList.toggle("is-thin", Boolean(cmp.thin));
      ui.band.title = `Vergleich ${app.formatDate(cmp.range[0])} – ${app.formatDate(cmp.range[1])}: verschieben oder an den Kanten ziehen`;
    }
    const mode = choiceFor(input.sport).mode;
    for (const chip of ui.chips.querySelectorAll("[data-mode]")) {
      chip.setAttribute("aria-pressed", String(chip.dataset.mode === mode));
      chip.classList.toggle("is-auto", mode === "auto" && cmp != null && chip.dataset.mode === cmp.kind);
    }
    last = { sport: input.sport, window: res.current, range: cmp ? cmp.range.slice() : null };
  }

  ui.chips.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-mode]");
    if (!chip || !last) return;
    setChoice(last.sport, { mode: chip.dataset.mode }, true);
  });

  // Snap to whole days; keep at least a week.
  function custom(a, b) {
    const day = (t) => Math.round(t / DAY) * DAY;
    a = day(a);
    b = day(b);
    if (b - a < MIN_LEN) return null;
    return { mode: "custom", range: [a, b] };
  }

  ui.band.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !last || !last.range) return;
    e.preventDefault();
    ui.band.setPointerCapture(e.pointerId);
    ui.band.focus({ preventScroll: true });
    const edge = e.target.dataset && e.target.dataset.edge;
    const width = ui.line.getBoundingClientRect().width;
    const start = { x: e.clientX, range: last.range.slice(), sport: last.sport, perPx: (extent[1] - extent[0]) / width };
    dragging = edge || "move";
    ui.line.classList.add("is-dragging");
    const move = (ev) => {
      const dt = (ev.clientX - start.x) * start.perPx;
      let [a, b] = start.range;
      if (dragging === "a") a = Math.min(a + dt, b - MIN_LEN);
      else if (dragging === "b") b = Math.max(b + dt, a + MIN_LEN);
      else { a += dt; b += dt; }
      const c = custom(a, b);
      if (c) setChoice(start.sport, c, false);
    };
    const up = () => {
      ui.band.removeEventListener("pointermove", move);
      ui.band.removeEventListener("pointerup", up);
      ui.band.removeEventListener("pointercancel", up);
      dragging = null;
      ui.line.classList.remove("is-dragging");
      if (choices[start.sport]) Local.save("compare", choices);
      scheduleRender(); // re-fit the scale
    };
    ui.band.addEventListener("pointermove", move);
    ui.band.addEventListener("pointerup", up);
    ui.band.addEventListener("pointercancel", up);
  });

  // ←/→ move by a week; with Shift they change the length (the end) by a week.
  ui.band.addEventListener("keydown", (e) => {
    if (!last || !last.range || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const step = e.key === "ArrowLeft" ? -WEEK : WEEK;
    // The latest choice, not the last render: keys can come faster than frames.
    const cur = choices[last.sport];
    const [a, b] = cur && cur.mode === "custom" ? cur.range : last.range;
    const c = e.shiftKey ? custom(a, b + step) : custom(a + step, b + step);
    if (c) setChoice(last.sport, c, true);
  });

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
