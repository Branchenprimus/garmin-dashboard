// Keyboard shortcuts and Shift / Ctrl (Mac: Cmd) drag in the plot. "?" lists them all (#keys dialog).
// Keys act only while no text field has focus and no dialog is open (like the cluster keys 1–0).
// Safe on Windows, macOS and Linux: single keys carry no modifier (browsers bind none of them),
// the modifier is Ctrl on Windows/Linux and Cmd on the Mac, and Alt is never used (Alt+drag
// moves windows on many Linux desktops, Alt+Shift switches the keyboard layout on Windows, Alt
// alone opens the browser menu there; Ctrl+click on the Mac is a right click).
(function () {
  "use strict";

  const app = window.LaufApp;
  if (!app) return;
  const $ = (id) => document.getElementById(id);
  const DAY = 864e5;
  const MIN_SPAN = 7 * DAY;
  const PAN = 0.1; // ← / →: a tenth of the view; with Shift the whole width
  const ZOOM = 1.25; // + / −: per press, around the middle
  const ua = navigator.userAgentData;
  const MAC = /Mac|iPhone|iPad|iPod/i.test((ua && ua.platform) || navigator.platform || navigator.userAgent);
  // The platform's command key: Cmd on the Mac, Ctrl elsewhere (the Super/Windows key never).
  const primary = (e) => (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
  // Letter of the key: e.key on Latin layouts (QWERTZ: Z is Z), the physical key on others
  // (e.g. Cyrillic), so the shortcuts work with every keyboard layout.
  function keyOf(e) {
    if (e.key.length === 1 && e.key.charCodeAt(0) < 128) return e.key.toLowerCase();
    const m = /^Key([A-Z])$/.exec(e.code || "");
    return m ? m[1].toLowerCase() : e.key;
  }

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
  const SPORT_KEYS = { l: "run", r: "bike", s: "swim", t: "tri", k: "body" };
  const PANEL_KEYS = { o: "open-goals", e: "open-insights", x: "open-export", ",": "open-settings" };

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
  // The overview names the keys of this system: Cmd instead of Ctrl on the Mac.
  if (MAC) {
    document.querySelectorAll("[data-mod]").forEach((k) => { k.textContent = "⌘"; k.title = "Befehlstaste"; });
    document.querySelectorAll("[data-os-hint]").forEach((n) => { n.textContent = n.dataset.osHint; });
  }
  if (help) {
    help.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => help.close()));
    help.addEventListener("click", (e) => { if (e.target === help) help.close(); }); // backdrop
    const openKeys = $("open-keys");
    if (openKeys) openKeys.addEventListener("click", () => help.showModal());
    const helpKeys = $("help-keys"); // "?" under Trend in the right bar
    if (helpKeys) helpKeys.addEventListener("click", toggleHelp);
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
    const key = keyOf(e);

    // Undo / redo of the view: Ctrl+Z (Windows, Linux) or Cmd+Z (Mac), with Shift: redo.
    // Outside text fields browsers bind neither.
    if (primary(e) && !e.altKey && key === "z") {
      if (!app.hasChart) return;
      e.preventDefault();
      step(e.shiftKey ? 1 : -1);
      return;
    }
    // "[" and "]" need AltGr (Windows: reported as Ctrl+Alt) or Option (Mac) on German keyboards:
    // those are allowed. Ctrl/Cmd+[ alone is not (Cmd+[ is "Back" on the Mac).
    const altGr = e.ctrlKey && e.altKey && !e.metaKey;
    if ((key === "[" || key === "]") && (altGr || (!e.ctrlKey && !e.metaKey))) {
      if (presetStep(key === "[" ? -1 : 1)) e.preventDefault();
      return;
    }
    if (e.key === "?" && !mod) {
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
    else if (key === "a") done = app.hasChart && press(document.querySelector('#analysis [data-ana="trend"]'));
    else if (key === "n" && !e.shiftKey) done = app.hasChart && press(document.querySelector('#analysis [data-ana="lines"]'));
    else if (key === "h" && !e.shiftKey) done = app.hasChart && press(document.querySelector('#analysis [data-ana="hr"]'));
    else if (key === "b" && !e.shiftKey) done = app.hasChart && press(document.querySelector('#analysis [data-ana="weight"]'));
    else if (key === "o" && e.shiftKey) done = press($("goals-toggle"), false);
    else if (PRESET_KEYS[key] && !e.shiftKey) done = press(document.querySelector(`#presets .preset[data-unit="${PRESET_KEYS[key]}"] .preset__main`));
    else if (SPORT_KEYS[key] && !e.shiftKey) done = press(document.querySelector(`#sports [data-sport="${SPORT_KEYS[key]}"]`));
    else if (PANEL_KEYS[key] && !e.shiftKey) done = press($(PANEL_KEYS[key]));
    if (done) e.preventDefault();
  }
  document.addEventListener("keydown", onKey);

  // ---- Shift+drag: zoom to the marked period; Ctrl/Cmd+drag: time window; with Shift: comparison ----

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
    win: { name: "Entwicklungszeitraum" },
    cmp: { name: "Vergleich" },
  };
  let drag = null;
  let swallowClick = false;

  function kindOf(e) {
    if (e.altKey || (MAC && e.ctrlKey)) return null; // Mac: Ctrl+click is the right click
    if (primary(e)) return e.shiftKey ? "cmp" : "win";
    return e.shiftKey && !e.ctrlKey && !e.metaKey ? "view" : null;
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

  // Holding Shift or Ctrl/Cmd over the plot: a crosshair shows that dragging now marks a period.
  function onModifier(e) {
    chartEl.classList.toggle("is-marking", Boolean(kindOf(e)) && !typing(e.target));
  }
  document.addEventListener("keydown", onModifier);
  document.addEventListener("keyup", onModifier);
  window.addEventListener("blur", () => chartEl.classList.remove("is-marking"));
})();
