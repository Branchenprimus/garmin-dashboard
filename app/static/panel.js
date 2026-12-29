// Side panel: settings, export and trends slide in from the right and squeeze the chart.
// One view at a time; the width is dragged at the left edge and kept per browser.
// Tablets in portrait (iPad): the panel comes up from the bottom instead, the plot keeps its full
// width, and the height is dragged at the top edge (kept separately).
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const panel = $("panel");
  const handle = $("panel-resize");
  const inner = panel.querySelector(".panel__inner");
  const stage = panel.parentElement;
  const views = {};
  for (const v of panel.querySelectorAll("[data-view]")) views[v.dataset.view] = v;
  const buttons = { goals: $("open-goals"), insights: $("open-insights"), export: $("open-export"), settings: $("open-settings") };

  const DEFAULT_W = 440;
  const MIN_W = 320;
  const MIN_CHART_W = 360; // the chart keeps at least this much
  const STEP = 24; // keyboard resize
  const SLIDE_MS = 260;
  const listeners = { open: {}, close: {} };
  let current = null;
  let hideTimer = 0;

  let maxCache = 0; // during a drag: measured once at its start
  function maxWidth() {
    if (maxCache) return maxCache;
    // The bars beside the chart (cluster right, metrics left) keep their width too; by class, not
    // by position (the metrics bar became the stage's first child and broke the old index).
    let bars = 0;
    for (const sel of [".cluster", ".metrics"]) {
      const node = stage.querySelector(`:scope > ${sel}`);
      if (node && !node.hidden) bars += node.getBoundingClientRect().width;
    }
    return Math.max(MIN_W, stage.getBoundingClientRect().width - bars - MIN_CHART_W);
  }

  let width = DEFAULT_W;

  // Bottom mode: same media query as in app.css.
  const bottomMq = window.matchMedia("(min-width: 641px) and (orientation: portrait)");
  const MIN_H = 240;
  const MIN_CHART_H = 460; // plot, km strips and time slider keep at least this much
  let height = 0;
  let maxHCache = 0;
  function maxHeight() {
    if (maxHCache) return maxHCache;
    return Math.max(MIN_H, stage.getBoundingClientRect().height - MIN_CHART_H);
  }
  function setHeight(h, save) {
    height = Math.round(Math.max(MIN_H, Math.min(maxHeight(), h)));
    panel.style.setProperty("--panel-h", `${height}px`);
    if (bottomMq.matches) handle.setAttribute("aria-valuenow", String(height));
    if (save) Local.save("panelH", { h: height });
  }
  function applyMode() {
    const bottom = bottomMq.matches;
    handle.setAttribute("aria-orientation", bottom ? "horizontal" : "vertical");
    handle.setAttribute("aria-label", bottom ? "Höhe der Seitenleiste" : "Breite der Seitenleiste");
    handle.setAttribute("aria-valuemin", String(bottom ? MIN_H : MIN_W));
    handle.setAttribute("aria-valuenow", String(bottom ? height : width));
  }

  function setWidth(w, save) {
    width = Math.round(Math.max(MIN_W, Math.min(maxWidth(), w)));
    panel.style.setProperty("--panel-w", `${width}px`); // on the panel: restyles only its subtree
    handle.setAttribute("aria-valuenow", String(width));
    if (save) Local.save("panel", { w: width });
  }

  function fire(kind, name) {
    for (const fn of listeners[kind][name] || []) fn();
  }

  function markButtons() {
    for (const [name, b] of Object.entries(buttons)) {
      if (b) b.setAttribute("aria-expanded", String(name === current));
    }
  }

  function open(name) {
    if (!views[name]) return;
    clearTimeout(hideTimer);
    if (current === name) return;
    const prev = current;
    for (const [k, v] of Object.entries(views)) v.hidden = k !== name;
    current = name;
    setWidth(width, false); // the window may have shrunk since the last drag
    setHeight(height, false);
    panel.classList.remove("is-closing");
    panel.classList.add("is-open");
    panel.removeAttribute("inert");
    inner.scrollTop = 0;
    markButtons();
    if (prev) fire("close", prev);
    fire("open", name);
  }

  function close() {
    if (!current) return;
    const prev = current;
    current = null;
    panel.classList.add("is-closing"); // keeps the width while the content slides out
    panel.classList.remove("is-open");
    panel.setAttribute("inert", "");
    markButtons();
    // Keep the content visible while it slides out.
    hideTimer = setTimeout(() => {
      panel.classList.remove("is-closing");
      for (const v of Object.values(views)) v.hidden = true;
    }, SLIDE_MS);
    fire("close", prev);
    if (buttons[prev] && panel.contains(document.activeElement)) buttons[prev].focus();
  }

  function toggle(name) {
    if (current === name) close();
    else open(name);
  }

  // ---- resize by dragging the left edge (pointer) or with arrow keys ----

  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    panel.classList.add("is-resizing");
    const bottom = bottomMq.matches;
    const rect = panel.getBoundingClientRect();
    maxCache = maxWidth();
    maxHCache = maxHeight();
    const move = bottom
      ? (ev) => setHeight(rect.bottom - ev.clientY, false)
      : (ev) => setWidth(rect.right - ev.clientX, false);
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      panel.classList.remove("is-resizing");
      maxCache = 0;
      maxHCache = 0;
      if (bottom) setHeight(height, true);
      else setWidth(width, true);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  });
  handle.addEventListener("dblclick", () => {
    if (bottomMq.matches) setHeight(defaultHeight(), true);
    else setWidth(DEFAULT_W, true);
  });
  handle.addEventListener("keydown", (e) => {
    if (bottomMq.matches) {
      if (e.key === "ArrowUp") setHeight(height + STEP, true);
      else if (e.key === "ArrowDown") setHeight(height - STEP, true);
      else return;
      e.preventDefault();
      return;
    }
    if (e.key === "ArrowLeft") setWidth(width + STEP, true);
    else if (e.key === "ArrowRight") setWidth(width - STEP, true);
    else return;
    e.preventDefault();
  });

  panel.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", close));
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !current || document.querySelector("dialog[open]")) return;
    const pop = document.querySelector(".popover:not([hidden])");
    if (pop) return; // the popover closes first
    close();
  });
  window.addEventListener("resize", () => { if (current) { setWidth(width, false); setHeight(height, false); } });
  bottomMq.addEventListener("change", applyMode);
  // Never dragged: 40 % of the window's height, so the plot keeps the larger part.
  function defaultHeight() { return Math.round(window.innerHeight * 0.4); }

  const saved = Local.load("panel");
  handle.setAttribute("aria-valuemin", String(MIN_W));
  // Never dragged: a third of the window (at least the default), so the chart keeps two thirds.
  setWidth(saved && Number.isFinite(saved.w) ? saved.w : Math.max(DEFAULT_W, window.innerWidth / 3), false);
  const savedH = Local.load("panelH");
  setHeight(savedH && Number.isFinite(savedH.h) ? savedH.h : defaultHeight(), false);
  applyMode();
  panel.setAttribute("inert", "");

  // "i" button with an explanation box: click toggles; a click outside or Esc closes.
  function info(btn, box) {
    const show = (on) => {
      box.hidden = !on;
      btn.setAttribute("aria-expanded", String(on));
    };
    show(false);
    btn.addEventListener("click", () => show(box.hidden));
    document.addEventListener("pointerdown", (e) => {
      if (!box.hidden && !box.contains(e.target) && e.target !== btn) show(false);
    });
    for (const node of [btn, box]) {
      node.addEventListener("keydown", (e) => {
        if (e.key !== "Escape" || box.hidden) return;
        e.stopPropagation();
        show(false);
        btn.focus();
      });
    }
  }

  window.Panel = {
    info,
    open,
    close,
    toggle,
    isOpen: (name) => current === name,
    get current() { return current; },
    onOpen: (name, fn) => { (listeners.open[name] = listeners.open[name] || []).push(fn); },
    onClose: (name, fn) => { (listeners.close[name] = listeners.close[name] || []).push(fn); },
  };
})();
