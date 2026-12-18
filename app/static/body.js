// Body data ("Körper" tab): weight from the scale and calories / macros from the food log, one row
// per day. They come from the person's own health receiver (GET <url>, Bearer read token), never
// through this app's server; URL and token stay in the browser like the Garmin key.
// The rows look like activities to the chart (sport "body", t at noon, pace = weight), so time
// slider, presets, clusters, lanes, trend and "Entwicklung" work the same as for the sports.
// No DOM here, so the Node tests can check it.
(function (root) {
  "use strict";

  const DAY = 24 * 60 * 60 * 1000;

  function num(v, lo, hi) {
    const n = typeof v === "string" ? Number(v.replace(",", ".")) : Number(v);
    return v != null && v !== "" && Number.isFinite(n) && n >= lo && n <= hi ? n : null;
  }

  // First present value of the given keys (the receiver may name them a little differently).
  function pick(d, keys, lo, hi) {
    for (const k of keys) {
      const v = num(d[k], lo, hi);
      if (v != null) return v;
    }
    return null;
  }

  // "2026-12-18" -> local noon of that day (the middle of the day: no DST or week edge trouble).
  function dayTime(date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date || ""));
    if (!m) return NaN;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12).getTime();
  }

  // Payload {days: [{date, weight_kg, body_fat_pct, kcal, protein_g, carbs_g, fat_g}]} (or a bare
  // list) -> chart rows, oldest first, one per date (a later entry for a date fills its gaps).
  function parse(payload) {
    const list = Array.isArray(payload) ? payload : payload && Array.isArray(payload.days) ? payload.days : [];
    const byDate = new Map();
    for (const d of list) {
      if (!d || typeof d !== "object") continue;
      const t = dayTime(d.date || d.day);
      if (!Number.isFinite(t)) continue;
      const row = {
        weight: pick(d, ["weight_kg", "weight"], 20, 400),
        bodyFat: pick(d, ["body_fat_pct", "body_fat", "fat_pct"], 2, 70),
        kcal: pick(d, ["kcal", "calories", "energy_kcal"], 1, 20000),
        protein: pick(d, ["protein_g", "protein"], 0, 1000),
        carbs: pick(d, ["carbs_g", "carbs", "carbohydrates_g"], 0, 2000),
        fat: pick(d, ["fat_g", "fat"], 0, 1000),
      };
      const old = byDate.get(t);
      if (old) {
        for (const k of Object.keys(row)) if (row[k] != null) old[k] = row[k];
      } else {
        byDate.set(t, row);
      }
    }
    const rows = [];
    for (const [t, v] of byDate) {
      if (v.weight == null && v.bodyFat == null && v.kcal == null) continue;
      const date = new Date(t);
      const id = `body-${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      rows.push(Object.assign({
        id,
        sport: "body",
        t,
        hr: 0, // no heart rate: the body tab has one colour (see app.js bodyBand)
        pace: v.weight != null ? v.weight : NaN, // the tab's own metric ("Gewicht")
        name: "Tag",
        distance: 0,
        duration: 0,
      }, v));
    }
    return rows.sort((a, b) => a.t - b.t);
  }

  // Demo days (no key, no source): a slow cut with scale noise and a few days without values.
  function demo(now = Date.now(), days = 300) {
    const out = [];
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const end = new Date(now);
    end.setHours(12, 0, 0, 0);
    for (let i = days - 1; i >= 0; i--) {
      const t = end.getTime() - i * DAY;
      const d = new Date(t);
      const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const p = (days - 1 - i) / days;
      const kcal = Math.round(2500 - 250 * p + (rnd() - 0.5) * 700 + (d.getDay() === 6 ? 600 : 0));
      const protein = Math.round(150 + (rnd() - 0.5) * 50);
      const fat = Math.round(70 + (rnd() - 0.5) * 30);
      const carbs = Math.max(80, Math.round((kcal - protein * 4 - fat * 9) / 4));
      const day = { date };
      if (rnd() > 0.12) Object.assign(day, { kcal, protein_g: protein, carbs_g: carbs, fat_g: fat });
      if (rnd() > 0.25) {
        day.weight_kg = Math.round((94 - 5 * p + Math.sin(p * 9) * 0.6 + (rnd() - 0.5) * 1.2) * 10) / 10;
        day.body_fat_pct = Math.round((22 - 3 * p + (rnd() - 0.5) * 1.5) * 10) / 10;
      }
      out.push(day);
    }
    return { days: out };
  }

  // Settings value -> {url, token} or null. Only https (http only for localhost and private
  // addresses at home), no credentials in the URL.
  function normalizeSource(raw) {
    if (!raw || typeof raw !== "object") return null;
    const url = String(raw.url || "").trim();
    const token = String(raw.token || "").trim();
    if (!url || !token) return null;
    let u;
    try { u = new URL(url); } catch (e) { return null; }
    if (u.username || u.password) return null;
    const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return null;
    return { url: u.toString(), token };
  }

  const api = { parse, demo, dayTime, normalizeSource };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.Body = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
