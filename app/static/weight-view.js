// "Gewicht und Pace" in Entwicklung (running only): pace at the same heart rate against body weight,
// a point per week of the window, what the weight explains of the change, and an estimate for the
// goal weight. Only with weight from the own source (Einstellungen → Körperdaten). Maths: weight.js.
(function () {
  "use strict";

  const app = window.LaufApp;
  const root = document.getElementById("insights-weight");
  if (!app || !root || !window.echarts) return;
  const MIN_WEEKS_R = 8; // below this r says nothing
  const { fmtPace } = Calc;
  const n1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const n2 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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
    ["Punkte", "Eine Kalenderwoche im Entwicklungszeitraum: Ø Pace der Läufe im genannten HF-Bereich gegen das Ø Gewicht an diesen Tagen (Mittel über 7 Tage). Oben ist schneller."],
    ["r", "Korrelation von −1 bis 1, ab 8 Wochen. Gewicht und Training ändern sich oft gleichzeitig: Das zeigt einen Zusammenhang, keine Ursache."],
    ["Veränderung", "Erstes Drittel der Läufe gegen das letzte. ≈ heißt: innerhalb der üblichen Schwankung."],
    ["Anteil Gewicht", "Modellrechnung, nicht gemessen: 1 % weniger Gewicht macht 0,6 bis 1 % schneller. Unterer Wert aus 12-Minuten-Läufen mit Zusatzgewicht (Cureton 1978), oberer Wert, wenn der Energiebedarf genau mit dem Gewicht steigt."],
    ["Fitness und Rest", "Was übrig bleibt: Training, aber auch Hitze, Strecke oder Müdigkeit."],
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

    ui.chart = el("div", "weight-pace__chart");
    ui.chart.setAttribute("role", "img");
    ui.key = el("div", "weight-pace__key");
    ui.from = el("span");
    ui.to = el("span");
    ui.ramp = el("i", "weight-pace__ramp");
    ui.weeks = el("span", "weight-pace__weeks");
    ui.key.append(ui.from, ui.ramp, ui.to, ui.weeks);

    ui.split = el("dl", "weight-pace__split");
    ui.rows = ["Veränderung", "Anteil Gewicht", "Fitness und Rest"].map((name) => {
      const dt = el("dt", null, name);
      const dd = el("dd");
      ui.split.append(dt, dd);
      return { dt, dd };
    });
    const goal = el("div", "weight-pace__goal");
    const label = el("label", null, "Zielgewicht");
    label.htmlFor = "goal-weight";
    ui.goal = el("input", "input input--number");
    Object.assign(ui.goal, { id: "goal-weight", type: "number", inputMode: "decimal", min: "30", max: "250", step: "0.1", placeholder: "kg" });
    ui.goal.addEventListener("change", () => { app.saveSettings({ goalWeight: ui.goal.value === "" ? null : ui.goal.value }); ui.goal.value = app.settings.goalWeight || ""; schedule(); });
    ui.estimate = el("span", "weight-pace__estimate");
    goal.append(label, ui.goal, el("span", "setting__unit", "kg"), ui.estimate);
    ui.hint = el("p", "setting__hint");
    root.append(head, ui.chart, ui.key, ui.split, goal, ui.hint);
  }

  const sec = (min) => Math.round(min * 60);
  const signed = (v) => (v > 0 ? `+${v}` : v < 0 ? `\u2212${-v}` : "0");
  // Range of two changes in s/km, the smaller amount first.
  function secRange(pair) {
    const [a, b] = pair.map(sec).sort((x, y) => Math.abs(x) - Math.abs(y));
    return a === b ? `${signed(a)} s/km` : `${signed(a)} bis ${signed(b)} s/km`;
  }

  function renderSplit(s) {
    ui.split.hidden = !s;
    if (!s) return;
    const [total, weight, rest] = ui.rows;
    const t = sec(s.total);
    total.dd.className = !s.sure || !t ? "is-neutral" : t < 0 ? "is-good" : "is-bad";
    total.dd.replaceChildren(el("b", null, `${s.sure ? "" : "≈ "}${signed(t)} s/km`), ` ${fmtPace(s.first.pace)} → ${fmtPace(s.last.pace)}`);
    const kg = s.last.kg - s.first.kg;
    weight.dd.replaceChildren(el("b", null, secRange(s.weight)), ` ${n1.format(s.first.kg)} → ${n1.format(s.last.kg)} kg (${kg > 0 ? "+" : kg < 0 ? "\u2212" : ""}${n1.format(Math.abs(kg))})`);
    rest.dd.replaceChildren(el("b", null, secRange(s.rest)));
    ui.split.title = `Erste ${s.n} gegen letzte ${s.n} Läufe im HF-Bereich`;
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
    const r = weeks.length >= MIN_WEEKS_R ? Weight.correlation(weeks) : null;
    const word = r == null ? "" : Math.abs(r) < 0.3 ? "kaum Zusammenhang" : r > 0 ? "leichter = schneller" : "leichter = langsamer";
    ui.weeks.textContent = `${weeks.length} ${weeks.length === 1 ? "Woche" : "Wochen"}${r == null ? "" : ` · r = ${n2.format(r).replace("-", "\u2212")}, ${word}`}`;
    ui.chart.hidden = ui.key.hidden = !weeks.length;
    renderSplit(s);
    renderGoal(s);
    ui.hint.textContent = !weeks.length ? "Im Entwicklungszeitraum gibt es keine Läufe in diesem HF-Bereich mit einem Gewicht in der Nähe. Ein längerer Zeitraum hilft."
      : !s ? "Für die Veränderung braucht es mindestens 9 Läufe im HF-Bereich mit Gewicht. Ein längerer Zeitraum hilft."
      : weeks.length < MIN_WEEKS_R ? "Noch wenige Wochen: Das Bild kann Zufall sein." : "";
    ui.hint.hidden = !ui.hint.textContent;
    if (weeks.length) drawChart(weeks);
  }

  function drawChart(weeks) {
    if (!chart) {
      chart = echarts.init(ui.chart, null, { renderer: "canvas" });
      new ResizeObserver(() => chart && ui.chart.clientWidth && chart.resize()).observe(ui.chart);
    }
    const muted = token("--text-muted");
    const grid = token("--grid") || token("--border");
    const ramp = app.dateRamp;
    const t0 = weeks[0].t;
    const t1 = weeks[weeks.length - 1].t;
    ui.from.textContent = app.formatDate(t0);
    ui.to.textContent = app.formatDate(t1);
    ui.ramp.style.background = `linear-gradient(90deg, ${ramp.join(", ")})`;
    ui.chart.setAttribute("aria-label", `Pace gegen Gewicht, ${ui.weeks.textContent}`);
    // At least 2 kg and 20 s, so a few close points don't look like a trend.
    const extent = (key, min) => {
      const v = weeks.map((w) => w[key]);
      const [lo, hi] = [Math.min(...v), Math.max(...v)];
      const half = Math.max(min, (hi - lo) * 1.2) / 2;
      return [(lo + hi) / 2 - half, (lo + hi) / 2 + half];
    };
    const [x0, x1] = extent("kg", 2);
    const [y0, y1] = extent("pace", 1 / 3);
    const step = [1 / 12, 1 / 6, 0.25, 0.5, 1, 2].find((c) => (y1 - y0) / c <= 5) || 5;
    const ticks = [];
    for (let k = Math.ceil(y0 / step); k * step <= y1; k++) ticks.push(k * step);
    const axisLabel = { color: muted, fontSize: 10 };
    chart.setOption({
      animation: false,
      grid: { left: 40, right: 12, top: 10, bottom: 36 },
      xAxis: { type: "value", min: x0, max: x1, name: "Gewicht (kg)", nameLocation: "middle", nameGap: 21, nameTextStyle: { color: muted, fontSize: 10 }, axisLine: { onZero: false, lineStyle: { color: grid } }, axisTick: { show: false }, splitLine: { show: false }, axisLabel: Object.assign({ showMinLabel: false, showMaxLabel: false, hideOverlap: true, formatter: (v) => n1.format(v) }, axisLabel) },
      yAxis: { type: "value", inverse: true, min: y0, max: y1, axisTick: { show: false, customValues: ticks }, axisLine: { show: false }, splitLine: { show: false }, axisLabel: Object.assign({ customValues: ticks, formatter: fmtPace }, axisLabel) },
      visualMap: { show: false, type: "continuous", dimension: 2, min: t0, max: Math.max(t1, t0 + 1), inRange: { color: ramp } },
      tooltip: {
        trigger: "item", confine: true, backgroundColor: token("--surface-2"), borderColor: token("--border"), textStyle: { color: token("--text-primary"), fontSize: 12 },
        formatter: (p) => {
          const w = weeks[p.dataIndex];
          return `<b>Woche ab ${app.formatDate(w.t)}</b><br>${fmtPace(w.pace)} min/km<br>${n1.format(w.kg)} kg<br>${w.n} ${w.n === 1 ? "Lauf" : "Läufe"}`;
        },
      },
      series: [{
        type: "scatter", symbolSize: 10, data: weeks.map((w) => [w.kg, w.pace, w.t]),
        itemStyle: { borderColor: token("--surface-1"), borderWidth: 1.5 },
        emphasis: { scale: 1.35, itemStyle: { borderColor: token("--text-primary") } },
        markLine: { z: 0, silent: true, symbol: "none", label: { show: false }, lineStyle: { color: grid, type: "solid", width: 1 }, data: ticks.map((v) => ({ yAxis: v })) },
      }],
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
