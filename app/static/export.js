// Export dialog: the current view as PNG, SVG or vector PDF at a fixed 16:9 size, rendered
// offscreen without sliders and controls. jsPDF + svg2pdf load only for the first PDF.
(function () {
  "use strict";

  const app = window.LaufApp;
  if (!app) return;
  const $ = (id) => document.getElementById(id);

  const PNG_SCALE = 1.5; // 1280 x 720 layout -> 1920 x 1080 px
  const PREVIEW_SCALE = 1;
  const PDF_WIDTH = 842; // pt, the long side of A4; height follows 16:9
  const PDF_FONT = "Helvetica, Arial, sans-serif"; // PDF standard font: no embedding needed
  const PDF_LIBS = ["/static/vendor/jspdf.umd.min.js?v=2.5.2", "/static/vendor/svg2pdf.umd.min.js?v=2.2.4"];

  const ui = {
    open: $("open-export"),
    dialog: $("export"), // the panel view
    img: $("export-img"),
    showTitle: $("export-show-title"),
    title: $("export-title-input"),
    download: $("export-download"),
    msg: $("export-msg"),
  };

  function setMsg(text, kind) {
    ui.msg.textContent = text || "";
    ui.msg.classList.toggle("setting__msg--error", kind === "error");
    ui.msg.classList.toggle("setting__msg--ok", kind === "ok");
  }

  function format() {
    const checked = ui.dialog.querySelector('input[name="export-format"]:checked');
    return checked ? checked.value : "png";
  }

  function titleText() {
    return ui.showTitle.checked ? ui.title.value.trim() : "";
  }

  // Renders the export option into a throwaway chart outside the viewport and hands it to fn.
  function withChart(renderer, scale, fn) {
    const [w, h] = app.exportSize;
    const box = document.createElement("div");
    box.className = "export-stage";
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;
    document.body.append(box);
    const chart = echarts.init(box, null, { renderer, width: w, height: h, devicePixelRatio: scale });
    try {
      chart.setOption(app.exportOption({ title: titleText() }));
      return fn(chart);
    } finally {
      chart.dispose();
      box.remove();
    }
  }

  function pngDataUrl(scale) {
    return withChart("canvas", scale, (chart) => chart.getDataURL({ type: "png", pixelRatio: scale, backgroundColor: app.background }));
  }

  // Without ECharts' <style> block: it only holds hover rules, which mean nothing in a file.
  function svgString() {
    return withChart("svg", 1, (chart) => chart.renderToSVGString()).replace(/<style[^>]*>[\s\S]*?<\/style>\n?/g, "");
  }

  // data: URLs can't be fetched under the page's CSP, so decode by hand.
  function dataUrlToBlob(url) {
    const [head, body] = url.split(",");
    const bytes = atob(body);
    const out = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) out[i] = bytes.charCodeAt(i);
    return new Blob([out], { type: head.slice(5).split(";")[0] });
  }

  let pdfReady = null;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error("PDF-Bibliothek konnte nicht geladen werden"));
      document.head.append(script);
    });
  }

  function loadPdfLibs() {
    if (!pdfReady) {
      pdfReady = PDF_LIBS.reduce((p, src) => p.then(() => loadScript(src)), Promise.resolve())
        .catch((e) => { pdfReady = null; throw e; });
    }
    return pdfReady;
  }

  // Parsing inherits the page's CSP (no inline styles), so svg2pdf would see text without its size
  // and weight. ECharts only puts font settings into `style`: turn them into presentation
  // attributes before parsing.
  function styleToAttributes(svg) {
    return svg.replace(/ style="([^"]*)"/g, (_, css) => {
      const short = /^\s*font:\s*((?:[a-z]+|\d{3})\s+)*?([\d.]+)px\s+([^;]+)/i.exec(css);
      const decls = short
        ? [["font-size", `${short[2]}px`], ["font-family", short[3]], ["font-weight", (css.match(/font:\s*(?:normal\s+)*(bold|[6-9]00)\b/i) || [])[1] || "normal"]]
        : css.split(";").map((d) => d.split(":").map((x) => x.trim())).filter((d) => d.length === 2 && d[0]);
      return decls
        .map(([name, value]) => ` ${name}="${name === "font-weight" && /^[6-9]00$/.test(value) ? "bold" : value}"`)
        .join("");
    });
  }

  async function pdfBlob() {
    await loadPdfLibs();
    // The PDF uses a standard font (no embedding). Those only know Latin-1 (WinAnsi), so "≥" in
    // zone names would come out garbled.
    const svg = styleToAttributes(svgString().split(app.fontFamily).join(PDF_FONT).replace(/≥\s*/g, "ab "));
    const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
    if (parsed.querySelector("parsererror")) throw new Error("SVG konnte nicht gelesen werden");
    const el = parsed.documentElement;
    const [w, h] = app.exportSize;
    const height = (PDF_WIDTH * h) / w;
    const doc = new window.jspdf.jsPDF({ orientation: "landscape", unit: "pt", format: [PDF_WIDTH, height], compress: true });
    doc.setProperties({ title: titleText() || `Garmin Datenanalyse · ${app.sportLabel}`, creator: "Garmin Datenanalyse" });
    await doc.svg(el, { x: 0, y: 0, width: PDF_WIDTH, height });
    return doc.output("blob");
  }

  async function build(kind) {
    if (kind === "svg") {
      return new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${svgString()}`], { type: "image/svg+xml" });
    }
    if (kind === "pdf") return pdfBlob();
    return dataUrlToBlob(pngDataUrl(PNG_SCALE));
  }

  function save(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  async function download() {
    const kind = format();
    ui.download.disabled = true;
    setMsg(kind === "pdf" ? "Erzeuge PDF …" : "");
    try {
      const blob = await build(kind);
      const name = app.exportName(kind);
      save(blob, name);
      setMsg(`Gespeichert als ${name}`, "ok");
    } catch (e) {
      setMsg(`Export fehlgeschlagen: ${e && e.message ? e.message : e}`, "error");
    } finally {
      ui.download.disabled = false;
    }
  }

  // Live like "Entwicklung": while the window moves the preview renders again and again, but each
  // render (a throwaway chart) is followed by a pause as long as it took, so dragging stays smooth;
  // the last state is always rendered.
  let previewBusy = false;
  let previewAgain = false;

  function renderPreview() {
    if (!Panel.isOpen("export") || !app.hasChart) return 0;
    const started = performance.now();
    try {
      ui.img.src = pngDataUrl(PREVIEW_SCALE);
    } catch (e) {
      setMsg(`Vorschau fehlgeschlagen: ${e.message}`, "error");
    }
    return performance.now() - started;
  }

  function schedulePreview() {
    if (previewBusy) { previewAgain = true; return; }
    previewBusy = true;
    requestAnimationFrame(() => {
      const took = renderPreview();
      setTimeout(() => {
        previewBusy = false;
        if (previewAgain) { previewAgain = false; schedulePreview(); }
      }, Math.min(500, took));
    });
  }

  // Title follows the view until the user edits it.
  let titleEdited = false;

  function onOpen() {
    titleEdited = false;
    ui.title.value = app.exportTitle();
    ui.title.disabled = !ui.showTitle.checked;
    setMsg("");
    schedulePreview();
  }

  Panel.onOpen("export", onOpen);
  ui.open.addEventListener("click", () => Panel.toggle("export"));
  // Panning or switching sports while the panel is open updates title and preview.
  app.onView(() => {
    if (!Panel.isOpen("export")) return;
    if (!titleEdited) ui.title.value = app.exportTitle();
    schedulePreview();
  });
  ui.download.addEventListener("click", download);
  ui.title.addEventListener("input", () => { titleEdited = true; schedulePreview(); });
  ui.title.addEventListener("keydown", (e) => { if (e.key === "Enter") download(); });
  ui.showTitle.addEventListener("change", () => {
    ui.title.disabled = !ui.showTitle.checked;
    schedulePreview();
  });
  ui.dialog.addEventListener("change", (e) => { if (e.target.name === "export-format") setMsg(""); });
  app.openExport = () => Panel.open("export");
})();
