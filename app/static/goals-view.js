// Tab "Ziele": the goals as cards (gap to the prediction, traffic light, chart up to race day), the
// questions that lead to a new one, and the form behind "Bearbeiten". Maths and storage: goals.js.
(function () {
  "use strict";

  const app = window.LaufApp;
  const G = window.Goals;
  const P = window.Prognose;
  const body = document.getElementById("goals-body");
  const title = document.getElementById("goals-title");
  const add = document.getElementById("goals-add");
  if (!app || !G || !P || !body || !window.echarts) return;

  const SPORT_NAMES = { tri: "Triathlon", run: "Laufen", bike: "Rad", swim: "Schwimmen", weight: "Gewicht" };
  const PART_NAMES = { swim: "Schwimmen", t1: "T1", bike: "Rad", t2: "T2", run: "Laufen", change: "Wechsel" };
  const LIGHTS = {
    good: ["Auf Kurs", "Hält dein Trend, erreichst du das Ziel bis zum Wettkampftag."],
    close: ["Knapp", "Der Trend reicht noch nicht ganz, das Ziel liegt aber in der Prognose-Spanne."],
    bad: ["Außer Reichweite", "Das Ziel liegt außerhalb der Prognose-Spanne am Wettkampftag."],
    unsure: ["Zu wenig Daten", "Der Trend reicht für das Ziel, aber lange Einheiten fehlen noch. Grün gibt es, wenn du sie im Training hattest."],
    past: ["Vorbei", "Der Wettkampftag liegt in der Vergangenheit."],
  };
  const WEIGHT_LIGHTS = {
    good: ["Auf Kurs", "Hält dein Trend, erreichst du das Zielgewicht bis zum Termin."],
    close: ["Knapp", "Der Trend endet höchstens 1,5 % neben dem Zielgewicht."],
    bad: ["Außer Reichweite", "Der Trend endet mehr als 1,5 % neben dem Zielgewicht."],
    past: ["Vorbei", "Der Termin liegt in der Vergangenheit."],
  };
  const ICONS = {
    trash: ["M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.9 12.5h9.2L17.5 7M10.3 10.5v5.5M13.7 10.5v5.5"],
    locked: ["M6.5 11h11a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 18.5v-6A1.5 1.5 0 0 1 6.5 11z", "M8 11V8a4 4 0 0 1 8 0v3"],
    open: ["M6.5 11h11a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 18.5v-6A1.5 1.5 0 0 1 6.5 11z", "M8 11V8a4 4 0 0 1 7.6-1.7"],
  };
  const num2 = (v) => String(+v.toFixed(3)).replace(".", ",");
  const DAY = 864e5;

  // draft: the goal in the making; step: its question (1..5), "edit" for the form; null: the cards.
  let draft = null;
  let step = null;
  let asking = null; // id of the goal whose deletion is being confirmed
  const charts = new Map(); // goal id -> echarts instance

  // ---------------- small helpers ----------------

  function el(tag, cls, ...kids) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    node.append(...kids.filter((k) => k != null && k !== false));
    return node;
  }

  function button(text, cls, onClick) {
    const b = el("button", `button${cls ? ` ${cls}` : ""}`, text);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    for (const d of ICONS[name]) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
    return svg;
  }

  function sportIcon(sport) {
    const svg = document.querySelector(`#sports [data-sport="${sport === "weight" ? "body" : sport}"] svg`);
    return svg ? svg.cloneNode(true) : "";
  }

  const germanDate = (date) => new Date(`${date}T12:00:00`).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const isWeight = (g) => g.sport === "weight"; // {id, sport, name, date, kg, active}, see goals.js
  const nameOf = (g) => g.name || (isWeight(g) ? "Zielgewicht" : G.distanceText(g));
  const weightGoal = () => G.weightGoal(G.state, app.settings.goalWeight);
  // Prediction times to the minute for long races: seconds would promise too much.
  const rough = (s) => (s >= 3600 ? G.clock(Math.round(s / 60) * 60).replace(/:00$/, "") : G.clock(s));

  function daysText(days) {
    return days === 0 ? "heute" : days === 1 ? "morgen" : `noch ${days} Tage`;
  }

  function dataOf(g) {
    const input = app.prognoseInput();
    if (!input) return null;
    return G.predictions(input, draft).events[G.goalEvent(g).key] || null;
  }

  function lamp(light, weight = false) {
    const [text, tip] = weight && WEIGHT_LIGHTS[light] ? WEIGHT_LIGHTS[light] : LIGHTS[light];
    const node = el("span", `goal__lamp is-${light}`, text);
    node.title = tip;
    return node;
  }

  // ---------------- cards ----------------

  // The kilograms of an active weight goal go to settings.goalWeight, where "Gewicht und Pace"
  // reads them; switched off they wait in the goal.
  function save(g) {
    if (!isWeight(g)) { G.save(g); return; }
    G.setWeight({ name: g.name, date: g.date, off: g.active ? null : g.kg });
    app.saveSettings({ goalWeight: g.active ? g.kg : null });
  }

  function remove(g) {
    if (!isWeight(g)) { G.remove(g.id); return; }
    G.setWeight(null);
    app.saveSettings({ goalWeight: null });
  }

  function footer(g) {
    if (asking === g.id) {
      const yes = button("Löschen", "button--danger", () => { asking = null; remove(g); });
      const no = button("Abbrechen", "", () => { asking = null; render(); });
      const row = el("div", "goal__foot is-asking", el("span", "goal__ask", "Ziel wirklich löschen?"), no, yes);
      row.setAttribute("role", "alertdialog");
      row.setAttribute("aria-label", `${nameOf(g)} löschen?`);
      row.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); asking = null; render(); } });
      return row;
    }
    const box = el("input");
    box.type = "checkbox";
    box.setAttribute("role", "switch");
    box.checked = g.active;
    box.addEventListener("change", () => save(Object.assign({}, g, { active: box.checked })));
    const sw = el("label", "switch", box, el("span", "switch__track"), el("span", null, g.active ? "Aktiv" : "Deaktiviert"));
    const del = button("", "goal__del", () => { asking = g.id; render(); const n = body.querySelector(".is-asking button"); if (n) n.focus(); });
    del.append(icon("trash"));
    del.title = "Ziel löschen";
    del.setAttribute("aria-label", `${nameOf(g)} löschen`);
    return el("div", "goal__foot", sw, el("span", "goal__gap-fill"), del, button("Bearbeiten", "", () => edit(g)));
  }

  function card(g) {
    const root = el("article", `goal${g.active ? "" : " is-off"}`);
    root.dataset.id = g.id;
    const weight = isWeight(g);
    const what = [g.name ? (weight ? "Zielgewicht" : G.distanceText(g)) : null, g.date ? germanDate(g.date) : "ohne Datum"].filter(Boolean).join(" · ");
    if (!g.active) {
      root.append(
        el("div", "goal__row", el("h3", null, nameOf(g)), el("span", "goal__side", what)),
        el("div", "goal__row", el("span", "goal__time", weight ? G.kgText(g.kg) : G.clock(g.target))),
        footer(g),
      );
      return root;
    }
    if (weight) { weightCard(root, g, what); return root; }
    const data = dataOf(g);
    const st = G.status(g, data, Date.now());
    root.append(el("div", "goal__row", el("h3", null, nameOf(g)), st.light ? lamp(st.light) : ""));

    const now = el("span", "goal__now");
    if (st.light === "past") now.append(st.result ? `Ergebnis ${G.clock(st.result)}` : "Kein Ergebnis gefunden", ...(st.result ? [el("br"), G.gapText(st.result - g.target, g.target).replace("fehlen", "langsamer").replace("Puffer", "schneller")] : []));
    else if (st.today != null) now.append(`Prognose heute ${rough(st.today)}`, el("br"), G.gapText(st.gap, g.target));
    else now.append("Noch keine Prognose:", el("br"), "zu wenig Einheiten in den letzten Wochen");
    const side = el("span", "goal__side", what);
    if (st.days != null && st.days >= 0) side.append(el("br"), el("b", null, daysText(st.days)));
    if (g.sport !== "tri" && !g.date) side.append(el("br"), "Zieltempo ", el("b", null, G.paceText(g.sport, g.km, g.target)));
    root.append(el("div", "goal__row", el("span", "goal__time", G.clock(g.target)), now, side));
    if (st.light === "past") { root.append(footer(g)); return root; }

    if (st.parts) {
      const sum = st.parts.reduce((s, p) => s + Math.max(0, p.gap), 0);
      const bars = el("div", "goal__bars");
      for (const p of st.parts) {
        if (p.key === "change" && Math.abs(p.gap) < 30) continue;
        const fill = el("b");
        fill.style.width = `${sum ? (Math.max(0, p.gap) / sum) * 100 : 0}%`;
        const bar = el("span", "goal__bar", fill);
        bar.dataset.part = p.key;
        const row = [el("span", null, PART_NAMES[p.key]), bar, el("span", null, G.gapText(p.gap, g.target))];
        row[0].title = `heute ${G.clock(p.today)}, Ziel ${G.clock(p.target)}`;
        bars.append(...row);
      }
      root.append(el("p", "goal__note", "So verteilt sich die Lücke"), bars);
    }
    if (st.race) {
      const box = el("div", "goal__chart");
      box.setAttribute("role", "img");
      box.setAttribute("aria-label", `Prognose der letzten Monate und Trend bis ${germanDate(g.date)}, Ziel ${G.clock(g.target)}`);
      root.append(box);
      root.append(el("p", "goal__note", raceText(g, st)));
    }
    if (st.support) root.append(el("p", "goal__note", P.supportText(st.support)));
    const course = G.courseText(g);
    if (course) root.append(el("p", "goal__note", `Strecke: ${course}`));
    else if (g.sport !== "swim" && st.today != null) root.append(el("p", "goal__note", `Gerechnet für eine flache Strecke${g.sport === "bike" ? "" : " bei kühlem Wetter"}. Höhenmeter${g.sport === "bike" ? "" : " und Temperatur"} trägst du unter „Bearbeiten“ ein.`));
    if (st.lever) root.append(el("p", "goal__note", "Größter Hebel: ", el("b", null, PART_NAMES[st.lever])));
    root.append(footer(g));
    return root;
  }

  function weightCard(root, g, what) {
    const st = G.weightStatus(g, app.weightTrend, Date.now());
    root.append(el("div", "goal__row", el("h3", null, nameOf(g)), st.light ? lamp(st.light, true) : ""));
    const side = el("span", "goal__side", what);
    if (st.days != null && st.days >= 0) side.append(el("br"), el("b", null, daysText(st.days)));
    root.append(el("div", "goal__row", el("span", "goal__time", G.kgText(g.kg)), el("span", "goal__now", ...weightNow(st)), side));
    if (st.race) {
      const box = el("div", "goal__chart");
      box.setAttribute("role", "img");
      box.setAttribute("aria-label", `Gewicht der letzten Monate und Trend bis ${germanDate(g.date)}, Ziel ${G.kgText(g.kg)}`);
      root.append(box, el("p", "goal__note", weightRaceText(st)));
    }
    root.append(footer(g));
  }

  function weightNow(st) {
    if (st.today != null) return [`Heute ${G.kgText(st.today)}`, el("br"), G.weightGapText(st.gap)];
    if (st.at != null) return ["Letzte Messung", el("br"), germanDate(new Date(st.at).toISOString().slice(0, 10))];
    return ["Noch kein Gewicht:", el("br"), "Quelle unter Einstellungen → Körperdaten"];
  }

  function weightRaceText(st) {
    if (st.race.slope == null) return "Für einen Trend fehlen noch Messungen, gerechnet ist mit dem Stand von heute.";
    return `Hält dein Trend der letzten 6 Wochen, landest du bei etwa ${G.kgText(st.race.real)}.`;
  }

  function raceText(g, st) {
    if (st.race.slope == null) return "Für einen Trend fehlen noch Wochen mit Prognose, gerechnet ist mit dem Stand von heute.";
    return `Hält dein Trend der letzten 12 Wochen, landest du bei etwa ${rough(st.race.real * 60)} (${rough(st.race.opt * 60)} bis ${rough(st.race.pess * 60)}).`;
  }

  // Last 26 weeks, today, then the trend with its band to race day.
  function drawChart(g) {
    const box = body.querySelector(`.goal[data-id="${g.id}"] .goal__chart`);
    const weight = isWeight(g);
    const data = weight ? { points: (app.weightTrend || []).map(([t, kg]) => ({ t, real: kg })) } : dataOf(g);
    if (!box || !data) return;
    const now = Date.now();
    const st = weight ? G.weightStatus(g, app.weightTrend, now) : G.status(g, data, now);
    const last = P.valueAt(data.points, now);
    const target = weight ? g.kg : g.target / 60;
    if (!st.race || !last) return;
    const { token, axisDate, goalLines } = window.PrognoseView;
    const chart = echarts.init(box, null, { renderer: "canvas" });
    charts.set(g.id, chart);
    const day = G.raceTime(g.date);
    const from = now - 182 * DAY;
    const pts = data.points.filter((p) => p.t >= from && p.t <= now);
    const color = token(`--sport-${g.sport === "tri" ? "run" : weight ? "body" : g.sport}`);
    const muted = token("--text-muted");
    const grid = token("--grid");
    const band = pts.filter((p) => p.opt).map((p) => [p.t, p.opt, p.pess]);
    if (last.opt) band.push([day, st.race.opt, st.race.pess]);
    const vals = pts.map((p) => p.real).concat(band.flatMap((b) => [b[1], b[2]]), target, st.race.real);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const pad = Math.max(hi - lo, hi * 0.02) * 0.1;
    const line = { type: "line", symbol: "none", silent: true };
    chart.setOption({
      animation: false,
      grid: { left: 48, right: 8, top: 8, bottom: 22 },
      xAxis: { type: "time", min: from, max: Math.max(day, now + 7 * DAY) + 2 * DAY, axisLine: { lineStyle: { color: grid } }, axisLabel: { color: muted, fontSize: 10, hideOverlap: true, formatter: axisDate }, splitLine: { show: false } },
      yAxis: { type: "value", inverse: !weight, min: lo - pad, max: hi + pad, splitNumber: 3, axisLabel: { color: muted, fontSize: 10, showMinLabel: false, showMaxLabel: false, formatter: weight ? (v) => String(+v.toFixed(1)).replace(".", ",") : (v) => { const s = G.clock(v * 60); return v >= 60 ? s.replace(/:\d\d$/, "") : s; } }, splitLine: { lineStyle: { color: grid, opacity: 0.6 } } },
      series: [
        Object.assign({ data: band.map((b) => [b[0], b[1]]), stack: "band", lineStyle: { opacity: 0 }, z: 1 }, line),
        Object.assign({ data: band.map((b) => [b[0], b[2] - b[1]]), stack: "band", lineStyle: { opacity: 0 }, areaStyle: { color, opacity: 0.16 }, z: 1 }, line),
        Object.assign({ data: pts.map((p) => [p.t, p.real]), lineStyle: { color, width: 2 }, z: 3 }, line),
        Object.assign({ data: [[now, last.real], [day, st.race.real]], lineStyle: { color, width: 2, type: [5, 5] }, z: 3 }, line),
        goalLines([weight ? Object.assign({}, g, { target: target * 60, label: `Ziel ${G.kgText(target)}` }) : g]),
      ],
    });
  }

  function dropCharts() {
    for (const c of charts.values()) c.dispose();
    charts.clear();
  }

  function renderCards() {
    const list = G.state.list.concat(weightGoal() || []);
    const active = G.sorted(list.filter((g) => g.active), today());
    const off = list.filter((g) => !g.active);
    title.textContent = "Ziele";
    add.hidden = !list.length;
    add.textContent = active.length ? "Ziel hinzufügen +" : "Ziel setzen";
    add.disabled = G.state.list.length >= G.MAX_GOALS;
    add.title = add.disabled ? `Höchstens ${G.MAX_GOALS} Ziele` : "";
    if (!list.length) {
      const mark = document.querySelector("#open-goals svg").cloneNode(true);
      body.replaceChildren(el("div", "goal goal--empty", mark, el("h3", null, "Wo willst du hin?"),
        el("p", "goals__sub", "Ein paar kurze Fragen, dann siehst du, wie weit du noch weg bist und ob du auf Kurs liegst."),
        button("Ziel setzen", "button--primary", start)));
      return;
    }
    body.replaceChildren(...active.map(card), ...(off.length ? [el("h3", "goals__off", "Deaktiviert"), ...off.map(card)] : []));
    for (const g of active) drawChart(g);
  }

  // ---------------- questions ----------------

  function start() {
    draft = { id: G.newId(G.state.list), name: "", event: "t703", sport: "tri", legs: P.EVENTS.find((e) => e.key === "t703").legs.slice(), date: null, target: null, parts: null, locks: ["t1", "t2"], active: true, picked: false };
    if (["run", "bike", "swim"].includes(app.sport)) pickSport(app.sport);
    go(1);
  }

  function edit(g) {
    draft = JSON.parse(JSON.stringify(g));
    draft.picked = true;
    go("edit");
  }

  function go(to) {
    step = to;
    render();
    document.querySelector("#panel .panel__inner").scrollTop = 0;
    const q = body.querySelector(".goals__q");
    if (q) q.focus({ preventScroll: true });
  }

  function stop() {
    draft = null;
    step = null;
    render();
  }

  // Another distance: target and split start again from its prediction.
  function pickEvent(key) {
    const ev = G.eventOf(key);
    draft.event = key;
    if (ev) {
      if (ev.legs) draft.legs = ev.legs.slice();
      else draft.km = ev.km;
    }
    draft.target = null;
    draft.parts = null;
    draft.picked = false;
  }

  function pickSport(sport) {
    draft.sport = sport;
    delete draft.course;
    if (sport === "weight") {
      // There is one target weight: an existing one is changed, not joined by a second.
      const old = weightGoal();
      draft.name = old ? old.name : draft.name;
      draft.date = old ? old.date : draft.date;
      draft.kg = old ? old.kg : null;
      return;
    }
    const first = { tri: "t703", run: "10k", bike: "b100", swim: "s2000" }[sport];
    delete draft.legs;
    delete draft.km;
    pickEvent(first);
  }

  const point = () => { const d = dataOf(draft); return d ? P.valueAt(d.points, Date.now()) : null; };

  // Target and split exist from question 3 on.
  function ensureTarget() {
    if (draft.target != null) return;
    const p = point();
    const tip = G.suggestions(dataOf(draft) && dataOf(draft).points, Date.now(), draft.date);
    draft.target = tip ? tip.real : roundTime(G.startTime(draft, p));
    if (draft.sport === "tri") draft.parts = G.setTotal(G.startParts(draft.legs, p), ["t1", "t2"], draft.target);
    if (draft.parts) draft.target = G.sumParts(draft.parts);
  }

  const stepOf = (s) => (s < 3600 ? 5 : s < 3 * 3600 ? 30 : 60);
  const roundTime = (s) => Math.round(s / stepOf(s)) * stepOf(s);

  function setTarget(seconds) {
    if (draft.sport === "tri") {
      draft.parts = G.setTotal(draft.parts, draft.locks, seconds);
      draft.target = G.sumParts(draft.parts);
    } else {
      draft.target = Math.max(60, Math.round(seconds));
    }
  }

  // Slider from slow (left) to fast (right) with a mark at today's prediction. opts: {label, get,
  // set, mark, base, sport, step, range: [slow, fast], text}. Returns {root, sync}.
  function slider(o) {
    const input = el("input", "goal-slider__input");
    input.type = "range";
    input.setAttribute("aria-label", o.label);
    const mark = el("i", "goal-slider__mark");
    const root = el("div", "goal-slider", input, mark);
    if (o.sport) root.dataset.part = o.sport;
    // Range around the value it opened with and today's prediction; a time typed outside widens it.
    const base = o.mark || o.base;
    const grid = o.step || stepOf(base);
    const text = o.text || G.clock;
    let slow = Math.ceil((base * (o.range ? o.range[0] : 1.2)) / grid) * grid;
    let fast = Math.floor((base * (o.range ? o.range[1] : 0.75)) / grid) * grid;
    const sync = () => {
      const v = o.get();
      slow = Math.max(slow, Math.ceil(v / grid) * grid);
      fast = Math.max(0, Math.min(fast, Math.floor(v / grid) * grid));
      input.min = "0";
      input.max = String(slow - fast);
      input.step = String(grid);
      input.value = String(slow - v);
      const pct = (x) => ((slow - x) / (slow - fast)) * 100;
      root.style.setProperty("--at", String(pct(slow - Number(input.value)) / 100));
      mark.hidden = !(o.mark && o.mark <= slow && o.mark >= fast);
      if (!mark.hidden) { root.style.setProperty("--mark", String(pct(o.mark) / 100)); mark.title = `Heute ${text(o.mark)}`; }
      input.setAttribute("aria-valuetext", text(v));
    };
    input.addEventListener("input", () => o.set(slow - Number(input.value)));
    sync();
    return { root, sync, ends: () => [slow, fast] };
  }

  // Text field for a time or a pace: applied on Enter or when it loses focus, back to the old
  // text when it makes no sense.
  function field(o) {
    const input = el("input", `input goal-field${o.cls ? ` ${o.cls}` : ""}`);
    input.type = "text";
    input.inputMode = "text";
    input.autocomplete = "off";
    input.setAttribute("aria-label", o.label);
    if (o.title) input.title = o.title;
    const sync = () => { if (document.activeElement !== input || !input.dataset.edited) input.value = o.text(); input.removeAttribute("aria-invalid"); };
    const apply = () => {
      if (!input.dataset.edited) return;
      delete input.dataset.edited;
      const v = o.parse(input.value);
      if (v != null) o.set(v);
      input.value = o.text();
      input.removeAttribute("aria-invalid");
    };
    input.addEventListener("input", () => {
      input.dataset.edited = "1";
      input.setAttribute("aria-invalid", String(o.parse(input.value) == null));
    });
    input.addEventListener("blur", apply);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); apply(); input.select(); }
      else if (e.key === "Escape" && input.dataset.edited) { e.stopPropagation(); delete input.dataset.edited; sync(); }
    });
    sync();
    return { root: input, sync };
  }

  // Target time: big field, slider, distance to today. onChange: other controls follow.
  function targetBox(onChange) {
    const p = point();
    const now = p ? Math.round(p.real * 60) : null;
    const set = (v) => { setTarget(v); onChange(); };
    const time = field({ label: "Zielzeit", cls: "goal-field--big", title: "Zeit eintippen, z. B. 5:40:00", text: () => G.clock(draft.target), parse: (t) => { const v = G.parseClock(t, draft.target); return v >= 60 ? v : null; }, set });
    const diff = el("span", "goal__side");
    const sl = slider({ label: "Zielzeit", get: () => draft.target, set, mark: now, base: G.startTime(draft, p) });
    const ends = el("div", "goal__row goal__note", el("span"), el("span", "goal__side"));
    const hint = el("p", "goal__note", p
      ? `Strich: deine Prognose heute, ${rough(now)}${p.opt ? ` (${rough(p.opt * 60)} bis ${rough(p.pess * 60)})` : ""}`
      : "Für diese Distanz gibt es noch keine Prognose, zu wenig Einheiten in den letzten Wochen.");
    const sync = () => {
      time.sync();
      sl.sync();
      const [slow, fast] = sl.ends();
      ends.children[0].textContent = rough(slow);
      ends.children[1].textContent = rough(fast);
      const d = now == null ? null : now - draft.target;
      const amount = d == null ? "" : G.gapText(Math.abs(d), draft.target).replace(" fehlen", "");
      const pace = draft.sport === "tri" ? null : G.paceText(draft.sport, draft.km, draft.target);
      diff.replaceChildren(...(d == null ? [] : [amount === "im Ziel" ? "wie heute" : `${amount} ${d > 0 ? "schneller" : "langsamer"} als heute`]), ...(pace ? [...(d == null ? [] : [el("br")]), el("b", null, pace)] : []));
    };
    sync();
    return { root: el("div", "goal", el("div", "goal__row", time.root, diff), sl.root, ends, hint), sync };
  }

  // Target weight: like the target time, in tenths of a kilogram; lighter to the right.
  function weightBox(onChange) {
    const trend = app.weightTrend;
    const kg = trend ? trend[trend.length - 1][1] : null;
    if (!draft.kg) draft.kg = kg ? Math.round(kg) : 75;
    const set = (v) => { draft.kg = G.validKg(v) || draft.kg; onChange(); };
    const input = field({
      label: "Zielgewicht", cls: "goal-field--big goal-field--kg", title: "Gewicht eintippen, z. B. 87,5", text: () => G.kgText(draft.kg),
      parse: (t) => G.validKg(Number(t.trim().replace(/\s*kg$/i, "").replace(",", "."))), set,
    });
    const diff = el("span", "goal__side");
    const sl = slider({ label: "Zielgewicht", get: () => Math.round(draft.kg * 10), set: (v) => set(v / 10), mark: kg ? Math.round(kg * 10) : null, base: draft.kg * 10, step: 1, range: [1.1, 0.8], text: (v) => G.kgText(v / 10), sport: "weight" });
    const ends = el("div", "goal__row goal__note", el("span"), el("span", "goal__side"));
    const hint = el("p", "goal__note", kg ? `Strich: dein Gewicht heute, ${G.kgText(kg)} (Ø 7 Tage)` : "Noch kein Gewicht vorhanden. Mit einer Quelle unter Einstellungen → Körperdaten siehst du später den Abstand.");
    const sync = () => {
      input.sync();
      sl.sync();
      sl.ends().forEach((v, i) => { ends.children[i].textContent = G.kgText(v / 10); });
      const d = kg == null ? null : Math.round((draft.kg - kg) * 10) / 10;
      diff.textContent = d == null ? "" : d === 0 ? "wie heute" : `${G.kgText(Math.abs(d))} ${d < 0 ? "leichter" : "schwerer"} als heute`;
    };
    sync();
    return { root: el("div", "goal", el("div", "goal__row", input.root, diff), sl.root, ends, hint), sync };
  }

  // Split of a triathlon: time, pace, slider and lock per part.
  function splitBox(onChange) {
    const p = point();
    const rows = G.PARTS.map((k) => {
      const leg = { swim: 0, bike: 1, run: 2 }[k];
      const now = p && p.parts && leg != null ? Math.round(p.parts[k] * 60) : null;
      const set = (v) => { draft.parts = G.setPart(draft.parts, draft.locks, k, v); draft.target = G.sumParts(draft.parts); onChange(); };
      const name = el("span", "goal-leg__name", PART_NAMES[k]);
      const time = field({ label: `${PART_NAMES[k]}: Zeit`, text: () => G.clock(draft.parts[k]), parse: (t) => G.parseClock(t, draft.parts[k]), set });
      const pace = leg == null ? null : field({
        label: `${PART_NAMES[k]}: ${k === "bike" ? "Tempo" : "Pace"}`, cls: "goal-field--pace", text: () => G.paceText(k, draft.legs[leg], draft.parts[k]),
        parse: (t) => { const v = G.parsePace(k, t); return v == null ? null : G.secondsForPace(k, draft.legs[leg], v); }, set,
      });
      const lock = el("button", "goal-leg__lock");
      lock.type = "button";
      lock.addEventListener("click", () => { draft.locks = draft.locks.includes(k) ? draft.locks.filter((x) => x !== k) : draft.locks.concat(k); sync(); });
      const base = draft.parts[k] || 60;
      const sl = slider({ label: PART_NAMES[k], get: () => draft.parts[k], set, mark: now, base, step: leg == null ? 5 : now || base < 3600 ? Math.min(15, stepOf(base)) : 30, sport: leg == null ? "change" : k });
      const note = el("span", "goal__note");
      const root = el("div", "goal-leg", el("div", "goal__row", name, pace && pace.root, time.root, lock), sl.root, now ? note : "");
      root.dataset.part = leg == null ? "change" : k;
      const sync = () => {
        time.sync();
        if (pace) pace.sync();
        sl.sync();
        const on = draft.locks.includes(k);
        lock.setAttribute("aria-pressed", String(on));
        lock.setAttribute("aria-label", `${PART_NAMES[k]} festhalten`);
        lock.title = on ? "Festgehalten. Klick: ändert sich wieder mit" : "Zeit festhalten, wenn sich andere ändern";
        lock.replaceChildren(icon(on ? "locked" : "open"));
        if (now) note.textContent = `heute ${G.clock(now)} · ${G.gapText(now - draft.parts[k], draft.target)}`;
      };
      sync();
      return { root, sync };
    });
    return { root: el("div", "goal", ...rows.map((r) => r.root)), sync: () => rows.forEach((r) => r.sync()) };
  }

  function nameAndDate(onChange) {
    const name = el("input", "input");
    name.type = "text";
    name.maxLength = G.NAME_MAX;
    name.autocomplete = "off";
    name.placeholder = isWeight(draft) ? "Zielgewicht" : G.distanceText(draft);
    name.value = draft.name || "";
    name.addEventListener("input", () => { draft.name = G.cleanName(name.value); });
    const date = el("input", "input");
    date.type = "date";
    if (step !== "edit") date.min = today();
    date.value = draft.date || "";
    const left = el("p", "goals__sub");
    const sync = () => {
      const days = draft.date ? G.daysUntil(draft.date, Date.now()) : null;
      left.textContent = days == null ? "Ohne Datum siehst du die Lücke zum Ziel, aber keine Ampel und keinen Trend bis zum Termin."
        : days < 0 ? "Dieser Tag ist schon vorbei." : `${daysText(days).replace(/^./, (c) => c.toUpperCase())}${days >= 14 ? `, das sind ${Math.round(days / 7)} Wochen` : ""}.`;
    };
    date.addEventListener("change", () => {
      draft.date = date.value || null;
      if (!draft.picked) { draft.target = null; draft.parts = null; } // the proposal depends on the date
      sync();
      if (onChange) onChange();
    });
    sync();
    return [el("label", "goals__field", "Name (freiwillig)", name), el("label", "goals__field", "Datum (freiwillig)", date), left];
  }

  function nav(next, onNext, back = true) {
    return el("div", "goals__nav", back ? button("Zurück", "", () => go(prevStep())) : button("Abbrechen", "", stop), button(next, "button--primary", onNext));
  }

  const steps = () => ({ tri: [1, 2, "course", 3, 4, 5], run: [1, 2, "course", 3, 5], bike: [1, 2, "course", 3, 5] }[draft.sport] || [1, 2, 3, 5]);
  const nextStep = () => steps()[steps().indexOf(step) + 1];
  const prevStep = () => steps()[steps().indexOf(step) - 1];

  function option(text, hint, on, onClick, lead) {
    const b = el("button", "goals__opt", lead, el("span", null, text), hint ? el("small", null, hint) : "");
    b.type = "button";
    b.setAttribute("aria-pressed", String(on));
    b.addEventListener("click", onClick);
    return b;
  }

  function valid() {
    if (isWeight(draft)) return true;
    return draft.sport === "tri" ? Boolean(draft.legs && draft.legs.length === 3 && draft.legs.every((v) => v > 0 && v <= 1000)) : draft.km > 0 && draft.km <= 1000;
  }

  // Own distances: one field, three for a triathlon. In km, swimming alone too.
  function ownDistances(onChange) {
    const make = (label, get, set) => {
      const input = el("input", "input");
      input.type = "text";
      input.inputMode = "decimal";
      input.value = get() ? num2(get()) : "";
      input.addEventListener("input", () => {
        const v = Number(input.value.trim().replace(",", "."));
        const ok = v > 0 && v <= 1000;
        input.setAttribute("aria-invalid", String(!ok));
        set(ok ? v : 0);
        draft.target = null;
        draft.parts = null;
        draft.picked = false;
        onChange();
      });
      return el("label", "goals__field", label, input);
    };
    if (draft.sport !== "tri") return el("div", "goals__own", make("Distanz in km", () => draft.km, (v) => { draft.km = v; }));
    return el("div", "goals__own", ...["swim", "bike", "run"].map((k, i) => make(`${PART_NAMES[k]} in km`, () => draft.legs[i], (v) => { draft.legs[i] = v; })));
  }

  // Climb, temperature and, on the bike, riding in a group. A new course changes the prediction, so
  // the proposed target follows until one was picked.
  function courseFields(onChange) {
    const c = Object.assign({}, draft.course);
    const apply = () => {
      const next = G.validCourse(draft.sport, c);
      if (next) draft.course = next; else delete draft.course;
      if (!draft.picked) { draft.target = null; draft.parts = null; }
      if (onChange) onChange();
    };
    const number = (key, label, hint, lo, hi) => {
      const input = el("input", "input");
      input.type = "text";
      input.inputMode = "numeric";
      input.autocomplete = "off";
      input.placeholder = hint;
      input.value = c[key] == null ? "" : String(c[key]);
      const read = () => {
        const t = input.value.trim().replace("−", "-");
        if (!t) return null;
        const v = /^\d{1,2}\.\d{3}$/.test(t) ? Number(t.replace(".", "")) : Number(t.replace(",", ".")); // 1.490 Hm
        return Number.isFinite(v) && v >= lo && v <= hi ? v : NaN;
      };
      input.addEventListener("input", () => {
        const v = read();
        input.setAttribute("aria-invalid", String(Number.isNaN(v)));
        c[key] = Number.isNaN(v) ? null : v;
        if (!onChange) apply(); // the question has nothing else on the page that follows
      });
      input.addEventListener("change", apply);
      return el("label", "goals__field", label, input);
    };
    const tri = draft.sport === "tri";
    const kids = [];
    if (tri || draft.sport === "bike") kids.push(number("bike", tri ? "Höhenmeter Rad" : "Höhenmeter", "z. B. 1200", 0, 20000));
    if (tri || draft.sport === "run") kids.push(number("run", tri ? "Höhenmeter Laufen" : "Höhenmeter", "z. B. 150", 0, 20000), number("temp", "Temperatur in °C", "üblich an dem Tag", -20, 45));
    const box = el("div", "goals__course", el("div", "goals__own", ...kids));
    if (draft.sport === "bike") {
      const group = el("div", "goals__grid");
      const fill = () => group.replaceChildren(...[["Allein", false], ["In der Gruppe", true]].map(([text, on]) => option(text, on ? "Windschatten, etwa ein Viertel weniger Luftwiderstand" : "", Boolean(c.group) === on, () => { c.group = on; fill(); apply(); })));
      fill();
      box.append(group);
    }
    return box;
  }

  const QUESTIONS = {
    1() {
      const kids = [el("div", "goals__grid is-sports", ...G.SPORTS.concat("weight").map((s) => option(SPORT_NAMES[s], "", draft.sport === s, () => { if (draft.sport !== s) { pickSport(s); render(); } }, sportIcon(s))))];
      if (isWeight(draft)) return ["Was ist dein Ziel?", ...kids, weightGoal() ? el("p", "goals__sub", "Du hast schon ein Zielgewicht, hier änderst du es.") : "", nav("Weiter", () => go(2), false)];
      const list = P.eventsFor(draft.sport);
      kids.push(el("p", "goals__sub", "Welche Distanz?"), el("div", "goals__grid", ...list.map((e) => option(e.long || e.label, e.legs ? `${e.legs.map((v) => num2(+v.toFixed(1) === v ? v : +v.toFixed(2))).join(" / ")} km` : e.long ? `${num2(e.km)} km` : "", draft.event === e.key, () => { pickEvent(e.key); render(); })),
        option(draft.sport === "tri" ? "Eigene Distanzen" : "Eigene Distanz", "", draft.event === "custom", () => { pickEvent("custom"); render(); const i = body.querySelector(".goals__own input"); if (i) i.select(); })));
      const row = nav("Weiter", () => { if (valid()) go(2); }, false);
      const next = row.lastChild;
      if (draft.event === "custom") kids.push(ownDistances(() => { next.disabled = !valid(); }));
      next.disabled = !valid();
      return ["Was ist dein Ziel?", ...kids, row];
    },
    2() {
      return ["Wann ist es so weit?", ...nameAndDate(), nav("Weiter", () => go(nextStep()))];
    },
    course() {
      return ["Wie ist die Strecke?", el("p", "goals__sub", "Alles freiwillig. Die Prognose rechnet es für dieses Ziel ein, ohne Angabe ist sie flach und kühl."), courseFields(), nav("Weiter", () => go(nextStep()))];
    },
    3() {
      if (isWeight(draft)) {
        const kg = weightBox(() => kg.sync());
        return ["Welches Gewicht willst du erreichen?", kg.root, nav("Weiter", () => go(5))];
      }
      ensureTarget();
      const data = dataOf(draft);
      const tips = G.suggestions(data && data.points, Date.now(), draft.date);
      const row = el("div", "goals__grid is-three");
      const fill = () => {
        if (!tips) return;
        const list = [["Sicher", tips.safe, "Stand heute"], ["Realistisch", tips.real, draft.date ? "bis zum Wettkampftag" : "3 % schneller"], ["Ambitioniert", tips.bold, "nochmal 3 % schneller"]];
        row.replaceChildren(...list.map(([t, v, h]) => option(t, `${rough(v)} · ${h}`, Math.abs(draft.target - v) < 1, () => { draft.picked = true; setTarget(v); box.sync(); fill(); })));
      };
      const box = targetBox(() => { draft.picked = true; box.sync(); fill(); });
      fill();
      return ["Welche Zeit willst du schaffen?", box.root, tips ? el("p", "goals__sub", "Noch unsicher? Nimm einen Vorschlag:") : "", tips ? row : "", nav("Weiter", () => go(nextStep()))];
    },
    4() {
      ensureTarget();
      const sum = el("b");
      const box = splitBox(() => sync());
      const sync = () => { draft.picked = true; box.sync(); sum.textContent = G.clock(draft.target); };
      sum.textContent = G.clock(draft.target);
      return ["Wie teilst du die Zeit auf?", el("p", "goals__sub", "Vorbelegt nach deiner Prognose. Ein Slider verschiebt die übrigen Zeiten mit, ein Schloss hält eine Zeit fest."), box.root, el("div", "goal__row", el("span", "goals__sub", "Zielzeit"), el("span", "goal__side", sum)), nav("Weiter", () => go(5))];
    },
    5() {
      if (isWeight(draft)) {
        const st = G.weightStatus(draft, app.weightTrend, Date.now());
        const facts = el("dl", "goals__facts", el("dt", null, "Zielgewicht"), el("dd", null, G.kgText(draft.kg)), el("dt", null, "Datum"), el("dd", null, draft.date ? germanDate(draft.date) : "offen"));
        const view = el("div", "goal");
        if (st.light) view.append(el("div", null, lamp(st.light, true)));
        view.append(el("p", "goals__sub", st.today == null ? "Sobald Gewichtsdaten da sind, siehst du hier deinen Abstand zum Ziel."
          : `Heute ${G.kgText(st.today)}, ${G.weightGapText(st.gap)}. ${st.race ? weightRaceText(st) : ""}`));
        return ["Passt das so?", el("div", "goal", el("h3", null, nameOf(draft)), facts), view,
          el("p", "goals__sub", "Der Wert gilt auch für die Schätzung unter „Gewicht und Pace“ in Entwicklung."), nav("Ziel speichern", finish)];
      }
      const g = G.normalizeGoal(draft);
      const st = G.status(g, dataOf(draft), Date.now());
      const dl = el("dl", "goals__facts");
      const fact = (k, v) => dl.append(el("dt", null, k), el("dd", null, v));
      fact("Distanz", G.distanceText(g));
      fact("Datum", g.date ? germanDate(g.date) : "offen");
      if (g.course) fact("Strecke", G.courseText(g));
      fact("Zielzeit", G.clock(g.target));
      if (g.parts) {
        ["swim", "bike", "run"].forEach((k, i) => fact(PART_NAMES[k], `${G.clock(g.parts[k])} · ${G.paceText(k, g.legs[i], g.parts[k])}`));
        fact("Wechsel", G.clock(g.parts.t1 + g.parts.t2));
      } else fact("Zieltempo", G.paceText(g.sport, g.km, g.target));
      const view = el("div", "goal");
      if (st.light) view.append(el("div", null, lamp(st.light)));
      view.append(el("p", "goals__sub", st.gap == null ? "Sobald genug Einheiten da sind, siehst du hier deinen Abstand zum Ziel."
        : `${G.gapText(st.gap, g.target) === "im Ziel" ? "Du bist heute schon auf Zielniveau" : st.gap > 0 ? `Heute fehlen ${G.gapText(st.gap, g.target).replace(" fehlen", "")}` : `Heute hast du ${G.gapText(st.gap, g.target)}`}. ${st.race ? raceText(g, st) : ""}`));
      return ["Passt das so?", el("div", "goal", el("h3", null, nameOf(g)), dl), view, nav("Ziel speichern", finish)];
    },
    edit() {
      if (isWeight(draft)) {
        const kg = weightBox(() => kg.sync());
        return [nameOf(draft), ...nameAndDate(), kg.root, el("div", "goals__nav", button("Abbrechen", "", stop), button("Ziel speichern", "button--primary", finish))];
      }
      // Built again when the course changes: the mark "today" moves with it.
      const times = el("div", "goals__course");
      const build = () => {
        const target = targetBox(() => sync());
        const split = draft.sport === "tri" ? splitBox(() => sync()) : null;
        const sync = () => { target.sync(); if (split) split.sync(); };
        times.replaceChildren(target.root, split ? split.root : "");
      };
      build();
      return [nameOf(draft), el("p", "goals__sub", G.distanceText(draft)), ...nameAndDate(),
        ...(draft.sport === "swim" ? [] : [el("p", "goals__sub", "Strecke (freiwillig)"), courseFields(build)]), times,
        el("div", "goals__nav", button("Abbrechen", "", stop), button("Ziel speichern", "button--primary", finish))];
    },
  };

  function finish() {
    const g = isWeight(draft) ? { id: "weight", sport: "weight", name: draft.name, date: draft.date, kg: draft.kg, active: draft.active } : G.normalizeGoal(draft);
    if (!g) return;
    draft = null;
    step = null;
    save(g); // renders through onChange
    document.querySelector("#panel .panel__inner").scrollTop = 0;
  }

  function renderQuestion() {
    title.textContent = step === "edit" ? "Ziel bearbeiten" : "Ziel setzen";
    add.hidden = true;
    const [q, ...kids] = QUESTIONS[step]();
    const head = el("h3", "goals__q", q);
    head.tabIndex = -1;
    const top = [];
    if (step !== "edit") {
      const all = steps();
      const at = all.indexOf(step);
      const bar = el("div", "goals__steps", ...all.map((_, i) => el("i", i <= at ? "is-on" : null)));
      bar.setAttribute("aria-hidden", "true");
      top.push(bar, el("p", "goal__note", `Frage ${at + 1} von ${all.length}`));
    }
    body.replaceChildren(...top, head, ...kids.filter(Boolean));
  }

  // ---------------- render ----------------

  function render() {
    if (!Panel.isOpen("goals")) return;
    dropCharts();
    if (draft) renderQuestion();
    else renderCards();
  }

  let frame = 0;
  // From outside (sync, theme, account): not while questions are open, that would reset the fields.
  function schedule() {
    if (frame || draft || asking) return;
    frame = requestAnimationFrame(() => { frame = 0; if (!draft && !asking) render(); });
  }

  document.getElementById("open-goals").addEventListener("click", () => Panel.toggle("goals"));
  add.addEventListener("click", start);
  Panel.onOpen("goals", render);
  Panel.onClose("goals", dropCharts);
  G.onChange(schedule);
  app.onChange(schedule);
  if (window.Theme && Theme.onChange) Theme.onChange(schedule);
  new ResizeObserver(() => { for (const c of charts.values()) c.resize(); }).observe(body);
})();
