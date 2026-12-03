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

  // Text of the change, e.g. "+6,2 %", "0:08 schneller", "+1,3 km/h", "+5 Pkt.".
  function changeText(f, c, info) {
    if (c.level || show(f, Math.abs(c.diff), info)[0].replace(/[^1-9]/g, "") === "") return "unverändert";
    const sign = c.diff > 0 ? "+" : "−";
    const abs = Math.abs(c.diff);
    if (f.delta === "pct" && c.rel != null) return `${sign}${n1.format(Math.abs(c.rel) * 100)} %`;
    switch (f.format) {
      case "metric": {
        // Pace: "0:08 schneller" (a minus would read wrong, less is faster). Speed: the sign is clear.
        if (!info.inverse) return `${sign}${n1.format(abs)} km/h`;
        return `${fmtPace(abs)} ${c.diff < 0 ? "schneller" : "langsamer"}`;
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

  // ---------------- favourites: a heart on each tile, favourites on top ----------------

  // Figure keys in the order they were marked; one list for all sports (a figure a sport doesn't
  // have is skipped there). Own storage key, never touching key or settings.
  let favorites = (() => {
    const raw = Local.load("favorites");
    return Array.isArray(raw) ? raw.filter((k) => typeof k === "string").slice(0, 50) : [];
  })();

  function toggleFavorite(key) {
    favorites = favorites.includes(key) ? favorites.filter((k) => k !== key) : favorites.concat(key);
    Local.save("favorites", favorites);
    layoutKey = ""; // regroup
    scheduleRender();
  }

  const HEART = "M12 20.3 4.9 13.4a4.6 4.6 0 0 1 6.5-6.6l.6.6.6-.6a4.6 4.6 0 0 1 6.5 6.6z";

  // ---------------- tiles: built once per figure, then only updated (renders run per frame) ----------------

  const tiles = new Map(); // figure key -> {root, label, heart, value, delta, spark, sparkSig}

  function tileFor(key) {
    let t = tiles.get(key);
    if (t) return t;
    const root = el("div", "tile");
    const head = el("div", "tile__head");
    const label = el("div", "tile__label");
    const heart = el("button", "tile__fav");
    heart.type = "button";
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", HEART);
    svg.append(path);
    heart.append(svg);
    heart.addEventListener("click", () => toggleFavorite(key));
    head.append(label, heart);
    const value = el("div", "tile__value");
    const delta = el("div", "tile__delta");
    root.append(head, value, delta);
    t = { root, label, heart, value, delta, spark: null, sparkSig: "" };
    tiles.set(key, t);
    return t;
  }

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  // A box of fixed single lines (spans, built once); the full text goes to the tooltip.
  function setLines(node, lines) {
    while (node.children.length < lines.length) node.append(el("span", "line"));
    lines.forEach((text, i) => setText(node.children[i], text));
    const title = lines.join("\n");
    if (node.title !== title) node.title = title;
  }

  function updateTile(f, info, cmp) {
    const t = tileFor(f.key);
    const label = f.format === "metric" ? `${info.metric} ${f.label}` : f.label;
    setText(t.label, label);
    if (t.label.title !== label) t.label.title = label;
    const fav = favorites.includes(f.key);
    t.heart.setAttribute("aria-pressed", String(fav));
    t.heart.setAttribute("aria-label", fav ? `${label} aus den Favoriten entfernen` : `${label} zu den Favoriten`);
    t.heart.title = fav ? "Aus den Favoriten entfernen" : "Zu den Favoriten (oben anzeigen)";
    const short = cmp ? cmp.short : "davor";
    const tip = [];
    if (f.hint) tip.push(f.hint);
    if (cmp) {
      const [a, b] = cmp.range;
      tip.push(`Vergleich: ${app.formatDate(a)} – ${app.formatDate(b)} (${cmp.label}, ${cmp.count} ${cmp.count === 1 ? info.one : info.many})`);
      tip.push("Ein Pfeil erscheint nur, wenn die Änderung größer ist als die übliche Schwankung.");
    }
    if (f.approx) tip.push("≈ ungefähr: Der Vergleich ist anders lang als das Fenster, dieser Wert hängt von der Länge ab.");
    const title = tip.join("\n");
    if (t.root.title !== title) t.root.title = title;

    if (f.value != null) {
      const [v, unit] = show(f, f.value, info);
      const sig = `${v}|${unit}`;
      if (t.value.dataset.sig !== sig) {
        t.value.dataset.sig = sig;
        t.value.replaceChildren(v, ...(unit ? [" ", el("span", "tile__unit", unit)] : []));
      }
    } else if (t.value.dataset.sig !== "none") {
      t.value.dataset.sig = "none";
      t.value.replaceChildren(el("span", "tile__none", "keine Daten"));
    }

    const c = Trends.change(f);
    // Two fixed lines: the change (or why there is none), then the comparison value.
    let cls = "is-neutral";
    let strong = "";
    let rest = "";
    if (c) {
      const text = changeText(f, c, info);
      // Pace: the arrow points up when faster, like the chart (faster on top).
      const up = f.format === "metric" && info.inverse ? c.diff < 0 : c.diff > 0;
      const arrow = text === "unverändert" ? "=" : up ? "▲" : "▼";
      if (text !== "unverändert") cls = c.good === true ? "is-good" : c.good === false ? "is-bad" : "is-neutral";
      strong = `${arrow} ${text}`;
    }
    if (f.prev != null) {
      const [pv, pu] = show(f, f.prev, info);
      rest = `${short} ${f.approx ? "≈" : ""}${pv}`; // unit: at the value above
      t.delta.dataset.unit = pu || "";
    }
    const first = strong || (f.prev == null ? "kein Vergleich" : f.value == null ? "nichts im Fenster" : "–");
    const dsig = `${cls}|${first}|${rest}`;
    if (t.delta.dataset.sig !== dsig) {
      t.delta.dataset.sig = dsig;
      t.delta.className = `tile__delta ${cls}`;
      const a = el(strong ? "b" : "span", "line", first);
      const b = el("span", "line", rest || "\u00a0");
      t.delta.replaceChildren(a, b);
      t.delta.title = rest ? `${first} · ${rest}${t.delta.dataset.unit ? ` ${t.delta.dataset.unit}` : ""}` : first;
    }

    const ssig = f.spark ? f.spark.map((v) => (v == null ? "-" : v.toFixed(3))).join(",") : "";
    if (ssig !== t.sparkSig) {
      t.sparkSig = ssig;
      const next = f.spark ? sparkline(f.spark, f.better === "down") : null;
      if (t.spark && next) t.spark.replaceWith(next);
      else if (t.spark) t.spark.remove();
      else if (next) t.root.append(next);
      t.spark = next;
    }
    return t.root;
  }

  // Sections (favourites first, figures moved there, not shown twice); rebuilt only when
  // the set of sections or figures changes, otherwise the tiles update in place.
  let layoutKey = "";

  function sections(groups) {
    const all = new Map(groups.flatMap((g) => g.figures.map((f) => [f.key, f])));
    const favs = favorites.map((k) => all.get(k)).filter(Boolean);
    const out = favs.length ? [{ key: "favorites", title: "Favoriten", figures: favs }] : [];
    for (const g of groups) {
      const figures = g.figures.filter((f) => !favorites.includes(f.key));
      if (figures.length) out.push({ key: g.key, title: g.title, figures });
    }
    return out;
  }

  function renderGroups(groups, info, cmp) {
    const secs = sections(groups);
    const key = secs.map((g) => `${g.key}:${g.figures.map((f) => f.key).join(",")}`).join("|");
    if (key !== layoutKey) {
      layoutKey = key;
      ui.groups.replaceChildren(...secs.map((g) => {
        const sec = el("section", `dialog__section${g.key === "favorites" ? " tiles-favorites" : ""}`);
        sec.append(el("h3", null, g.title));
        const box = el("div", "tiles");
        box.append(...g.figures.map((f) => tileFor(f.key).root));
        sec.append(box);
        if (g.key === "garmin") {
          sec.append(el("p", "setting__hint", "Werte aus Garmin Connect, soweit Uhr und Aktivität sie liefern. VO2max: letzter Wert im Zeitraum."));
        }
        return sec;
      }));
    }
    for (const g of secs) for (const f of g.figures) updateTile(f, info, cmp);
  }

  function render() {
    renderTimer = 0;
    if (!Panel.isOpen("insights")) return;
    const input = app.trendInput();
    if (!input) {
      setLines(ui.period, ["Noch keine Daten.", ""]);
      setLines(ui.compare, ["", "", ""]);
      ui.groups.replaceChildren();
      layoutKey = "";
      return;
    }
    const { info } = input;
    const res = Trends.compute({ runs: input.runs, window: input.window, zones: input.zones, sport: input.sport, inverse: info.inverse, compare: choiceFor(input.sport) });
    const cmp = res.comparison;
    renderTimeline(input, res);
    const weeks = Math.round(res.weeks);
    const d = app.formatDate;
    setLines(ui.period, [
      `${info.label} · ${d(res.current[0])} – ${d(res.current[1])}`,
      `${weeks} ${weeks === 1 ? "Woche" : "Wochen"} · ${res.count} ${res.count === 1 ? info.one : info.many}`,
    ]);
    setLines(ui.compare, compareLines(res, info));
    renderGroups(res.groups, info, cmp);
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

  // Three fixed lines (the box never changes its height while the windows move):
  // what is compared · how it was chosen · why / notes.
  function compareLines(res, info) {
    const cmp = res.comparison;
    const d = app.formatDate;
    if (!cmp) {
      return res.weeks > 52
        ? ["Kein Vergleich", "Fenster über 1 Jahr, davor zu wenig", "Fenster kürzen oder Zeitraum ziehen"]
        : ["Kein Vergleich", `Davor/Vorjahr unter 3 ${info.many}`, "Oben lässt sich ein Zeitraum wählen"];
    }
    const n = `${cmp.count} ${cmp.count === 1 ? info.one : info.many}`;
    const first = `Vergleich: ${d(cmp.range[0])} – ${d(cmp.range[1])} · ${n}`;
    const second = cmp.mode === "auto" ? `Auto: ${cmp.label}`
      : cmp.mode === "custom" ? "Custom: bleibt beim Verschieben fest"
      : `${cmp.label} (gewählt)`;
    const notes = [];
    if (cmp.clipped) notes.push("ab 1. Aktivität");
    if (cmp.count < 3) notes.push("wenig Daten");
    const [t0, t1] = res.current;
    if (cmp.range[0] < t1 && cmp.range[1] > t0) notes.push("überlappt Fenster");
    const third = notes.length ? notes.join(" · ")
      : cmp.mode === "auto" ? cmp.reason
      : "„Auto“ setzt zurück";
    return [first, second, third[0].toUpperCase() + third.slice(1)];
  }

  // Timeline extent; frozen while a band is dragged so the scale doesn't move under the pointer.
  let extent = null;
  let dragging = null;
  let ticksKey = "";
  let yearsKey = "";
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
    // Activity ticks in day coordinates: built once per data set; a new scale only moves the viewBox.
    const key = `${input.sport}|${runs.length}|${runs.length ? runs[runs.length - 1].t : 0}`;
    if (key !== ticksKey) {
      ticksKey = key;
      const SVGNS = "http://www.w3.org/2000/svg";
      ui.ticks.replaceChildren(...runs.map((r) => {
        const x = (r.t / DAY).toFixed(2);
        const l = document.createElementNS(SVGNS, "line");
        l.setAttribute("x1", x);
        l.setAttribute("x2", x);
        l.setAttribute("y1", "0");
        l.setAttribute("y2", "10");
        return l;
      }));
    }
    ui.ticks.setAttribute("viewBox", `${(extent[0] / DAY).toFixed(2)} 0 ${((extent[1] - extent[0]) / DAY).toFixed(2)} 10`);
    const firstYear = new Date(extent[0]).getFullYear() + 1;
    const lastYear = new Date(extent[1]).getFullYear();
    const yk = `${firstYear}-${lastYear}|${Math.round(extent[0] / DAY)}|${Math.round(extent[1] / DAY)}`;
    if (yk !== yearsKey) {
      yearsKey = yk;
      const years = [];
      for (let y = firstYear; y <= lastYear; y++) {
        const span = el("span", "cmp__year", String(y));
        span.style.left = `${pct(new Date(y, 0, 1).getTime())}%`;
        years.push(span);
      }
      ui.years.replaceChildren(...years);
    }
    place(ui.win, input.window[0], input.window[1]); // as in the chart, also past today
    ui.win.title = `Zeitfenster ${app.formatDate(res.current[0])} – ${app.formatDate(res.current[1])}: verschieben oder an den Kanten ziehen (wie im Diagramm)`;
    ui.band.hidden = !cmp;
    if (cmp) {
      place(ui.band, cmp.range[0], cmp.range[1]);
      ui.band.classList.toggle("is-thin", Boolean(cmp.thin));
      // Touching the window: its left handle moves both (the comparison follows the window).
      ui.band.classList.toggle("is-joined", Math.abs(cmp.range[1] - input.window[0]) < DAY);
      ui.band.title = `Vergleich ${app.formatDate(cmp.range[0])} – ${app.formatDate(cmp.range[1])}: verschieben oder an den Kanten ziehen`;
    }
    const mode = choiceFor(input.sport).mode;
    for (const chip of ui.chips.querySelectorAll("[data-mode]")) {
      chip.setAttribute("aria-pressed", String(chip.dataset.mode === mode));
      if (chip.dataset.mode === "custom") chip.hidden = mode !== "custom"; // only while a dragged range is active
      chip.classList.toggle("is-auto", mode === "auto" && cmp != null && chip.dataset.mode === cmp.kind);
    }
    // The window as the chart has it (input.window may reach into the future; res.current stops today).
    last = { sport: input.sport, window: input.window.slice(), range: cmp ? cmp.range.slice() : null };
    if (!dragging) pendingWindow = null; // the chart has caught up
  }

  ui.chips.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-mode]");
    if (!chip || !last || chip.dataset.mode === "custom") return; // custom is set by dragging the band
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

  // Both bands drag the same way: body moves, edges change the length; ←/→ a week, Shift: length.
  // apply([a, b], final, resize) sets the new range; resize: an edge or the length changed.
  function draggable(node, current, apply) {
    node.addEventListener("pointerdown", (e) => {
      const range = current();
      if (e.button !== 0 || !range) return;
      e.preventDefault();
      node.setPointerCapture(e.pointerId);
      node.focus({ preventScroll: true });
      const edge = e.target.dataset && e.target.dataset.edge;
      const width = ui.line.getBoundingClientRect().width;
      const start = { x: e.clientX, range: range.slice(), perPx: (extent[1] - extent[0]) / width };
      dragging = edge || "move";
      ui.line.classList.add("is-dragging");
      let pending = null;
      const move = (ev) => {
        const dt = (ev.clientX - start.x) * start.perPx;
        let [a, b] = start.range;
        if (dragging === "a") a = Math.min(a + dt, b - MIN_LEN);
        else if (dragging === "b") b = Math.max(b + dt, a + MIN_LEN);
        else { a += dt; b += dt; }
        pending = [a, b];
        apply(pending, false, dragging !== "move");
      };
      const up = () => {
        node.removeEventListener("pointermove", move);
        node.removeEventListener("pointerup", up);
        node.removeEventListener("pointercancel", up);
        dragging = null;
        ui.line.classList.remove("is-dragging");
        if (pending) apply(pending, true, edge === "a" || edge === "b");
        scheduleRender(); // re-fit the scale
      };
      node.addEventListener("pointermove", move);
      node.addEventListener("pointerup", up);
      node.addEventListener("pointercancel", up);
    });
    node.addEventListener("keydown", (e) => {
      const range = current();
      if (!range || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      e.preventDefault();
      const step = e.key === "ArrowLeft" ? -WEEK : WEEK;
      const [a, b] = range;
      if (e.shiftKey) { if (b + step - a >= MIN_LEN) apply([a, b + step], true, true); }
      else apply([a + step, b + step], true, false);
    });
  }

  // Comparison band. The latest choice, not the last render: keys and moves can outrun frames.
  draggable(ui.band, () => {
    if (!last) return null;
    const cur = choices[last.sport];
    return cur && cur.mode === "custom" ? cur.range : last.range;
  }, ([a, b], final) => {
    const c = custom(a, b);
    if (c) setChoice(last.sport, c, final);
  });

  // Window band: moves the chart's time window, like its slider.
  let pendingWindow = null;
  // Kept until the next render, so drags and fast keys build on the latest value.
  draggable(ui.win, () => pendingWindow || (last ? last.window : null), ([a, b], final, resize) => {
    pendingWindow = app.setTimeWindow([a, b], resize) || null;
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
