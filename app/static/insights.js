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
    years: $("cmp-years"),
  };
  const DAY = 864e5;
  const WEEK = 7 * DAY;
  const MIN_LEN = WEEK;
  const JUMP_TEXT = { qoq: "die letzten 3 Monate", mom: "den letzten Monat", wow: "die letzten 7 Tage" };
  const MODES = ["auto", "base", "prev", "yoy", "qoq", "mom", "wow", "custom"];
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
      case "min": return [n0.format(v), "min"];
      case "num2": return [n2.format(v), f.unit || ""];
      case "num1": return [n1.format(v), f.unit || ""];
      case "num0": return [n0.format(v), f.unit || ""];
      default: return [n0.format(v), f.unit || UNITS[f.key] || ""];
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
      case "num1": return `${sign}${n1.format(abs)}${f.unit ? ` ${f.unit}` : ""}`;
      default: {
        const [v, unit] = show(f, abs, info);
        return `${sign}${v}${unit ? ` ${unit}` : ""}`;
      }
    }
  }

  // Sparkline: higher always means better (pace-like figures are flipped). Weeks without a value
  // (no activity in that HR band, no VO2max) are bridged; sums are 0 there, not missing.
  // prev: the comparison in the same bins, drawn underneath (same scale, so heights compare).
  function sparkline(values, flip, prev) {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 100 44");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("class", "tile__spark");
    svg.setAttribute("aria-hidden", "true");
    const nums = values.concat(prev || []).filter((v) => v != null);
    let lo = Math.min(...nums);
    let hi = Math.max(...nums);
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
    if (prev) {
      cls = "spark__prev";
      draw(prev);
      cls = "";
    }
    draw(values);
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

  function updateTile(f, info, cmp) {
    const t = tileFor(f.key);
    t.fig = f;
    const label = f.format === "metric" ? `${info.metric} ${f.label}` : f.label;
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

    const sigOf = (list) => (list ? list.map((v) => (v == null ? "-" : v.toFixed(3))).join(",") : "");
    const ssig = f.spark ? `${sigOf(f.spark)}|${sigOf(f.prevSpark)}` : "";
    if (ssig !== t.sparkSig) {
      t.sparkSig = ssig;
      const next = f.spark ? sparkline(f.spark, f.better === "down", f.prevSpark) : null;
      if (t.spark && next) t.spark.replaceWith(next);
      else if (t.spark) t.spark.remove();
      else if (next) t.root.append(next);
      t.spark = next;
    }
    return t.root;
  }

  // ---------------- intensity card: Garmin's zone time in three levels ----------------

  const LEVEL_NAMES = { easy: "locker", mid: "mittel", hard: "hart" };
  const card = (() => {
    const root = el("div", "intensity");
    const legend = el("div", "intensity__legend");
    const items = {};
    for (const lv of Trends.LEVELS) {
      const item = el("span", `intensity__item lv-${lv}`);
      const name = el("span", "intensity__name", LEVEL_NAMES[lv]);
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
      const segs = Trends.LEVELS.map((lv) => { const sgm = el("span", `lv-${lv}`); bar.append(sgm); return sgm; });
      const empty = el("span", "intensity__empty", "kein Vergleich");
      bar.append(empty);
      r.append(name, bar);
      rows.append(r);
      return { root: r, name, bar, segs, empty };
    };
    const win = row("Fenster");
    const cmp = row("Vergleich");
    const note = el("p", "intensity__note line");
    const hide = hideButton(() => toggleHidden(CARD_KEY));
    const head = el("div", "intensity__head");
    head.append(legend, hide);
    root.append(head, weeks, rows, note);
    return { root, items, weeks, win, cmp, note, hide, weeksSig: "" };
  })();

  const pctText = (v) => `${n0.format(v)} %`;

  function setBar(row, shares, label) {
    setText(row.name, label);
    row.bar.classList.toggle("is-empty", !shares);
    Trends.LEVELS.forEach((lv, i) => {
      const w = shares ? `${shares[lv]}%` : "0%";
      if (row.segs[i].style.width !== w) row.segs[i].style.width = w;
    });
    const title = shares ? Trends.LEVELS.map((lv) => `${LEVEL_NAMES[lv]} ${pctText(shares[lv])}`).join(" · ") : "";
    if (row.bar.title !== title) row.bar.title = title;
  }

  function updateCard(data, cmp, info, res) {
    const cur = data.current;
    for (const lv of Trends.LEVELS) setText(card.items[lv], cur ? pctText(cur[lv]) : "–");
    // Weeks: one 100 % column per bin, easy at the bottom (like the HR scale: hard on top).
    const sig = data.bins.map((b) => (b ? `${b.easy.toFixed(1)}/${b.mid.toFixed(1)}` : "-")).join(",");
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
        t.textContent = Trends.LEVELS.map((lv) => `${LEVEL_NAMES[lv]} ${pctText(b[lv])}`).join(" · ");
        g.append(t);
        let y = 100;
        for (const lv of Trends.LEVELS) {
          const h = b[lv];
          y -= h;
          const r = document.createElementNS(SVG, "rect");
          r.setAttribute("class", `lv-${lv}`);
          r.setAttribute("x", String(i * 10 + 1));
          r.setAttribute("y", String(y));
          r.setAttribute("width", "8");
          r.setAttribute("height", String(h));
          g.append(r);
        }
        kids.push(g);
      });
      card.weeks.replaceChildren(...kids);
      card.weeks.setAttribute("aria-label", `Intensität je ${data.bins.length > 1 && res.weeks / data.bins.length > 1.5 ? "Zeitabschnitt" : "Woche"} im Fenster`);
    }
    setBar(card.win, cur, "Fenster");
    setBar(card.cmp, data.previous, cmp ? cmp.short : "Vergleich");
    // Note line (always there, so the height never changes).
    const missing = res.count - data.withZones;
    let note = "Zeit je Garmin-HF-Zone, Wochen im Fenster";
    if (!res.count) note = "Keine Aktivitäten im Fenster";
    else if (!data.withZones) note = `Keine Zonenzeiten im Fenster (${res.count} ${res.count === 1 ? info.one : info.many} ohne)`;
    else if (missing > 0) note = `Zonen in ${data.withZones} von ${res.count} ${info.many}`;
    setText(card.note, note);
    if (card.note.title !== note) card.note.title = note;
  }

  const HIDDEN_TEXT = {
    "own-zones": "Ausgeblendet: Du nutzt eigene Zonen (max. HF). Garmins Zeit je Zone beruht auf Garmins Zonen und würde dazu nicht passen. Mit „Zonen von Garmin“ in den Einstellungen erscheint sie.",
    "no-data": "Garmin liefert für diese Sportart keine Zeit je HF-Zone (bei älteren Uhren, ohne Pulsmessung oder vor dem Neu-Sync).",
  };

  // Sections (favourites first, figures moved there, not shown twice); rebuilt only when
  // the set of sections or figures changes, otherwise the tiles update in place.
  let layoutKey = "";

  function sections(groups, intensity) {
    const all = new Map(groups.flatMap((g) => g.figures.map((f) => [f.key, f])));
    const favs = favorites.map((k) => all.get(k)).filter(Boolean);
    const out = favs.length ? [{ key: "favorites", title: "Favoriten", figures: favs }] : [];
    const cardShown = !!intensity && !intensity.hidden;
    const cardHidden = cardShown && hiddenKeys.includes(CARD_KEY);
    const placed = (f) => favorites.includes(f.key) || hiddenKeys.includes(f.key);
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
    const secs = sections(groups, res.intensity);
    const key = secs.map((g) => `${g.key}:${g.note || ""}:${g.card ? 1 : 0}:${g.figures.map((f) => f.key).join(",")}`).join("|");
    if (key !== layoutKey) {
      layoutKey = key;
      ui.groups.replaceChildren(...secs.map((g) => {
        const extra = g.key === "favorites" ? " tiles-favorites" : g.key === "hidden" ? " tiles-hidden" : "";
        const sec = el("section", `dialog__section${extra}`);
        sec.append(el("h3", null, g.title));
        if (g.key === "hidden") sec.append(el("p", "setting__hint", "Mit dem Auge wieder einblenden."));
        if (g.note) {
          sec.append(el("p", "setting__hint", HIDDEN_TEXT[g.note]));
          if (!g.figures.length) return sec;
        }
        if (g.card) sec.append(card.root);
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
    for (const g of secs) for (const f of g.figures) updateTile(f, info, cmp);
    if (res.intensity && !res.intensity.hidden) {
      updateCard(res.intensity, cmp, info, res);
      setHidden(card.hide, hiddenKeys.includes(CARD_KEY), "Intensitätskarte");
    }
  }

  function render() {
    renderTimer = 0;
    if (!Panel.isOpen("insights")) return;
    const input = app.trendInput();
    if (!input) {
      setText(ui.sport, "");
      setRanges("Vergleich: –", "Noch keine Daten", "");
      ui.groups.replaceChildren();
      layoutKey = "";
      return;
    }
    const { info } = input;
    const res = Trends.compute({ runs: input.runs, window: input.window, zones: input.zones, sport: input.sport, inverse: info.inverse, compare: choiceFor(input.sport), garminZones: input.garminZones !== false, units: input.units });
    const cmp = res.comparison;
    renderTimeline(input, res);
    setText(ui.sport, info.label);
    const weeks = Math.round(res.weeks);
    const d = app.formatDate;
    const [cmpLine, ...why] = compareLines(res, info);
    const win = `Zeitfenster: ${d(res.current[0])} – ${d(res.current[1])}`;
    setRanges(cmpLine.replace(/ · .*/, ""), win, [
      `${win} · ${weeks} ${weeks === 1 ? "Woche" : "Wochen"} · ${res.count} ${res.count === 1 ? info.one : info.many}`,
      cmpLine, ...why,
    ].join("\n"));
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
  const dayMonth = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit" });

  function binText([a, b]) {
    const last = b - DAY / 2;
    return dayMonth.format(a) === dayMonth.format(last) ? dayMonth.format(a) : `${dayMonth.format(a)}–${dayMonth.format(last)}`;
  }

  function showHover(i) {
    if (!hoverCtx || !hoverCtx.bins[i]) return;
    hoverIndex = i;
    const { info, cmp, bins } = hoverCtx;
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
        t.dotPrev = el("span", "spark-dot spark-dot--prev");
        t.dot = el("span", "spark-dot");
        t.root.append(t.cursor, t.dotPrev, t.dot);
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
      const pv = f.prevSpark ? f.prevSpark[i] : null;
      t.dotPrev.hidden = pv == null;
      if (pv != null) {
        t.dotPrev.style.left = `${left}px`;
        t.dotPrev.style.top = `${y0 + (t.spark.sparkY(pv) / 44) * sr.height}px`;
      }
      // Value of the bin; a sum compares with the comparison's share per bin.
      t.value.dataset.sig = "";
      if (v == null) t.value.replaceChildren(el("span", "tile__none", "keine Daten"));
      else {
        const [sv1, unit] = show(f, v, info);
        t.value.replaceChildren(sv1, ...(unit ? [" ", el("span", "tile__unit", unit)] : []));
      }
      // Against the comparison's same bin (its line); without one, against the whole comparison
      // (a sum: its share per bin).
      const binRef = Boolean(f.prevSpark);
      const ref = binRef ? pv : f.prev == null ? null : f.sum ? f.prev / n : f.prev;
      let first = binRef && v != null ? `${short}: keine Daten` : "kein Vergleich";
      let cls = "is-neutral";
      if (v != null && ref != null) {
        const c = Trends.change({ value: v, prev: ref, better: f.better, level: false });
        const text = changeText(f, c, info);
        const up = f.format === "metric" && info.inverse ? c.diff < 0 : c.diff > 0;
        first = `${text === "unverändert" ? "=" : up ? "▲" : "▼"} ${text}`;
        if (text !== "unverändert") cls = c.good === true ? "is-good" : c.good === false ? "is-bad" : "is-neutral";
      }
      const refText = ref == null ? "" : ` · ${short}${f.sum && !binRef ? " Ø" : ""} ${show(f, ref, info)[0]}`;
      t.delta.dataset.sig = "";
      t.delta.className = `tile__delta ${cls}`;
      t.delta.replaceChildren(el(ref != null && v != null ? "b" : "span", "line", first), el("span", "line", `${binText(bins[i])}${refText}`));
      t.delta.title = binRef && f.prevBins ? `${binText(bins[i])} gegen ${short} ${binText(f.prevBins[i])}` : "";
    }
    // Intensity: the same column stands out.
    const cols = card.weeks.children;
    for (let k = 0; k < cols.length; k++) cols[k].classList.toggle("is-faded", k !== i);
  }

  function clearHover() {
    if (hoverIndex == null) return;
    hoverIndex = null;
    for (const t of tiles.values()) {
      t.root.classList.remove("is-hover", "is-dim");
      if (t.cursor) { t.cursor.remove(); t.dot.remove(); t.dotPrev.remove(); t.cursor = null; t.dot = null; t.dotPrev = null; }
    }
    for (const c of card.weeks.children) c.classList.remove("is-faded");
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
  ui.groups.addEventListener("pointerleave", clearHover);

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

  // One line: comparison and window dates (fixed, single lines); the details are in the tooltip.
  function setRanges(cmpText, winText, title) {
    setText(ui.cmpText, cmpText);
    setText(ui.winText, winText);
    if (ui.compare.title !== title) ui.compare.title = title;
  }

  // What is compared · how it was chosen · why / notes (the first line is shown, all in the tooltip).
  function compareLines(res, info) {
    const cmp = res.comparison;
    const d = app.formatDate;
    if (!cmp) {
      return res.weeks > 52
        ? ["Vergleich: keiner (Fenster über 1 Jahr)", "Davor zu wenig Daten", "Fenster kürzen oder Zeitraum ziehen"]
        : [`Vergleich: keiner (unter 3 ${info.many})`, `Davor/Vorjahr unter 3 ${info.many}`, "Oben lässt sich ein Zeitraum wählen"];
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
      const m = chip.dataset.mode;
      chip.setAttribute("aria-pressed", String(m === mode));
      // Custom only while a dragged range is active; its place stays, so nothing moves.
      if (m === "custom") chip.classList.toggle("is-off", mode !== "custom");
      // Vorquartal/-monat/-woche only where they don't overlap the window (greyed, not removed).
      if (Trends.EARLIER[m]) {
        // A time unit switched off in the settings: its comparison is gone everywhere.
        chip.hidden = input.units ? input.units[Trends.KIND_UNIT[m]] === false : false;
        // Too long a window: still selectable, the click jumps to the latest period (see click).
        const off = !Trends.earlierAvailable(m, res.current[0], res.current[1]);
        chip.classList.toggle("is-jump", off);
        const tip = off ? `${Trends.EARLIER[m].label} – Klick: Zeitfenster auf ${JUMP_TEXT[m]} bis heute` : Trends.EARLIER[m].label;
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
    if (!chip || !last || chip.dataset.mode === "custom") return; // custom is set by dragging the band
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
  function draggable(node, current, apply, onStart) {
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
      if (onStart) onStart(dragging);
      ui.line.classList.add("is-dragging");
      let pending = null;
      const move = (ev) => {
        const dt = (ev.clientX - start.x) * start.perPx;
        let [a, b] = start.range;
        if (dragging === "a") a = Math.min(a + dt, b - MIN_LEN);
        else if (dragging === "b") b = Math.max(b + dt, a + MIN_LEN);
        else { a += dt; b += dt; }
        pending = [a, b];
        apply(pending, false, dragging !== "move", dragging);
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
  Panel.onClose("insights", () => showInfo(false));

  Panel.onOpen("insights", render);
  app.onView(scheduleRender);
  app.onChange(scheduleRender); // new data after a sync, other zones
  $("open-insights").addEventListener("click", () => Panel.toggle("insights"));
})();
