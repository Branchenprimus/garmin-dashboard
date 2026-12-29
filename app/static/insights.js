// "Entwicklung" panel: key figures of the time window vs. the period before, as tiles with a trend.
(function () {
  "use strict";

  const app = window.LaufApp;
  if (!app) return;
  const $ = (id) => document.getElementById(id);
  const SVG = "http://www.w3.org/2000/svg";
  const n0 = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });
  const ui = {
    sport: $("insights-sport"),
    compare: $("insights-compare"),
    cmpText: $("cmp-text"),
    winText: $("win-text"),
    groups: $("insights-groups"),
    chips: $("cmp-chips"),
    line: $("cmp-line"),
    ticks: $("cmp-ticks"),
    win: $("cmp-win"),
    band: $("cmp-band"),
    view: $("cmp-view"),
    viewLine: $("cmp-viewline"),
    viewTicks: $("cmp-view-ticks"),
    axis: $("cmp-axis"),
    cmpPill: $("cmp-pill"),
    winPill: $("win-pill"),
    cmpLabel: $("cmp-label"),
    winLabel: $("win-label"),
  };
  const DAY = 864e5;
  const WEEK = 7 * DAY;
  const MIN_LEN = WEEK;
  const JUMP_TEXT = { qoq: "die letzten 3 Monate", mom: "den letzten Monat", wow: "die letzten 7 Tage" };
  const MODES = ["auto", "base", "prev", "yoy", "qoq", "mom", "wow", "custom"];
  // Formats and change texts: calc.js (unit tested).
  const { show, changeMark, hoverText } = Calc;
  let sportInfo = null; // SPORTS of the app (per-sport figures in triathlon), set per render

  // Sparkline: higher always means better (pace-like figures are flipped). Weeks without a value
  // (no activity in that HR band, no VO2max) are bridged; sums are 0 there, not missing.
  // ref: the comparison's normal level, a dashed line underneath (same scale, so heights compare).
  // goals: target values ("Ziele"), solid lines on the same scale.
  function sparkline(values, flip, ref, goals = []) {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 100 44");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("class", "tile__spark");
    svg.setAttribute("aria-hidden", "true");
    const nums = values.concat(ref == null ? [] : [ref], goals).filter((v) => v != null);
    let lo = Math.min(...nums);
    let hi = Math.max(...nums);
    svg.sparkRange = [lo, hi]; // for the axis labels
    if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
    const x = (i) => (values.length === 1 ? 50 : (i / (values.length - 1)) * 100);
    const y = (v) => {
      const f = (v - lo) / (hi - lo);
      return 40 - (flip ? 1 - f : f) * 36;
    };
    svg.sparkY = y; // for the hover marker (viewBox units, 0..44)
    let seg = [];
    let cls = "";
    const flush = () => {
      if (seg.length > 1) {
        const line = document.createElementNS(SVG, "polyline");
        line.setAttribute("points", seg.join(" "));
        if (cls) line.setAttribute("class", cls);
        svg.append(line);
      } else if (seg.length === 1) {
        const [cx, cy] = seg[0].split(",");
        const dot = document.createElementNS(SVG, "circle");
        dot.setAttribute("cx", cx);
        dot.setAttribute("cy", cy);
        dot.setAttribute("r", "1.2");
        if (cls) dot.setAttribute("class", cls);
        svg.append(dot);
      }
      seg = [];
    };
    const draw = (list) => {
      list.forEach((v, i) => {
        if (v != null) seg.push(`${x(i).toFixed(2)},${y(v).toFixed(2)}`);
      });
      flush();
    };
    for (const gy of [4, 40]) {
      const line = document.createElementNS(SVG, "line");
      line.setAttribute("x1", "0");
      line.setAttribute("x2", "100");
      line.setAttribute("y1", String(gy));
      line.setAttribute("y2", String(gy));
      line.setAttribute("class", "spark__grid");
      svg.append(line);
    }
    if (ref != null) {
      const line = document.createElementNS(SVG, "line");
      line.setAttribute("x1", "0");
      line.setAttribute("x2", "100");
      line.setAttribute("y1", y(ref).toFixed(2));
      line.setAttribute("y2", y(ref).toFixed(2));
      line.setAttribute("class", "spark__prev");
      svg.append(line);
    }
    for (const g of goals) {
      const line = document.createElementNS(SVG, "line");
      line.setAttribute("x1", "0");
      line.setAttribute("x2", "100");
      line.setAttribute("y1", y(g).toFixed(2));
      line.setAttribute("y2", y(g).toFixed(2));
      line.setAttribute("class", "spark__goal");
      svg.append(line);
    }
    draw(values);
    return svg;
  }

  // Value axis of a sparkline: the highest and the lowest value at their height (pace: the fastest
  // on top); one label in the middle when both read the same.
  function valueLabels(svg, f, info) {
    const text = (v) => show(f, v, info)[0];
    const [lo, hi] = svg.sparkRange;
    const [top, bottom] = f.better === "down" ? [lo, hi] : [hi, lo];
    return text(top) === text(bottom) ? [[text(top), 50]] : [[text(top), (4 / 44) * 100], [text(bottom), (40 / 44) * 100]];
  }

  const axisDay = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit" });
  const axisMonth = new Intl.DateTimeFormat("de-DE", { month: "short", year: "2-digit" });
  // Time axis under a graph of these bins: [text, position in %], the window's first day on the
  // left, its last on the right, `inner` dates between them (bin starts). Over ten months: months.
  function dateLabels(bins, last, inner = 0) {
    if (!bins || !bins.length) return [];
    const n = bins.length;
    const first = bins[0][0];
    const end = Math.min(bins[n - 1][1] - DAY / 2, last); // the last week may reach past the window
    const fmt = end - first > 300 * DAY ? axisMonth : axisDay;
    const out = [[fmt.format(first), 0]];
    const steps = Math.min(inner + 1, Math.floor(n / 2));
    for (let k = 1; k < steps; k++) {
      const i = Math.round((k * n) / steps);
      out.push([fmt.format(bins[i][0]), (i / n) * 100]);
    }
    out.push([fmt.format(end), 100]);
    return out;
  }

  function fillAxis(node, labels, side) {
    const sig = labels.map((l) => l.join("@")).join("|");
    if (node.dataset.sig === sig) return;
    node.dataset.sig = sig;
    node.replaceChildren(...labels.map(([text, at]) => {
      const s = el("span", at === 0 ? "is-first" : at === 100 ? "is-last" : null, text);
      s.style[side] = `${at}%`;
      return s;
    }));
  }

  // A graph with its axes: values on the left, dates below.
  function axisFrame(graph) {
    const root = el("div", "axes");
    const y = el("div", "axes__y");
    const x = el("div", "axes__x");
    y.setAttribute("aria-hidden", "true");
    x.setAttribute("aria-hidden", "true");
    root.append(y, graph, x);
    return { root, y, x };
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

  // Hidden figures (and the intensity card, CARD_KEY): moved to a grey section at the bottom.
  // Own storage key as well; a figure is either favourite or hidden, never both.
  const CARD_KEY = "intensityCard";
  let hiddenKeys = (() => {
    const raw = Local.load("hidden");
    return Array.isArray(raw) ? raw.filter((k) => typeof k === "string").slice(0, 50) : [];
  })();

  function toggleFavorite(key) {
    favorites = favorites.includes(key) ? favorites.filter((k) => k !== key) : favorites.concat(key);
    if (favorites.includes(key) && hiddenKeys.includes(key)) {
      hiddenKeys = hiddenKeys.filter((k) => k !== key);
      Local.save("hidden", hiddenKeys);
    }
    Local.save("favorites", favorites);
    layoutKey = ""; // regroup
    scheduleRender();
  }

  function toggleHidden(key) {
    hiddenKeys = hiddenKeys.includes(key) ? hiddenKeys.filter((k) => k !== key) : hiddenKeys.concat(key);
    if (hiddenKeys.includes(key) && favorites.includes(key)) {
      favorites = favorites.filter((k) => k !== key);
      Local.save("favorites", favorites);
    }
    Local.save("hidden", hiddenKeys);
    layoutKey = "";
    scheduleRender();
  }

  // Eye with a slash ("ausblenden"); on hidden items the slash goes (CSS), the eye brings them back.
  function hideButton(onClick) {
    const b = el("button", "tile__hide");
    b.type = "button";
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    for (const [tag, attrs] of [
      ["path", { d: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" }],
      ["circle", { cx: "12", cy: "12", r: "3" }],
      ["path", { d: "M4 4l16 16", class: "slash" }],
    ]) {
      const n = document.createElementNS(SVG, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      svg.append(n);
    }
    b.append(svg);
    b.addEventListener("click", onClick);
    return b;
  }

  function setHidden(button, hidden, name) {
    button.setAttribute("aria-pressed", String(hidden));
    button.setAttribute("aria-label", hidden ? `${name} wieder einblenden` : `${name} ausblenden`);
    const title = hidden ? "Wieder einblenden" : "Ausblenden (nach unten in „Ausgeblendet“)";
    if (button.title !== title) button.title = title;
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
    const hide = hideButton(() => toggleHidden(key));
    const tools = el("div", "tile__tools");
    tools.append(hide, heart);
    head.append(label, tools);
    const value = el("div", "tile__value");
    const delta = el("div", "tile__delta");
    root.append(head, value, delta);
    t = { root, label, heart, hide, value, delta, spark: null, sparkSig: "" };
    tiles.set(key, t);
    return t;
  }

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  // A figure of one sport (triathlon) is formatted and named with that sport's info.
  function infoOf(f, info) {
    return f.sport && sportInfo ? sportInfo[f.sport] : info;
  }

  function updateTile(f, all, cmp, res) {
    const t = tileFor(f.key);
    t.fig = f;
    const info = infoOf(f, all);
    const label = f.format === "metric" ? `${f.sport ? `${info.label}: ` : ""}${info.metric} ${f.label}` : f.label;
    setText(t.label, label);
    if (t.label.title !== label) t.label.title = label;
    const fav = favorites.includes(f.key);
    t.heart.setAttribute("aria-pressed", String(fav));
    t.heart.setAttribute("aria-label", fav ? `${label} aus den Favoriten entfernen` : `${label} zu den Favoriten`);
    t.heart.title = fav ? "Aus den Favoriten entfernen" : "Zu den Favoriten (oben anzeigen)";
    setHidden(t.hide, hiddenKeys.includes(f.key), label);
    const short = cmp ? cmp.short : "davor";
    const tip = [];
    if (f.hint) tip.push(f.hint);
    if (cmp) {
      const [a, b] = cmp.range;
      tip.push(`Vergleich: ${Calc.spanText(a, b)} (${cmp.label}, ${cmp.count} ${cmp.count === 1 ? all.one : all.many})`);
      tip.push("Ein Pfeil erscheint nur, wenn die Änderung größer ist als die übliche Schwankung.");
    }
    const goals = goalValues[f.key] || [];
    if (goals.length) tip.push(`Gelbe Linie: ${f.key === "longest" ? "Zieldistanz" : "Zielgewicht"} (${goals.map((v) => show(f, v, info).filter(Boolean).join(" ")).join(", ")})`);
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
    let scatter = false;
    if (c) {
      const mark = changeMark(f, c, info);
      cls = mark.cls;
      strong = `${mark.arrow} ${mark.text}`;
      scatter = mark.scatter;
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
      t.delta.title = (rest ? `${first} · ${rest}${t.delta.dataset.unit ? ` ${t.delta.dataset.unit}` : ""}` : first)
        + (scatter ? "\n≈: innerhalb der üblichen Schwankung von Woche zu Woche, also keine sichere Veränderung" : "");
    }

    const sigOf = (list) => (list ? list.map((v) => (v == null ? "-" : v.toFixed(3))).join(",") : "");
    const ssig = f.spark ? `${sigOf(f.spark)}|${f.sparkRef == null ? "-" : f.sparkRef.toFixed(3)}|${goals.join()}` : "";
    if (ssig !== t.sparkSig) {
      t.sparkSig = ssig;
      const next = f.spark ? sparkline(f.spark, f.better === "down", f.sparkRef, goals) : null;
      if (t.spark && next) t.spark.replaceWith(next);
      else if (t.spark) { t.axes.root.remove(); t.axes = null; }
      else if (next) { t.axes = axisFrame(next); t.root.append(t.axes.root); }
      t.spark = next;
    }
    if (t.spark) {
      const labels = valueLabels(t.spark, f, info);
      fillAxis(t.axes.y, labels, "top");
      // Reserves the column's width: the labels themselves are positioned.
      const widest = labels.reduce((w, [s]) => (s.length > w.length ? s : w), "");
      if (t.axes.y.dataset.widest !== widest) t.axes.y.dataset.widest = widest;
      fillAxis(t.axes.x, dateLabels(res.bins, res.current[1]), "left");
    }
    return t.root;
  }

  // ---------------- intensity card: Garmin's zone time in three levels ----------------

  const LEVEL_NAMES = { easy: "locker", mid: "mittel", hard: "hart" };
  const MIX_NAMES = { swim: "Schwimmen", bike: "Rad", run: "Laufen" };
  // A card of stacked shares: legend with the window's shares, one 100 % column per bin, window and
  // comparison bars. levels bottom-up; cls: their class prefix (colours in app.css).
  function makeCard(levels, names, cls, hideKey) {
    const root = el("div", "intensity");
    const legend = el("div", "intensity__legend");
    const items = {};
    for (const lv of levels) {
      const item = el("span", `intensity__item ${cls}-${lv}`);
      const name = el("span", "intensity__name", names[lv]);
      const value = el("b", null, "–");
      item.append(el("i"), name, " ", value);
      legend.append(item);
      items[lv] = value;
    }
    const weeks = document.createElementNS(SVG, "svg");
    weeks.setAttribute("class", "intensity__weeks");
    weeks.setAttribute("preserveAspectRatio", "none");
    weeks.setAttribute("role", "img");
    const rows = el("div", "intensity__rows");
    const row = (label) => {
      const r = el("div", "intensity__row");
      const name = el("span", "intensity__label", label);
      const bar = el("div", "intensity__bar");
      const segs = levels.map((lv) => { const sgm = el("span", `${cls}-${lv}`); bar.append(sgm); return sgm; });
      const empty = el("span", "intensity__empty", "kein Vergleich");
      bar.append(empty);
      r.append(name, bar);
      rows.append(r);
      return { root: r, name, bar, segs, empty };
    };
    const win = row("Fenster");
    const cmp = row("Vergleich");
    const note = el("p", "intensity__note line");
    const hide = hideKey ? hideButton(() => toggleHidden(hideKey)) : null;
    const head = el("div", "intensity__head");
    head.append(legend, ...(hide ? [hide] : []));
    const axes = axisFrame(weeks);
    axes.root.classList.add("axes--card");
    fillAxis(axes.y, [["100 %", 0], ["50 %", 50], ["0 %", 100]], "top");
    axes.y.dataset.widest = "100 %";
    root.append(head, axes.root, rows, note);
    return { root, axes, data: null, items, weeks, win, cmp, note, hide, weeksSig: "", levels, names, cls };
  }
  const card = makeCard(Trends.LEVELS, LEVEL_NAMES, "lv", CARD_KEY);
  const mixCard = makeCard(Trends.MIX, MIX_NAMES, "mx", null);
  mixCard.root.classList.add("intensity--mix");

  const pctText = (v) => `${n0.format(v)} %`;

  function setBar(card, row, shares, label, range) {
    setText(row.name, label);
    row.bar.classList.toggle("is-empty", !shares);
    card.levels.forEach((lv, i) => {
      const w = shares ? `${shares[lv]}%` : "0%";
      if (row.segs[i].style.width !== w) row.segs[i].style.width = w;
    });
    const title = shares ? `${range ? `${Calc.spanText(...range)}\n` : ""}${sharesText(card, shares)}` : "";
    if (row.bar.title !== title) row.bar.title = title;
  }

  function sharesText(card, shares) {
    return card.levels.map((lv) => `${card.names[lv]} ${pctText(shares[lv])}`).join(" · ");
  }

  // Dates of a column's period [a, b), with year and number of weeks.
  const binSpan = ([a, b]) => Calc.spanText(a, b - DAY / 2);

  // Hover: legend and note show the column under the pointer, with its period.
  function hoverCard(card, i, bin) {
    if (!card.data || !card.root.isConnected) return;
    const b = card.data.bins[i];
    for (const lv of card.levels) setText(card.items[lv], b ? pctText(b[lv]) : "–");
    const hours = b && b.hours != null ? ` · ${b.hours.toFixed(1).replace(".", ",")} h` : "";
    setText(card.note, `${binSpan(bin)}${b ? hours : " · keine Daten"}`);
    card.note.classList.add("is-hover");
  }

  // Columns per bin, legend, window and comparison bars of a card.
  function fillCard(card, data, cmp, res, what) {
    const cur = data.current;
    card.data = data;
    fillAxis(card.axes.x, dateLabels(res.bins, res.current[1], 3), "left");
    card.note.classList.remove("is-hover");
    for (const lv of card.levels) setText(card.items[lv], cur ? pctText(cur[lv]) : "–");
    // Weeks: one 100 % column per bin, the first level at the bottom (intensity: hard on top).
    const sig = data.bins.map((b, i) => `${res.bins[i][0]}:${b ? card.levels.map((lv) => b[lv].toFixed(1)).join("/") : "-"}`).join(",");
    if (sig !== card.weeksSig) {
      card.weeksSig = sig;
      const n = data.bins.length;
      card.weeks.setAttribute("viewBox", `0 0 ${n * 10} 100`);
      const kids = [];
      data.bins.forEach((b, i) => {
        if (!b) {
          const r = document.createElementNS(SVG, "rect");
          r.setAttribute("class", "intensity__gap");
          r.setAttribute("x", String(i * 10 + 1));
          r.setAttribute("y", "96");
          r.setAttribute("width", "8");
          r.setAttribute("height", "4");
          kids.push(r);
          return;
        }
        const g = document.createElementNS(SVG, "g");
        const t = document.createElementNS(SVG, "title");
        t.textContent = `${binSpan(res.bins[i])}\n${sharesText(card, b)}`;
        g.append(t);
        let y = 100;
        for (const lv of card.levels) {
          const h = b[lv];
          y -= h;
          const r = document.createElementNS(SVG, "rect");
          r.setAttribute("class", `${card.cls}-${lv}`);
          r.setAttribute("x", String(i * 10 + 1));
          r.setAttribute("y", String(y));
          r.setAttribute("width", "8");
          r.setAttribute("height", String(h));
          g.append(r);
        }
        kids.push(g);
      });
      card.weeks.replaceChildren(...kids);
      card.weeks.setAttribute("aria-label", `${what} je ${data.bins.length > 1 && res.weeks / data.bins.length > 1.5 ? "Zeitabschnitt" : "Woche"} im Fenster`);
    }
    setBar(card, card.win, cur, "Fenster", res.current);
    setBar(card, card.cmp, data.previous, cmp ? cmp.short : "Vergleich", cmp && cmp.range);
  }

  function updateCard(data, cmp, info, res) {
    fillCard(card, data, cmp, res, "Intensität");
    // Note line (always there, so the height never changes).
    const missing = res.count - data.withZones;
    let note = "Zeit je Garmin-HF-Zone, Wochen im Fenster";
    if (!res.count) note = "Keine Aktivitäten im Fenster";
    else if (!data.withZones) note = `Keine Zonenzeiten im Fenster (${res.count} ${res.count === 1 ? info.one : info.many} ohne)`;
    else if (missing > 0) note = `Zonen in ${data.withZones} von ${res.count} ${info.many}`;
    setText(card.note, note);
    if (card.note.title !== note) card.note.title = note;
  }

  function updateMixCard(data, cmp, res) {
    fillCard(mixCard, data, cmp, res, "Sport-Mix");
    const h = data.current ? data.current.hours : 0;
    const note = res.count ? `Anteil an der Trainingszeit (${h >= 10 ? n0.format(h) : h.toFixed(1).replace(".", ",")} h im Fenster)` : "Keine Aktivitäten im Fenster";
    setText(mixCard.note, note);
    if (mixCard.note.title !== note) mixCard.note.title = note;
  }

  const HIDDEN_TEXT = {
    "own-zones": "Ausgeblendet: Du nutzt eigene Zonen (max. HF). Garmins Zeit je Zone beruht auf Garmins Zonen und würde dazu nicht passen. Mit „Zonen von Garmin“ in den Einstellungen erscheint sie.",
    "no-data": "Garmin liefert für diese Sportart keine Zeit je HF-Zone (bei älteren Uhren, ohne Pulsmessung oder vor dem Neu-Sync).",
  };

  // Sections (favourites first, figures moved there, not shown twice); rebuilt only when
  // the set of sections or figures changes, otherwise the tiles update in place.
  let layoutKey = "";

  // The metrics of the plot's left bar -> their figures here, shown on top as "Im Diagramm".
  const METRIC_FIGURES = {
    speed: ["paceAvg", "weightAvg"], hr: ["hrAvg"], stride: ["stride"], cadence: ["cadence"], power: ["power"], pc: ["pc"],
    gct: ["gct"], swolf: ["swolf"], distance: ["kmAvg"], duration: ["durationAvg"], elevation: ["climbPerKm"],
    temp: ["temp"], load: ["load"],
    // Körper: "speed" is the weight (paceAvg does not exist there).
    bodyFat: ["bodyFatAvg"], kcal: ["kcalAvg"], protein: ["proteinAvg"], carbs: ["carbsAvg"], fat: ["fatAvg"],
  };
  let plotMetrics = [];
  // Targets as lines in the tiles: race distances (Längste Einheit), target weight (Ø Gewicht).
  let goalValues = {};

  function sections(groups, intensity, mix) {
    const all = new Map(groups.flatMap((g) => g.figures.map((f) => [f.key, f])));
    const shown = plotMetrics.length > 1 || (plotMetrics.length === 1 && plotMetrics[0] !== "speed")
      ? [...new Set(plotMetrics.flatMap((m) => METRIC_FIGURES[m] || []))].filter((k) => all.has(k) && !hiddenKeys.includes(k))
      : [];
    const favs = favorites.filter((k) => !shown.includes(k)).map((k) => all.get(k)).filter(Boolean);
    const out = shown.length ? [{ key: "plot", title: "Im Diagramm", figures: shown.map((k) => all.get(k)) }] : [];
    if (favs.length) out.push({ key: "favorites", title: "Favoriten", figures: favs });
    if (mix) out.push({ key: "mix", title: "Sport-Mix", figures: [], mix: true });
    const cardShown = !!intensity && !intensity.hidden;
    const cardHidden = cardShown && hiddenKeys.includes(CARD_KEY);
    const placed = (f) => favorites.includes(f.key) || hiddenKeys.includes(f.key) || shown.includes(f.key);
    // Intensity: card (or why there is none) even when its tiles are all favourites or hidden.
    const intensitySection = (figures) => {
      if (intensity && intensity.hidden) return { key: "intensity", title: "Intensität", figures, note: intensity.hidden };
      return cardHidden && !figures.length ? null : { key: "intensity", title: "Intensität", figures, card: !cardHidden };
    };
    if (intensity && !groups.some((g) => g.key === "intensity")) {
      const sec = intensitySection([]);
      if (sec) out.push(sec);
    }
    for (const g of groups) {
      const figures = g.figures.filter((f) => !placed(f));
      if (g.key === "intensity") {
        const sec = intensitySection(figures);
        if (sec) out.push(sec);
      } else if (figures.length) out.push({ key: g.key, title: g.title, figures });
    }
    const hidden = hiddenKeys.map((k) => all.get(k)).filter(Boolean);
    if (hidden.length || cardHidden) out.push({ key: "hidden", title: "Ausgeblendet", figures: hidden, card: cardHidden });
    return out;
  }

  function renderGroups(groups, info, cmp, res) {
    const secs = sections(groups, res.intensity, res.mix);
    const key = secs.map((g) => `${g.key}:${g.note || ""}:${g.card ? 1 : 0}${g.mix ? "m" : ""}:${g.figures.map((f) => f.key).join(",")}`).join("|");
    if (key !== layoutKey) {
      layoutKey = key;
      ui.groups.replaceChildren(...secs.map((g) => {
        const extra = g.key === "favorites" ? " tiles-favorites" : g.key === "plot" ? " tiles-plot" : g.key === "hidden" ? " tiles-hidden" : "";
        const sec = el("section", `dialog__section${extra}`);
        sec.append(el("h3", null, g.title));
        if (g.key === "hidden") sec.append(el("p", "setting__hint", "Mit dem Auge wieder einblenden."));
        if (g.note) {
          sec.append(el("p", "setting__hint", HIDDEN_TEXT[g.note]));
          if (!g.figures.length) return sec;
        }
        if (g.card) sec.append(card.root);
        if (g.mix) sec.append(mixCard.root);
        if (!g.figures.length) return sec;
        const box = el("div", "tiles");
        box.append(...g.figures.map((f) => tileFor(f.key).root));
        sec.append(box);
        if (g.key === "garmin") {
          sec.append(el("p", "setting__hint", "Werte aus Garmin Connect, soweit Uhr und Aktivität sie liefern. VO2max: letzter Wert im Zeitraum; Kadenz, Leistung, SWOLF, max. HF: Mittel der Aktivitäten, die den Wert haben."));
        }
        return sec;
      }));
    }
    for (const g of secs) for (const f of g.figures) updateTile(f, info, cmp, res);
    if (res.intensity && !res.intensity.hidden) {
      updateCard(res.intensity, cmp, info, res);
      setHidden(card.hide, hiddenKeys.includes(CARD_KEY), "Intensitätskarte");
    }
    if (res.mix) updateMixCard(res.mix, cmp, res);
  }

  function render() {
    renderTimer = 0;
    if (!Panel.isOpen("insights")) return;
    const input = app.trendInput();
    if (!input) {
      setText(ui.sport, "");
      setPills(null, null, "");
      ui.groups.replaceChildren();
      layoutKey = "";
      return;
    }
    const { info } = input;
    sportInfo = input.sportInfo || null;
    plotMetrics = input.metrics || [];
    const kg = app.settings.goalWeight;
    goalValues = { longest: Goals.distances(Goals.state, input.sport, Date.now()), weightAvg: kg && Goals.state.show ? [kg] : [] };
    const res = Trends.compute({ runs: input.runs, window: input.window, zones: input.zones, sport: input.sport, inverse: info.inverse, compare: choiceFor(input.sport), garminZones: input.garminZones !== false, units: input.units, laneZones: input.laneZones });
    const cmp = res.comparison;
    // "Vergleich" off: only the window; no chips, comparison band, changes or reference lines.
    $("insights").classList.toggle("is-solo", !app.compareOn);
    renderTimeline(input, res);
    setText(ui.sport, info.label);
    const [cmpLine, ...why] = compareLines(res, info);
    const count = (k) => `${k} ${k === 1 ? info.one : info.many}`;
    const win = `Entwicklungszeitraum: ${Calc.spanText(...res.current)}`;
    setPills(
      { label: `Entwicklungszeitraum · ${count(res.count)}`, dates: Calc.spanText(...res.current) },
      cmp ? { label: `Vergleich · ${count(cmp.count)}`, dates: Calc.spanText(...cmp.range) }
        : app.compareOn ? { label: "Vergleich", dates: "keiner" } : null,
      [`${win} · ${count(res.count)}`, cmpLine, ...why].join("\n"),
    );
    renderGroups(res.groups, info, cmp, res);
    hoverCtx = { info, cmp, bins: res.bins };
    if (hoverIndex != null) showHover(hoverIndex); // live updates keep the marker
  }

  // ---------------- hover: one point in time across all sparklines ----------------
  // Every sparkline (and the intensity columns) has the same bins, so the pointer's position on
  // one of them picks the same bin everywhere: marker and dot on each line, the tile shows that
  // bin's value, its change against the comparison and the bin's dates.

  let hoverIndex = null;
  let hoverCtx = null;
  // fromPlot: the pointer is on the main chart, which draws its own line.
  function showHover(i, fromPlot = false) {
    if (!hoverCtx || !hoverCtx.bins[i]) return;
    hoverIndex = i;
    const { info, cmp, bins } = hoverCtx;
    if (!fromPlot) app.markTime(bins[i]); // the same week in the main chart
    const n = bins.length;
    const short = cmp ? cmp.short : "davor";
    for (const t of tiles.values()) {
      const f = t.fig;
      if (!f || !t.root.isConnected) continue;
      if (!f.spark || !t.spark) { t.root.classList.add("is-dim"); continue; }
      t.root.classList.add("is-hover");
      t.root.classList.remove("is-dim");
      if (!t.cursor) {
        t.cursor = el("span", "spark-cursor");
        t.dot = el("span", "spark-dot");
        t.root.append(t.cursor, t.dot);
      }
      // SVG elements have no offsetLeft/Top: measure against the tile (border box -> padding box).
      const sr = t.spark.getBoundingClientRect();
      const tr = t.root.getBoundingClientRect();
      const x0 = sr.left - tr.left - t.root.clientLeft;
      const y0 = sr.top - tr.top - t.root.clientTop;
      const fx = n === 1 ? 0.5 : i / (n - 1);
      const left = x0 + fx * sr.width;
      t.cursor.style.left = `${left}px`;
      t.cursor.style.top = `${y0}px`;
      t.cursor.style.height = `${sr.height}px`;
      const v = f.spark[i];
      t.dot.hidden = v == null;
      if (v != null) {
        t.dot.style.left = `${left}px`;
        t.dot.style.top = `${y0 + (t.spark.sparkY(v) / 44) * sr.height}px`;
      }
      // Value of the bin (sums per week), against the comparison's normal level (the dashed line).
      t.value.dataset.sig = "";
      if (v == null) t.value.replaceChildren(el("span", "tile__none", "keine Daten"));
      else {
        const [sv1, unit] = show(f, v, infoOf(f, info));
        t.value.replaceChildren(sv1, ...(unit ? [" ", el("span", "tile__unit", unit)] : []));
      }
      const h = hoverText(f, v, f.sparkRef, infoOf(f, info), short, bins[i]);
      if (!app.compareOn) h.first = "\u00a0"; // no comparison: only the week's dates
      t.delta.dataset.sig = "";
      t.delta.className = `tile__delta ${h.cls}`;
      t.delta.replaceChildren(el(v != null && f.sparkRef != null ? "b" : "span", "line", h.first), el("span", "line", h.second));
      t.delta.title = "";
    }
    // Intensity: the same column stands out.
    for (const c of [card, mixCard]) {
      const cols = c.weeks.children;
      for (let k = 0; k < cols.length; k++) cols[k].classList.toggle("is-faded", k !== i);
      hoverCard(c, i, bins[i]);
    }
  }

  function clearHover(fromPlot = false) {
    if (hoverIndex == null) return;
    hoverIndex = null;
    if (!fromPlot) app.markTime(null);
    for (const t of tiles.values()) {
      t.root.classList.remove("is-hover", "is-dim");
      if (t.cursor) { t.cursor.remove(); t.dot.remove(); t.cursor = null; t.dot = null; }
    }
    for (const c of [...card.weeks.children, ...mixCard.weeks.children]) c.classList.remove("is-faded");
    scheduleRender(); // the tiles show the whole window again
  }

  function hoverAt(e) {
    const target = e.target.closest && e.target.closest(".tile__spark, .intensity__weeks");
    if (!target || !hoverCtx) { clearHover(); return; }
    const n = hoverCtx.bins.length;
    const r = target.getBoundingClientRect();
    const fx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    // Sparkline points sit on the ends, intensity columns in the middle of their bin.
    const i = target.classList.contains("intensity__weeks") ? Math.min(n - 1, Math.floor(fx * n)) : Math.round(fx * (n - 1));
    if (i !== hoverIndex) showHover(i);
  }
  ui.groups.addEventListener("pointermove", hoverAt);
  ui.groups.addEventListener("pointerdown", hoverAt);
  ui.groups.addEventListener("pointerleave", () => clearHover());
  // Pointer on the main chart: the tiles show the week under it (inside the window).
  app.onChartHover((t) => {
    if (!Panel.isOpen("insights") || !hoverCtx) return;
    const i = t == null ? -1 : hoverCtx.bins.findIndex(([a, b]) => t >= a && t < b);
    if (i < 0) clearHover(true);
    else if (i !== hoverIndex) showHover(i, true);
  });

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

  // The comparison as computed: "off" while the header toggle "Vergleich" is off.
  function choiceFor(sport) {
    if (!app.compareOn) return { mode: "off" };
    return choices[sport] || { mode: "auto" };
  }

  function setChoice(sport, choice, save) {
    if (choice.mode === "auto") delete choices[sport];
    else choices[sport] = choice;
    if (save) Local.save("compare", choices);
    app.refreshView(); // the plot shows the comparison too
    scheduleRender();
  }

  // Pills above the timeline: window and comparison dates, each centred over its band with an
  // arrow down to it, so it is always clear where the compared values come from. Side by side,
  // pushed apart where they meet (Calc.pillLayout); stacked when the panel is too narrow.
  // win / cmp: {label, dates} or null; the details (how it was chosen, why) are in the tooltip.
  function setPills(win, cmp, title) {
    ui.compare.hidden = !win;
    if (!win) return;
    setText(ui.winLabel, win.label);
    setText(ui.winText, win.dates);
    ui.cmpPill.hidden = !cmp;
    if (cmp) {
      setText(ui.cmpLabel, cmp.label);
      setText(ui.cmpText, cmp.dates);
    }
    ui.cmpPill.classList.toggle("is-none", ui.band.hidden);
    if (ui.compare.title !== title) ui.compare.title = title;
    placePills();
  }

  // Centre of a band in px of the timeline (null: band hidden).
  function bandCenter(node, width) {
    if (node.hidden) return null;
    return ((parseFloat(node.style.left) + parseFloat(node.style.width) / 2) / 100) * width;
  }

  function placePills() {
    const width = ui.line.clientWidth;
    if (!width || ui.compare.hidden) return;
    const winC = bandCenter(ui.win, width);
    const cmpC = bandCenter(ui.band, width);
    // No comparison: its pill (without arrow) goes next to the window's.
    const pills = [
      { node: ui.cmpPill, center: cmpC == null ? winC : cmpC, arrow: cmpC, w: ui.cmpPill.offsetWidth },
      { node: ui.winPill, center: winC, arrow: winC, w: ui.winPill.offsetWidth },
    ].filter((p) => !p.node.hidden);
    // Left to right as the bands are; a comparison under the window keeps its pill on the left.
    if (cmpC != null && cmpC > winC && pills.length === 2) pills.reverse();
    const lefts = Calc.pillLayout(pills, width, 8);
    ui.compare.classList.toggle("is-stacked", !lefts);
    pills.forEach((p, i) => {
      const left = lefts ? lefts[i] : Math.max(0, Math.min(width - p.w, p.center - p.w / 2));
      p.node.style.left = `${left.toFixed(1)}px`;
      const arrow = p.node.lastElementChild;
      // Stacked: the comparison's pill sits on the upper row, its arrow would cross the window's.
      arrow.hidden = p.arrow == null || (!lefts && p.node === ui.cmpPill);
      if (!arrow.hidden) arrow.style.left = `${Math.max(10, Math.min(p.w - 10, p.arrow - left)).toFixed(1)}px`;
    });
  }

  // What is compared · how it was chosen · why / notes (the first line is shown, all in the tooltip).
  function compareLines(res, info) {
    const cmp = res.comparison;
    if (!app.compareOn) return ["Vergleich aus", "Oben mit „Vergleich“ einschalten (gilt für diese Sportart)"];
    if (!cmp) {
      return res.weeks > 52
        ? ["Vergleich: keiner (Fenster über 1 Jahr)", "Davor zu wenig Daten", "Fenster kürzen oder Zeitraum ziehen"]
        : [`Vergleich: keiner (unter 3 ${info.many})`, `Davor/Vorjahr unter 3 ${info.many}`, "Oben lässt sich ein Zeitraum wählen"];
    }
    const n = `${cmp.count} ${cmp.count === 1 ? info.one : info.many}`;
    const first = `Vergleich: ${Calc.spanText(...cmp.range)} · ${n}`;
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
  let extent = null; // the upper line: the plot's visible part (with window and comparison)
  let full = null; // the frame's line below: the whole history
  let dragging = null;
  let ticksKey = "";
  let axisKey = "";
  let last = null; // {sport, window, range} of the last render, for dragging and keys

  function pct(t) {
    return ((t - extent[0]) / (extent[1] - extent[0])) * 100;
  }

  function place(node, a, b, scale = extent) {
    const p = (t) => ((t - scale[0]) / (scale[1] - scale[0])) * 100;
    const l = Math.max(0, p(a));
    const r = Math.min(100, p(b));
    node.style.left = `${l}%`;
    node.style.width = `${Math.max(0.6, r - l)}%`;
  }

  // The plot's visible part, like the frame under the plot (same handles, same moves).
  function placeView() {
    const v = app.view;
    ui.view.hidden = !v || !full;
    if (!v || !full) return;
    place(ui.view, v[0], v[1], full);
    ui.view.title = `Sichtbereich ${Calc.spanText(v[0], v[1])}: Rahmen ziehen verschiebt, Griffe zoomen; Mausrad verschiebt. Doppelklick: ganzer Bereich, nochmal zurück`;
  }
  app.onViewFrame(() => {
    if (!full) return;
    placeView();
    if (!dragging || dragging === "view") scheduleRender(); // the upper line follows the frame live
  });

  function renderTimeline(input, res) {
    const cmp = res.comparison;
    const runs = input.runs;
    if (!dragging || dragging === "view") {
      let lo = Math.min(res.current[0], ...(cmp ? [cmp.range[0]] : []));
      let hi = Math.max(res.current[1], ...(cmp ? [cmp.range[1]] : []));
      for (const r of runs) { if (r.t < lo) lo = r.t; if (r.t > hi) hi = r.t; }
      const pad = (hi - lo) * 0.02 || DAY;
      full = [lo - pad, hi + pad];
      // Upper line zoomed to the plot's visible part, so even a week's handles stay apart.
      const v = app.view;
      extent = v ? [Math.max(full[0], Math.min(v[0], res.current[0])), Math.min(Math.max(full[1], v[1]), Math.max(v[1], res.current[1]))] : full.slice();
      if (cmp && v) { extent[0] = Math.min(extent[0], Math.max(full[0], cmp.range[0])); extent[1] = Math.max(extent[1], cmp.range[1]); }
    }
    // Activity ticks in day coordinates: built once per data set; a new scale only moves the viewBox.
    const key = `${input.sport}|${runs.length}|${runs.length ? runs[runs.length - 1].t : 0}`;
    if (key !== ticksKey) {
      ticksKey = key;
      const SVGNS = "http://www.w3.org/2000/svg";
      ui.viewTicks.replaceChildren(...runs.map((r) => {
        const x = (r.t / DAY).toFixed(2);
        const l = document.createElementNS(SVGNS, "line");
        l.setAttribute("x1", x);
        l.setAttribute("x2", x);
        l.setAttribute("y1", "0");
        l.setAttribute("y2", "10");
        return l;
      }));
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
    ui.viewTicks.setAttribute("viewBox", `${(full[0] / DAY).toFixed(2)} 0 ${((full[1] - full[0]) / DAY).toFixed(2)} 10`);
    ui.ticks.setAttribute("viewBox", `${(extent[0] / DAY).toFixed(2)} 0 ${((extent[1] - extent[0]) / DAY).toFixed(2)} 10`);
    // Months under the line (labels thinned to the width), January with the year.
    const width = ui.line.clientWidth;
    const ak = `${Math.round(extent[0] / DAY)}|${Math.round(extent[1] / DAY)}|${width}`;
    if (ak !== axisKey && width) {
      axisKey = ak;
      ui.axis.replaceChildren(...Calc.monthTicks(extent[0], extent[1], width).map((k) => {
        const tick = el("span", `cmp__tick${k.year ? " is-year" : ""}${k.label ? " has-label" : ""}${k.pinned ? " is-pinned" : ""}`, k.label);
        tick.style.left = `${Math.max(0, pct(k.t))}%`;
        return tick;
      }));
    }
    place(ui.win, input.window[0], input.window[1]); // as in the chart, also past today
    placeView();
    ui.win.title = `Entwicklungszeitraum ${Calc.spanText(...res.current)}: ziehen verschiebt, Griffe ändern die Länge; Mausrad verschiebt. Doppelklick: ganzer Bereich, nochmal zurück`;
    ui.band.hidden = !cmp;
    if (cmp) {
      place(ui.band, cmp.range[0], cmp.range[1]);
      ui.band.classList.toggle("is-thin", Boolean(cmp.thin));
      // Touching the window: its left handle moves both (the comparison follows the window).
      ui.band.classList.toggle("is-joined", Math.abs(cmp.range[1] - input.window[0]) < DAY);
      ui.band.title = `Vergleich ${Calc.spanText(...cmp.range)}: verschieben oder an den Kanten ziehen. Doppelklick halbiert, nochmal zurück; Mausrad verschiebt`;
    }
    const mode = choiceFor(input.sport).mode;
    for (const chip of ui.chips.querySelectorAll("[data-mode]")) {
      const m = chip.dataset.mode;
      chip.setAttribute("aria-pressed", String(m === mode));
      // Vorquartal/-monat/-woche only where they don't overlap the window (greyed, not removed).
      if (Trends.EARLIER[m]) {
        // A time unit switched off in the settings: its comparison is gone everywhere.
        chip.hidden = input.units ? input.units[Trends.KIND_UNIT[m]] === false : false;
        // Too long a window: still selectable, the click jumps to the latest period (see click).
        const off = !Trends.earlierAvailable(m, res.current[0], res.current[1]);
        chip.classList.toggle("is-jump", off);
        const tip = off ? `${Trends.EARLIER[m].label} – Klick: Entwicklungszeitraum auf ${JUMP_TEXT[m]} bis heute` : Trends.EARLIER[m].label;
        if (chip.title !== tip) chip.title = tip;
      }
      chip.classList.toggle("is-auto", cmp != null && cmp.mode === "auto" && m === cmp.kind);
    }
    // The window as the chart has it (input.window may reach into the future; res.current stops today).
    last = { sport: input.sport, window: input.window.slice(), range: cmp ? cmp.range.slice() : null };
    if (!dragging) pendingWindow = null; // the chart has caught up
  }

  ui.chips.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-mode]");
    if (!chip || !last) return;
    // Custom: the current comparison stays on its dates (or the same length right before the
    // window, when there is none); the window then moves freely.
    if (chip.dataset.mode === "custom") {
      if (choiceFor(last.sport).mode === "custom") return;
      const [a, b] = last.window;
      const c = custom(...(last.range || [a - (b - a), a]));
      if (c) setChoice(last.sport, c, true);
      return;
    }
    // Vorwoche/-monat/-quartal on a longer window: jump to the last 7 days / month / 3 months up
    // to today, then compare with the same length right before.
    // A rolling preset (from the header or an earlier jump) follows the chosen unit, so switching
    // Vorwoche -> Vormonat -> Vorjahr widens the window instead of keeping the shortest one.
    const unit = Trends.KIND_UNIT[chip.dataset.mode];
    if (unit && (chip.classList.contains("is-jump") || (app.rollingUnit && app.rollingUnit !== unit))) app.zoomUnit(unit);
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
  // apply([a, b], final, resize, edge) sets the new range; resize: an edge or the length changed.
  // onStart(edge): called when a drag starts.
  function draggable(node, current, apply, onStart, name = null, scale = () => extent) {
    node.addEventListener("pointerdown", (e) => {
      const range = current();
      if (e.button !== 0 || !range) return;
      e.preventDefault();
      node.setPointerCapture(e.pointerId);
      node.focus({ preventScroll: true });
      const edge = e.target.dataset && e.target.dataset.edge;
      const width = ui.line.getBoundingClientRect().width;
      const sc = scale();
      const start = { x: e.clientX, range: range.slice(), perPx: (sc[1] - sc[0]) / width };
      const part = edge || "move";
      dragging = name || part;
      app.rememberBar(node === ui.win ? "win" : node === ui.view ? "view" : "");
      if (onStart) onStart(dragging);
      ui.line.classList.add("is-dragging");
      let pending = null;
      const move = (ev) => {
        const dt = (ev.clientX - start.x) * start.perPx;
        let [a, b] = start.range;
        if (part === "a") a = Math.min(a + dt, b - MIN_LEN);
        else if (part === "b") b = Math.max(b + dt, a + MIN_LEN);
        else { a += dt; b += dt; }
        pending = [a, b];
        apply(pending, false, part !== "move", part);
      };
      const up = () => {
        node.removeEventListener("pointermove", move);
        node.removeEventListener("pointerup", up);
        node.removeEventListener("pointercancel", up);
        dragging = null;
        ui.line.classList.remove("is-dragging");
        if (pending) apply(pending, true, edge === "a" || edge === "b", edge || "move");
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
  // Comparison right before the window (is-joined): the window's left handle covers the band's
  // end and is the shared edge. Dragging it moves both: the comparison then ends where the window
  // starts and becomes Custom (otherwise Vorjahr etc. would jump along and could overlap).
  let joinedFrom = null; // comparison start while dragging the shared edge
  draggable(ui.win, () => pendingWindow || (last ? last.window : null), ([a, b], final, resize, edge) => {
    pendingWindow = app.setTimeWindow([a, b], resize) || null;
    if (edge === "a" && joinedFrom != null && pendingWindow) {
      // The end is the window start itself (not rounded to the day), so the two never overlap.
      const start = Math.round(joinedFrom / DAY) * DAY;
      if (pendingWindow[0] - start >= MIN_LEN) setChoice(last.sport, { mode: "custom", range: [start, pendingWindow[0]] }, final);
    }
    if (final) joinedFrom = null;
  }, (edge) => {
    joinedFrom = edge === "a" && last && last.range && ui.band.classList.contains("is-joined") ? last.range[0] : null;
  });

  draggable(ui.view, () => app.view, ([a, b]) => { app.setView([a, b]); }, null, "view", () => full);

  // Like the slider under the plot: double click zooms a bar, the wheel over its lane moves it.
  const bar = (name, node, track, current, apply, scale, whole = false, bounds = () => full) => app.bindBar({
    name, node, track, current, apply, whole, min: MIN_LEN,
    scale: () => scale() || full,
    bounds,
  });
  const bars = {
    win: bar("win", ui.win, ui.line, () => pendingWindow || (last ? last.window : null), ([a, b], final, resize) => {
      pendingWindow = app.setTimeWindow([a, b], resize) || null;
    }, () => extent, true, () => app.dataRange),
    cmp: bar("cmp", ui.band, ui.line, () => {
      if (!last || !last.range) return null;
      const cur = choices[last.sport];
      return cur && cur.mode === "custom" ? cur.range : last.range;
    }, ([a, b], final) => {
      const c = custom(a, b);
      if (c) setChoice(last.sport, c, final);
    }, () => extent),
    // Double click: the whole range, each bar on its own (as under the plot).
    view: bar("view", ui.view, ui.viewLine, () => app.view, ([a, b]) => app.setView([a, b]), () => full, true, () => app.axisRange),
  };
  // Next to a bar in its lane as well.
  ui.viewLine.addEventListener("dblclick", (e) => { if (ready()) bars.view.double(e); });
  ui.line.addEventListener("dblclick", (e) => { if (ready()) bars.win.double(e); });
  const ready = () => Boolean(full && extent && last && !dragging);
  app.bindLaneWheel(ui.line, (e) => (!ready() ? null : ui.band.contains(e.target) ? bars.cmp : bars.win));
  app.bindLaneWheel(ui.viewLine, () => (ready() && app.view ? bars.view : null));

  // Live: at most once per frame, so the tiles follow the time window while it is dragged.
  let renderTimer = 0;
  function scheduleRender() {
    if (!Panel.isOpen("insights") || renderTimer) return;
    renderTimer = requestAnimationFrame(render);
  }

  // "i": what the comparisons mean (instead of text on the page). Click toggles; outside / Esc closes.
  const info = { btn: $("cmp-info-btn"), box: $("cmp-info") };
  function showInfo(open) {
    info.box.hidden = !open;
    info.btn.setAttribute("aria-expanded", String(open));
  }
  info.btn.addEventListener("click", () => showInfo(info.box.hidden));
  document.addEventListener("pointerdown", (e) => {
    if (!info.box.hidden && !info.box.contains(e.target) && e.target !== info.btn) showInfo(false);
  });
  info.box.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); showInfo(false); info.btn.focus(); } });
  info.btn.addEventListener("keydown", (e) => { if (e.key === "Escape" && !info.box.hidden) { e.stopPropagation(); showInfo(false); } });
  Panel.onClose("insights", () => { showInfo(false); clearHover(); });
  // The panel's width changes (dragged edge, window): month labels and pills follow.
  if (window.ResizeObserver) new ResizeObserver(() => { axisKey = ""; scheduleRender(); }).observe(ui.line);

  // The main chart shows the comparison too (header toggle "Vergleich"): same choice as here.
  app.useCompare({
    range: (input) => {
      if (!input) return null;
      const c = Trends.comparisonFor({ runs: input.runs, window: input.window, sport: input.sport, compare: choiceFor(input.sport), units: input.units });
      return c ? c.range : null;
    },
    setCustom: ([a, b], final) => {
      const c = custom(a, b);
      if (c) setChoice(app.sport, c, final);
    },
  });

  // Switch "Ziele" next to "Vergleich" and the same one under Analyse beside the chart: the goals'
  // lines here and in the main chart, all sports at once. Only there with an active goal.
  const goalsToggle = $("goals-toggle");
  const goalsButton = $("ana-goals");
  function renderGoalsToggle() {
    const { show: on, list } = Goals.state;
    const hidden = !list.some((g) => g.active) && !app.settings.goalWeight;
    const title = on ? "Ziele an: Ziellinien im Diagramm und in Entwicklung, für alle Sportarten. Klick: aus (Umschalt+O)" : "Ziele aus. Klick: Ziellinien im Diagramm und in Entwicklung zeigen (Umschalt+O)";
    goalsToggle.setAttribute("aria-checked", String(on));
    goalsButton.setAttribute("aria-pressed", String(on));
    for (const b of [goalsToggle, goalsButton]) { b.hidden = hidden; b.title = title; }
  }
  for (const b of [goalsToggle, goalsButton]) b.addEventListener("click", () => Goals.setShow(!Goals.state.show));
  Goals.onChange(() => { renderGoalsToggle(); scheduleRender(); });
  app.onChange(renderGoalsToggle);
  renderGoalsToggle();

  Panel.onOpen("insights", render);
  app.onView(scheduleRender);
  app.onChange(scheduleRender); // new data after a sync, other zones
  $("open-insights").addEventListener("click", () => Panel.toggle("insights"));
})();
