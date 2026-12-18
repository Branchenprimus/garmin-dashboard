// Keyboard shortcuts and Shift/Alt drag in the plot. "?" lists them all (#keys dialog).
// Keys act only while no text field has focus and no dialog is open (like the cluster keys 1–0).
(function () {
  "use strict";

  const app = window.LaufApp;
  if (!app) return;
  const $ = (id) => document.getElementById(id);
  const DAY = 864e5;
  const MIN_SPAN = 7 * DAY;
  const PAN = 0.1; // ← / →: a tenth of the view; with Shift the whole width
  const ZOOM = 1.25; // + / −: per press, around the middle

  // ---- View history (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z) ----
  // A view counts once it has rested for SETTLE_MS: a drag, glide or wheel burst is one step.
  const SETTLE_MS = 400;
  const MAX_STEPS = 60;
  const hist = { list: [], at: -1, sport: null, timer: 0, jumping: false };

  function same(a, b) {
    const tol = Math.max(b[1] - b[0], a[1] - a[0]) * 0.01;
    return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;
  }

  function commit() {
    clearTimeout(hist.timer);
    hist.timer = 0;
    const v = app.view;
    if (!v) return;
    if (hist.sport !== app.sport) { hist.list = []; hist.at = -1; hist.sport = app.sport; }
    const cur = hist.list[hist.at];
    // After an undo/redo step: the view landed there (maybe clamped), the step stays where it is.
    if (hist.jumping) { hist.jumping = false; if (cur) { hist.list[hist.at] = v; return; } }
    if (cur && same(cur, v)) return;
    hist.list = hist.list.slice(0, hist.at + 1);
    hist.list.push(v);
    if (hist.list.length > MAX_STEPS) hist.list.shift();
    hist.at = hist.list.length - 1;
  }

  app.onViewFrame(() => {
    clearTimeout(hist.timer);
    hist.timer = setTimeout(commit, SETTLE_MS);
  });

  function step(dir) {
    if (hist.timer) commit(); // a view still settling counts as the latest step
    if (hist.sport !== app.sport) return;
    const to = hist.at + dir;
    if (to < 0 || to >= hist.list.length) return;
    hist.at = to;
    hist.jumping = true;
    app.setView(hist.list[to].slice());
  }

  // ---- View: pan and zoom by key ----

  function pan(frac) {
    const v = app.view;
    if (!v) return;
    const d = (v[1] - v[0]) * frac;
    app.setView([v[0] + d, v[1] + d]);
  }

  function zoom(factor) {
    const v = app.view;
    if (!v) return;
    const mid = (v[0] + v[1]) / 2;
    const half = Math.max(MIN_SPAN, (v[1] - v[0]) * factor) / 2;
    app.setView([mid - half, mid + half]);
  }

  // ---- Clicks on the existing controls: same behaviour, same state as with the mouse ----

  // visible: the control must be on screen (presets, sports); the "Vergleich" switch also works
  // while its panel is closed.
  function press(node, visible = true) {
    if (!node || node.disabled || node.hidden || (visible && node.closest("[hidden]"))) return false;
    node.click();
    return true;
  }

  const PRESET_KEYS = { g: "all", j: "year", q: "quarter", m: "month", w: "week" };
  const SPORT_KEYS = { l: "run", r: "bike", s: "swim", t: "tri" };
  const PANEL_KEYS = { e: "open-insights", x: "open-export", ",": "open-settings" };

  function presetStep(dir) {
    return press(document.querySelector(`#presets .preset.is-active [data-step="${dir}"]`));
  }

  // ---- Help dialog ("?") ----

  const help = $("keys");
  function toggleHelp() {
    if (!help) return;
    if (help.open) help.close();
    else help.showModal();
  }
  if (help) {
    help.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => help.close()));
    help.addEventListener("click", (e) => { if (e.target === help) help.close(); }); // backdrop
    const openKeys = $("open-keys");
    if (openKeys) openKeys.addEventListener("click", () => help.showModal());
  }

  // ---- Key handling ----

  function typing(t) {
    return Boolean(t && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) && t.type !== "radio" && t.type !== "checkbox");
  }

  // Elements that use the arrow keys themselves: slider bands, separators, radio groups.
  function ownsArrows(t) {
    return Boolean(t && t.closest && t.closest('[role="group"][tabindex], [role="separator"], [role="radiogroup"], [role="slider"], input, select'));
  }

  function onKey(e) {
    if (e.defaultPrevented || e.isComposing) return;
    if (drag) { if (e.key === "Escape") { e.preventDefault(); cancelDrag(); } return; }
    const t = e.target;
    if (typing(t)) return;
    if (help && help.open) {
      if (e.key === "?") { e.preventDefault(); help.close(); }
      return; // Esc closes it natively
    }
    if (document.querySelector("dialog[open]")) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

    // Undo / redo of the view: Ctrl+Z (Windows, Linux) or Cmd+Z (Mac), Shift or Y redoes.
    if (mod && !e.altKey && (key === "z" || key === "y")) {
      if (!app.hasChart) return;
      e.preventDefault();
      step(key === "y" || e.shiftKey ? 1 : -1);
      return;
    }
    // "[" and "]" need AltGr / Option on German keyboards: those modifiers are allowed there.
    if (!e.metaKey && (key === "[" || key === "]")) {
      if (presetStep(key === "[" ? -1 : 1)) e.preventDefault();
      return;
    }
    if (key === "?" && !mod) {
      e.preventDefault();
      toggleHelp();
      return;
    }
    if (mod || e.altKey) return;

    if (key === "ArrowLeft" || key === "ArrowRight") {
      if (ownsArrows(t) || !app.hasChart) return;
      e.preventDefault();
      pan((key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 1 : PAN));
      return;
    }
    if (key === "+" || key === "=" || key === "-" || key === "_") {
      if (!app.hasChart) return;
      e.preventDefault();
      zoom(key === "-" || key === "_" ? ZOOM : 1 / ZOOM);
      return;
    }
    if (e.repeat) return; // toggles below: one action per press
    let done = false;
    if (key === "z") done = app.hasChart && press($("reset"));
    else if (key === "v") done = app.hasChart && (e.shiftKey ? press($("compare-all")) : press($("compare-toggle"), false));
    else if (key === "a") done = app.hasChart && press(document.querySelector("#analysis [data-ana]"));
    else if (PRESET_KEYS[key] && !e.shiftKey) done = press(document.querySelector(`#presets .preset[data-unit="${PRESET_KEYS[key]}"] .preset__main`));
    else if (SPORT_KEYS[key] && !e.shiftKey) done = press(document.querySelector(`#sports [data-sport="${SPORT_KEYS[key]}"]`));
    else if (PANEL_KEYS[key] && !e.shiftKey) done = press($(PANEL_KEYS[key]));
    if (done) e.preventDefault();
  }
  document.addEventListener("keydown", onKey);

  // ---- Shift+drag: zoom to the marked period; Alt+drag: time window; Alt+Shift+drag: comparison ----

  const chartEl = $("chart");
  const mark = document.createElement("div");
  mark.className = "chart-select";
  mark.hidden = true;
  mark.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.className = "chart-select__label";
  mark.append(label);
  chartEl.parentElement.append(mark);

  const KIND = {
    view: { name: "Zoom" },
    win: { name: "Zeitfenster" },
    cmp: { name: "Vergleich" },
  };
  let drag = null;
  let swallowClick = false;

  function kindOf(e) {
    if (e.altKey) return e.shiftKey ? "cmp" : "win";
    return e.shiftKey ? "view" : null;
  }

  function localX(e) {
    return e.clientX - chartEl.getBoundingClientRect().left;
  }

  function drawMark() {
    const { box, x0, x1, kind } = drag;
    const a = Math.max(box.left, Math.min(x0, x1));
    const b = Math.min(box.left + box.width, Math.max(x0, x1));
    mark.hidden = false;
    mark.dataset.kind = kind;
    mark.style.left = `${a}px`;
    mark.style.top = `${box.top}px`;
    mark.style.width = `${Math.max(0, b - a)}px`;
    mark.style.height = `${box.height}px`;
    const t0 = app.timeAt(a);
    const t1 = app.timeAt(b);
    const days = Math.round((t1 - t0) / DAY);
    label.textContent = Number.isFinite(days) && b - a > 4
      ? `${KIND[kind].name}: ${app.formatDate(t0)} – ${app.formatDate(t1)} (${days} ${days === 1 ? "Tag" : "Tage"})`
      : KIND[kind].name;
    // Near the right edge the label stays inside the plot.
    label.classList.toggle("is-flipped", a + 260 > box.left + box.width);
  }

  function endDrag(apply) {
    if (!drag) return;
    const d = drag;
    drag = null;
    mark.hidden = true;
    chartEl.classList.remove("is-selecting");
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onCancel, true);
    if (!apply || Math.abs(d.x1 - d.x0) < 6) return;
    const lo = Math.max(d.box.left, Math.min(d.x0, d.x1));
    const hi = Math.min(d.box.left + d.box.width, Math.max(d.x0, d.x1));
    let a = app.timeAt(lo);
    let b = app.timeAt(hi);
    if (!(b > a)) return;
    if (b - a < MIN_SPAN) { const m = (a + b) / 2; a = m - MIN_SPAN / 2; b = m + MIN_SPAN / 2; }
    if (d.kind === "view") app.setView([a, b]);
    else if (d.kind === "win") app.setTimeWindow([a, b], true);
    else app.setCompareRange([a, b]);
  }
  function cancelDrag() { swallowClick = true; endDrag(false); }
  function onMove(e) { if (!drag) return; drag.x1 = localX(e); drawMark(); }
  function onUp() { swallowClick = true; endDrag(true); }
  function onCancel() { endDrag(false); }

  // Capture phase on the chart's parent: runs before ECharts, which would otherwise pan.
  chartEl.addEventListener("pointerdown", (e) => {
    const kind = kindOf(e);
    if (!kind || e.button !== 0 || e.pointerType === "touch" || !app.hasChart) return;
    const box = app.plotBox();
    const x = localX(e);
    const y = e.clientY - chartEl.getBoundingClientRect().top;
    if (!box || x < box.left || x > box.left + box.width || y < box.top || y > box.top + box.height) return;
    e.preventDefault();
    e.stopPropagation();
    drag = { kind, box, x0: x, x1: x };
    chartEl.classList.add("is-selecting");
    drawMark();
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
  }, true);
  // Mouse events that still follow (ECharts listens to them too) and the click after the drag.
  for (const type of ["mousedown", "mousemove", "mouseup"]) {
    chartEl.addEventListener(type, (e) => { if (drag) e.stopPropagation(); }, true);
  }
  chartEl.addEventListener("click", (e) => {
    if (swallowClick) { swallowClick = false; e.stopPropagation(); e.preventDefault(); }
  }, true);
  chartEl.addEventListener("pointerdown", () => { swallowClick = false; });

  // Holding Shift or Alt over the plot: a crosshair shows that dragging now marks a period.
  function onModifier(e) {
    chartEl.classList.toggle("is-marking", (e.shiftKey || e.altKey) && !typing(e.target));
  }
  document.addEventListener("keydown", onModifier);
  document.addEventListener("keyup", onModifier);
  window.addEventListener("blur", () => chartEl.classList.remove("is-marking"));
})();
