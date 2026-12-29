// "Gewicht und Pace" in Entwicklung (running only): pace at the same heart rate over the window
// beside the pace the weight alone would have given, the result in words, and an estimate for the
// goal weight. Only with weight from the own source (Einstellungen → Körperdaten). Maths: weight.js.
(function () {
  "use strict";

  const app = window.LaufApp;
  const root = document.getElementById("insights-weight");
  if (!app || !root || !window.echarts) return;
  const FEW_WEEKS = 8; // below this the picture may be chance
  const { fmtPace } = Calc;
  const n1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const EN = "\u2013";
  const ui = {};
  let chart = null;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function token(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  const INFO = [
    ["Deine Pace", "Punkte: Ø je Woche, nur Läufe im genannten HF-Bereich. Linie: Mittel der Läufe drei Wochen davor und danach. Oben ist schneller."],
    ["Nur durch Gewicht", "So hätte sich die Pace vom ersten Drittel aus entwickelt, wenn sich nur dein Gewicht geändert hätte. Der Abstand zu deiner Linie ist alles andere: Training, aber auch Hitze, Strecke oder Gehpausen."],
    ["Wie gerechnet", "Verglichen wird das erste Drittel der Läufe mit dem letzten. Der Anteil des Gewichts ist eine Modellrechnung: 1 % weniger Gewicht macht 0,6 bis 1 % schneller. Unterer Wert aus 12-Minuten-Läufen mit Zusatzgewicht (Cureton 1978), oberer Wert, wenn der Energiebedarf genau mit dem Gewicht steigt. Die Linie nimmt die Mitte."],
    ["Zielgewicht", "Die Pace des letzten Drittels, nur auf das Zielgewicht umgerechnet. Weiterer Trainingsfortschritt ist nicht enthalten."],
  ];

  function build() {
    root.className = "dialog__section weight-pace";
    const head = el("div", "weight-pace__head");
    ui.band = el("span", "prognose__src");
    ui.btn = el("button", "info-btn", "i");
    ui.btn.type = "button";
    ui.btn.title = "Wie das gerechnet ist";
    ui.btn.setAttribute("aria-label", ui.btn.title);
    ui.btn.setAttribute("aria-controls", "weight-info");
    ui.info = el("div", "cmp__info weight-pace__info");
    ui.info.id = "weight-info";
    ui.info.setAttribute("role", "dialog");
    ui.info.setAttribute("aria-label", ui.btn.title);
    const dl = el("dl");
    for (const [k, v] of INFO) dl.append(el("dt", null, k), el("dd", null, v));
    ui.info.append(dl);
    head.append(el("h3", null, "Gewicht und Pace"), ui.band, ui.btn, ui.info);
    Panel.info(ui.btn, ui.info);

    ui.text = el("p", "weight-pace__text");
    ui.facts = el("p", "weight-pace__facts");
    ui.chart = el("div", "weight-pace__chart");
    ui.chart.setAttribute("role", "img");
    ui.key = el("div", "weight-pace__key");
    ui.keyWeight = el("span", "weight-pace__item weight-pace__item--weight", "nur durch Gewicht");
    ui.key.append(el("span", "weight-pace__item", "deine Pace"), ui.keyWeight);

    const goal = el("div", "weight-pace__goal");
    const label = el("label", null, "Zielgewicht");
    label.htmlFor = "goal-weight";
    ui.goal = el("input", "input input--number");
    Object.assign(ui.goal, { id: "goal-weight", type: "number", inputMode: "decimal", min: "30", max: "250", step: "0.1", placeholder: "kg" });
    ui.goal.addEventListener("change", () => { app.saveSettings({ goalWeight: ui.goal.value === "" ? null : ui.goal.value }); ui.goal.value = app.settings.goalWeight || ""; schedule(); });
    ui.estimate = el("span", "weight-pace__estimate");
    goal.append(label, ui.goal, el("span", "setting__unit", "kg"), ui.estimate);
    ui.hint = el("p", "setting__hint");
    root.append(head, ui.text, ui.facts, ui.chart, ui.key, goal, ui.hint);
  }

  function renderResult(s, weeks) {
    ui.text.hidden = ui.facts.hidden = !s;
    if (!s) return;
    const [head, rest] = Weight.summary(s);
    ui.text.replaceChildren(el("b", null, head), ` ${rest}`);
    ui.facts.textContent = `${fmtPace(s.first.pace)} → ${fmtPace(s.last.pace)} min/km · ${n1.format(s.first.kg)} → ${n1.format(s.last.kg)} kg · ${weeks.length} Wochen`;
    ui.facts.title = `Erste ${s.n} gegen letzte ${s.n} Läufe im HF-Bereich`;
  }

  function renderGoal(s) {
    const goal = app.settings.goalWeight;
    if (document.activeElement !== ui.goal) ui.goal.value = goal || "";
    if (!goal) { ui.estimate.textContent = "eintragen für eine Schätzung"; return; }
    if (!s) { ui.estimate.textContent = "noch zu wenige Läufe"; return; }
    const [a, b] = Weight.paceAt(s.last.pace, s.last.kg, goal).map(fmtPace);
    const from = s.last.kg > goal ? [b, a] : [a, b]; // faster value first
    ui.estimate.replaceChildren(el("b", null, `${from[0] === from[1] ? a : from.join(EN)} min/km`), ` statt ${fmtPace(s.last.pace)}`);
  }

  function render() {
    if (!Panel.isOpen("insights")) return;
    const points = app.sport === "run" ? app.weightTrend : null;
    const input = points && app.trendInput();
    root.hidden = !input;
    if (!input) return;
    if (!ui.chart) build();
    const [a, b] = input.window;
    const band = Trends.efficiencyBand(input.zones, input.runs);
    const list = Weight.pairs(input.runs, points, band, [a, b]);
    const weeks = Weight.weeks(list);
    const s = Weight.split(list);
    ui.band.textContent = band ? `bei ${band.zone ? `${band.zone}, ` : ""}${band.lo}${EN}${band.hi - 1} bpm` : "";
    ui.chart.hidden = ui.key.hidden = !weeks.length;
    ui.keyWeight.hidden = !s;
    renderResult(s, weeks);
    renderGoal(s);
    ui.hint.textContent = !weeks.length ? "Im Entwicklungszeitraum gibt es keine Läufe in diesem HF-Bereich mit einem Gewicht in der Nähe. Ein längerer Zeitraum hilft."
      : !s ? "Für die Veränderung braucht es mindestens 9 Läufe im HF-Bereich mit Gewicht. Ein längerer Zeitraum hilft."
      : weeks.length < FEW_WEEKS ? "Noch wenige Wochen: Das Bild kann Zufall sein." : "";
    ui.hint.hidden = !ui.hint.textContent;
    if (weeks.length) drawChart(weeks, s, [a, b]);
  }

  // Dates on the time axis: the year at its start, months, days in short windows.
  function axisDate(t) {
    const d = new Date(t);
    if (d.getDate() !== 1) return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
    return d.getMonth() ? d.toLocaleDateString("de-DE", { month: "short" }) : String(d.getFullYear());
  }

  function drawChart(weeks, s, win) {
    if (!chart) {
      chart = echarts.init(ui.chart, null, { renderer: "canvas" });
      new ResizeObserver(() => chart && ui.chart.clientWidth && chart.resize()).observe(ui.chart);
    }
    const muted = token("--text-muted");
    const grid = token("--grid") || token("--border");
    const color = token("--sport-run");
    const text = token("--text-primary");
    const only = s ? weeks.map((w) => Weight.weightOnly(s, w.kg)) : [];
    ui.chart.setAttribute("aria-label", s ? `Pace über die Zeit. ${Weight.summary(s).join(" ")}` : "Pace über die Zeit");
    // At least 20 s high, so small changes don't look large.
    const vals = weeks.flatMap((w) => [w.pace, w.smooth]).concat(only);
    const [lo, hi] = [Math.min(...vals), Math.max(...vals)];
    const half = Math.max(1 / 3, (hi - lo) * 1.15) / 2;
    const [y0, y1] = [(lo + hi) / 2 - half, (lo + hi) / 2 + half];
    const step = [1 / 12, 1 / 6, 0.25, 0.5, 1, 2].find((c) => (y1 - y0) / c <= 5) || 5;
    const ticks = [];
    for (let k = Math.ceil(y0 / step); k * step <= y1; k++) ticks.push(k * step);
    const axisLabel = { color: muted, fontSize: 10 };
    const at = (w) => w.t + 3.5 * 864e5; // the middle of the week
    const line = (name, data, lineStyle) => ({ name, type: "line", data, symbol: "none", emphasis: { disabled: true }, lineStyle });
    chart.setOption({
      animation: false,
      grid: { left: 40, right: 12, top: 10, bottom: 24 },
      xAxis: { type: "time", min: Math.min(win[0], at(weeks[0])), max: Math.max(Math.min(win[1], Date.now()), at(weeks[weeks.length - 1])), axisLine: { lineStyle: { color: grid } }, axisTick: { show: false }, splitLine: { show: false }, axisLabel: Object.assign({ hideOverlap: true, formatter: axisDate }, axisLabel) },
      yAxis: { type: "value", inverse: true, min: y0, max: y1, interval: step, axisTick: { show: false, customValues: ticks }, axisLine: { show: false }, splitLine: { lineStyle: { color: grid } }, axisLabel: Object.assign({ customValues: ticks, formatter: fmtPace }, axisLabel) },
      tooltip: {
        trigger: "axis", confine: true, backgroundColor: token("--surface-2"), borderColor: token("--border"), textStyle: { color: text, fontSize: 12 },
        axisPointer: { lineStyle: { color: muted } },
        formatter: (items) => {
          const i = items[0].dataIndex;
          const w = weeks[i];
          return [`<b>Woche ab ${app.formatDate(w.t)}</b>`, `Ø ${fmtPace(w.pace)} min/km (${w.n} ${w.n === 1 ? "Lauf" : "Läufe"})`, `geglättet ${fmtPace(w.smooth)}`,
            s && `nur durch Gewicht ${fmtPace(only[i])}`, `${n1.format(w.kg)} kg`].filter(Boolean).join("<br>");
        },
      },
      series: [
        { type: "scatter", symbolSize: 6, data: weeks.map((w) => [at(w), w.pace]), itemStyle: { color, opacity: 0.4 }, z: 2 },
        line("deine Pace", weeks.map((w) => [at(w), w.smooth]), { color, width: 2.5, join: "round" }),
        line("nur durch Gewicht", weeks.map((w, i) => [at(w), only[i]]).filter(() => s), { color: text, width: 2, type: [6, 4] }),
      ],
    }, true);
    chart.resize(); // built or shown again while hidden
  }

  let frame = 0;
  function schedule() { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); }
  Panel.onOpen("insights", schedule);
  app.onView(schedule);
  app.onChange(schedule);
  if (window.Theme && Theme.onChange) Theme.onChange(schedule);
})();
