// Pure calculations of the chart (app.js) and the "Entwicklung" panel (insights.js): axis bounds,
// windows, strip references and heights, time presets, the run mapping and the number formats.
// No DOM and no state here, so the Node tests can check every number the app shows.
(function (root) {
  "use strict";

  const dep = (name, file) => (typeof module === "object" && module.exports ? require(file) : root[name]);
  const Cluster = dep("RunCluster", "./cluster.js");
  const Trends = dep("Trends", "./trends.js");

  const DAY = 24 * 60 * 60 * 1000;
  const MONTHS = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
  const n0 = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });
  const n1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const n2 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const shortDate = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit" });
  const dayMonth = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit" });

  // 5.75 -> "5:45"
  function fmtPace(minPerKm) {
    if (!Number.isFinite(minPerKm)) return "–";
    let min = Math.floor(minPerKm);
    let sec = Math.round((minPerKm - min) * 60);
    if (sec === 60) { min += 1; sec = 0; }
    return `${min}:${String(sec).padStart(2, "0")}`;
  }

  // Zoom window in percent of [lo, hi] -> values.
  function windowValues(pct, [lo, hi]) {
    return [lo + (pct[0] / 100) * (hi - lo), lo + (pct[1] / 100) * (hi - lo)];
  }

  function pctOf(t, [lo, hi]) {
    return Math.max(0, Math.min(100, ((t - lo) / (hi - lo)) * 100));
  }

  // Nearest-rank quantile of an ascending array.
  function quantile(sorted, q) {
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
  }

  // Volume that gets the strongest strip colour: the 95 % quantile of the non-empty blocks (one
  // outlier week does not wash out all others), at least the sport's floor; null without volume.
  function stripRef(kms, floor) {
    const v = kms.filter((km) => km > 0).sort((a, b) => a - b);
    return v.length ? Math.max(floor, quantile(v, 0.95)) : null;
  }

  // Few years: the biggest is the reference (a 95 % quantile of 3 values is just the maximum).
  function yearRef(kms, floor) {
    const max = Math.max(0, ...kms);
    return max > 0 ? Math.max(floor, max) : null;
  }

  // Time extent: the sport's own activities plus one week on each side. HR extent spans all
  // sports (all), so the shared HR filter means the same in each. The y extent ends shortly
  // after the sport's slowest 2 % (s.slowPad), so walking breaks or GPS glitches don't squeeze
  // every real activity into a thin band. s: the sport's step, pad, slowPad and inverse.
  function computeBounds(runs, all, s) {
    let tMin = Infinity, tMax = -Infinity, hMin = Infinity, hMax = -Infinity;
    for (const r of runs) {
      if (r.t < tMin) tMin = r.t;
      if (r.t > tMax) tMax = r.t;
    }
    for (const r of all) {
      if (!(r.hr > 0)) continue; // body days have no heart rate
      if (r.hr < hMin) hMin = r.hr;
      if (r.hr > hMax) hMax = r.hr;
    }
    if (!(hMax >= hMin)) { hMin = 100; hMax = 180; }
    const v = runs.map((r) => r.pace).sort((a, b) => a - b);
    // Rounded to the step; the epsilon keeps 5.9999999 from rounding up a whole step.
    const down = (x) => Math.floor(x / s.step + 1e-9) * s.step;
    const up = (x) => Math.ceil(x / s.step - 1e-9) * s.step;
    let pace;
    if (s.inverse) {
      const slowest = Math.min(v[v.length - 1], quantile(v, 0.98) + s.slowPad);
      pace = [down(v[0] - s.pad), up(slowest + s.pad)];
    } else {
      const slowest = Math.max(v[0], quantile(v, 0.02) - s.slowPad);
      pace = [down(slowest - s.pad), up(v[v.length - 1] + s.pad)];
    }
    return {
      t: [tMin - 7 * DAY, tMax + 7 * DAY],
      pace: [Math.max(0, pace[0]), pace[1]],
      hr: [Math.floor(hMin) - 1, Math.ceil(hMax) + 1],
    };
  }

  // Re-express a window in the new axis bounds. A window touching an edge stays pinned to it
  // (newly synced runs appear, another sport shows its own end) and keeps its width in values.
  function rebaseWindow(pct, oldBounds, newBounds) {
    const [v0, v1] = windowValues(pct, oldBounds);
    const span = newBounds[1] - newBounds[0];
    const toPct = (v) => Math.max(0, Math.min(100, ((v - newBounds[0]) / span) * 100));
    const pinLo = pct[0] <= 0;
    const pinHi = pct[1] >= 100;
    const width = ((v1 - v0) / span) * 100;
    let start = toPct(v0);
    let end = toPct(v1);
    if (pinLo && pinHi) return [0, 100];
    if (pinHi) { end = 100; start = Math.max(0, 100 - width); }
    else if (pinLo) { start = 0; end = Math.min(100, width); }
    return end > start ? [start, end] : [0, 100];
  }

  // Running y value: GAP or real pace as set, each falling back to the other if missing.
  function pickPace(real, gap, useGap) {
    const ok = (v) => Number.isFinite(v) && v > 0;
    if (useGap) return ok(gap) ? gap : real;
    return ok(real) ? real : gap;
  }

  function optionalNumber(v) {
    const n = Number(v);
    return v != null && Number.isFinite(n) ? n : null;
  }

  // API activities -> chart activities. `pace` is the sport's y metric: run (grade adjusted) pace,
  // bike km/h, swim min/100 m. sports: {key: {one}}; activities without id, time, HR or y value
  // are left out.
  function parseRuns(payload, sports, useGap) {
    return payload.runs
      .map((r) => {
        const sport = sports[r.sport] ? r.sport : "run";
        const real = Number(r.pace_min_km);
        const gap = Number(r.gap_min_km);
        const metric = sport === "bike" ? Number(r.speed_kmh)
          : sport === "swim" ? Number(r.pace_min_100m)
          : pickPace(real, gap, useGap);
        return {
          id: r.id,
          sport,
          t: Date.parse(r.start),
          hr: optionalNumber(r.avg_hr),
          pace: metric,
          realPace: real,
          gapPace: Number.isFinite(gap) && gap > 0 ? gap : real,
          name: r.name || sports[sport].one,
          distance: Number(r.distance_km) || 0,
          duration: Number(r.duration_min) || 0,
          // Garmin values, missing on some devices and activities.
          vo2max: optionalNumber(r.vo2max),
          teAerobic: optionalNumber(r.te_aerobic),
          // Garmin's seconds per HR zone 1-5 (its own zones), null when Garmin has none.
          zoneS: Array.isArray(r.zone_s) && r.zone_s.length === 5 && r.zone_s.every((v) => Number.isFinite(v) && v >= 0) ? r.zone_s : null,
          load: optionalNumber(r.training_load),
          elevation: optionalNumber(r.elevation_m),
          calories: optionalNumber(r.calories),
          maxHr: optionalNumber(r.max_hr),
          cadence: optionalNumber(r.cadence), // run: steps/min, bike: rpm
          stride: optionalNumber(r.stride_m),
          power: optionalNumber(r.power_w),
          swolf: optionalNumber(r.swolf),
          gct: optionalNumber(r.gct_ms),
          // Air temperature at place and time from weather data (runs, rides); in open water the
          // watch's own sensor (mean of min and max), which measures the water there.
          temp: sport === "swim"
            ? (r.temp_min != null && r.temp_max != null && Number.isFinite(Number(r.temp_min)) && Number.isFinite(Number(r.temp_max))
              ? (Number(r.temp_min) + Number(r.temp_max)) / 2 : null)
            : optionalNumber(r.air),
          // Garmin's Leistungszustand (runs; fetched per activity from its details).
          pc: optionalNumber(r.pc),
          pcEnd: optionalNumber(r.pc_end),
          // Race prediction: Garmin's activity type (indoor vs. outdoor), race flag, multisport race id.
          type: typeof r.type === "string" ? r.type : null,
          race: r.race === true,
          multi: typeof r.multi === "string" && r.multi ? r.multi : null,
        };
      })
      .filter((r) => r.id != null && Number.isFinite(r.t) && r.hr > 0 && Number.isFinite(r.pace) && r.pace > 0);
  }

  // Implausible activities per sport, by the y metric: farther from the sport's median than
  // k robust standard deviations (1.4826 * MAD) and at least `minRel` of the median. Catches a
  // watch left running (1.4 km at 36 min/km) or a GPS jump without touching easy or fast days.
  // Sports with fewer than `minN` activities are left alone. -> Set of the outlier activities.
  function outliers(runs, k = 5, minRel = 0.3, minN = 8) {
    const out = new Set();
    const bySport = {};
    for (const r of runs) (bySport[r.sport] = bySport[r.sport] || []).push(r);
    for (const rs of Object.values(bySport)) {
      if (rs.length < minN) continue;
      const m = median(rs.map((r) => r.pace));
      const mad = median(rs.map((r) => Math.abs(r.pace - m)));
      const limit = Math.max(k * 1.4826 * mad, minRel * m);
      for (const r of rs) if (Math.abs(r.pace - m) > limit) out.add(r);
    }
    return out;
  }

  // Strip rows below the plot: {week: {y, h}, ...} for the switched-on units, below: their total
  // height. strips: [{unit, h}], on(unit), scale: the grip's factor; rows are at least 4 px.
  function stripRows(strips, on, scale, gap, rowGap) {
    const rows = {};
    let y = gap;
    for (const x of strips) {
      if (!on(x.unit)) continue;
      const h = Math.max(4, Math.round(x.h * scale));
      rows[x.unit] = { y, h };
      y += h + rowGap;
    }
    rows.below = y - rowGap;
    return rows;
  }

  // Bubble size by the number of activities in a cluster.
  function symbolSize(value) {
    const n = value[2];
    return n <= 1 ? 9 : Math.min(36, 9 + 3.4 * Math.sqrt(n - 1));
  }

  function segmentDistance(x, y, a, b) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = dx * dx + dy * dy;
    const f = len > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len)) : 0;
    return Math.hypot(x - a[0] - f * dx, y - a[1] - f * dy);
  }

  // The line under the pointer: lines = [{id, pts: [[x, y, radius], ...]}] in px. A point under the
  // pointer wins over any line crossing it; otherwise the closest line within `tolerance`.
  function lineAt(lines, x, y, tolerance) {
    let best = null;
    let bestD = Infinity; // negative: inside a point
    for (const { id, pts } of lines) {
      for (const p of pts) {
        const d = Math.hypot(x - p[0], y - p[1]) - p[2];
        if (d <= 0 && d - 1e6 < bestD) { best = id; bestD = d - 1e6; }
      }
      for (let i = 1; bestD > 0 && i < pts.length; i++) {
        const d = segmentDistance(x, y, pts[i - 1], pts[i]);
        if (d <= tolerance && d < bestD) { best = id; bestD = d; }
      }
    }
    return best == null ? null : { id: best, onPoint: bestD < 0 };
  }

  function hexToRgb(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  // Position x in [0, 1] on a colour ramp -> [r, g, b].
  function rampAt(ramp, x) {
    const p = Math.max(0, Math.min(1, x)) * (ramp.length - 1);
    const i = Math.min(ramp.length - 2, Math.floor(p));
    const lo = hexToRgb(ramp[i]);
    const hi = hexToRgb(ramp[i + 1]);
    const f = p - i;
    return lo.map((v, k) => Math.round(v + (hi[k] - v) * f));
  }

  // HSL of [r, g, b] (h in degrees, s and l in [0, 1]) and back to "#rrggbb".
  function rgbToHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    if (d === 0) return [0, 0, l];
    const sat = d / (1 - Math.abs(2 * l - 1));
    let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
    return [h < 0 ? h + 360 : h, sat, l];
  }

  function hslToHex([h, sat, l]) {
    const c = (1 - Math.abs(2 * l - 1)) * sat;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return `#${[r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, "0")).join("")}`;
  }

  // A ramp with `steps` colours between each pair of stops, interpolated along the hue (shortest
  // way round). Charts blend neighbouring colours in RGB, where blue and yellow meet in a muddy
  // grey; through the hue the way leads over cyan and green and stays clear.
  function hueRamp(stops, steps = 4) {
    const out = [];
    for (let i = 0; i < stops.length - 1; i++) {
      const a = rgbToHsl(hexToRgb(stops[i]));
      const b = rgbToHsl(hexToRgb(stops[i + 1]));
      // A grey stop (Garmin's Z1) has no hue of its own: take its neighbour's, so grey -> blue
      // only gains colour instead of running round the wheel over magenta.
      if (a[1] < 0.12) a[0] = b[0];
      if (b[1] < 0.12) b[0] = a[0];
      let dh = b[0] - a[0];
      if (dh > 180) dh -= 360;
      if (dh < -180) dh += 360;
      out.push(stops[i].toLowerCase());
      for (let k = 1; k <= steps; k++) {
        const f = k / (steps + 1);
        // A little less saturation inside a transition: no neon between the stops.
        const calm = 1 - 0.3 * Math.sin(Math.PI * f);
        out.push(hslToHex([(a[0] + dh * f + 360) % 360, (a[1] + (b[1] - a[1]) * f) * calm, a[2] + (b[2] - a[2]) * f]));
      }
    }
    out.push(stops[stops.length - 1].toLowerCase());
    return out;
  }

  // One gradient per HR zone [low, middle, high] from the zone colours [below Z1, Z1 .. Z5]: the
  // zone's own colour in the middle, leaning towards its neighbours at both ends (40 % of the way
  // along the hue), so zones stay apart and a colour still shows how high the HR lies. The ends
  // have no neighbour: below Z1 starts darker, Z5 runs into a deep crimson.
  function zoneRamps(stops, lean = 0.4) {
    const hsl = stops.map((c) => rgbToHsl(hexToRgb(c)));
    const first = hsl[0];
    const last = hsl[hsl.length - 1];
    const ends = [[first[0], first[1], first[2] * 0.7], ...hsl, [last[0] - 40, last[1] * 0.9, last[2] * 0.7]];
    const mix = (a, b) => {
      let [ha, hb] = [a[0], b[0]];
      if (a[1] < 0.12) ha = hb; // grey has no hue of its own
      else if (b[1] < 0.12) hb = ha;
      const dh = ((hb - ha + 540) % 360) - 180;
      return hslToHex([(ha + dh * lean + 360) % 360, a[1] + (b[1] - a[1]) * lean, a[2] + (b[2] - a[2]) * lean]);
    };
    return stops.map((c, i) => [mix(ends[i + 1], ends[i]), c.toLowerCase(), mix(ends[i + 1], ends[i + 2])]);
  }

  // Where an HR lies in band i (0 = lower edge, 1 = upper). The open bands (below Z1, Z5) count as
  // wide as their neighbour.
  function zonePos(bands, i, hr) {
    let { lo, hi } = bands[i];
    if (!Number.isFinite(lo)) lo = hi - (bands[i + 1].hi - bands[i + 1].lo);
    if (!Number.isFinite(hi)) hi = lo + (bands[i - 1].hi - bands[i - 1].lo);
    return Math.max(0, Math.min(1, (hr - lo) / (hi - lo)));
  }

  // Strip colour: km relative to the reference on the ramp; null (no cell colour) without km.
  function volumeColor(km, ref, ramp) {
    if (!(km > 0)) return null;
    return rampAt(ramp, km / (ref || 1));
  }

  // --- Triathlon: three lanes, hours per sport ---

  // Lanes stacked in the plot area [top, height - bottom] with gap px between them: [{top, height}].
  function lanes(top, bottom, height, n, gap) {
    const h = Math.max(24, (height - top - bottom - (n - 1) * gap) / n);
    return Array.from({ length: n }, (_, i) => ({ top: top + i * (h + gap), height: h }));
  }

  // Hours per sport in each block [{start, end}] (blocks sorted, gapless): [{run, bike, swim}].
  function sportHours(blocks, runs, sports) {
    const out = blocks.map(() => Object.fromEntries(sports.map((k) => [k, 0])));
    for (const r of runs) {
      if (!(r.duration > 0) || !sports.includes(r.sport)) continue;
      let lo = 0, hi = blocks.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (r.t < blocks[mid].start) hi = mid - 1;
        else if (r.t >= blocks[mid].end) lo = mid + 1;
        else { out[mid][r.sport] += r.duration / 60; break; }
      }
    }
    return out;
  }

  // Hours with one decimal below 10 ("6,5"), whole above ("12").
  function hoursText(h) {
    return h > 0 && h < 10 ? n1.format(h) : n0.format(h);
  }

  // --- Time presets (Woche … Jahr) ---

  function shiftUnit(t, unit, n) {
    if (unit === "week") return Trends.shiftDays(t, 7 * n);
    return Trends.shiftMonths(t, n * { month: 1, quarter: 3, year: 12 }[unit]);
  }

  // A preset block {unit, anchor: [start, end), n}: its range n units after the anchor.
  function blockRange(b, n = b.n) {
    return [shiftUnit(b.anchor[0], b.unit, n), shiftUnit(b.anchor[1], b.unit, n)];
  }

  // Where the presets end: the end of today, or the last day of the axis (axisEnd) if earlier.
  function presetEnd(now, axisEnd) {
    const d = new Date(now);
    d.setHours(24, 0, 0, 0);
    if (d.getTime() <= axisEnd) return d.getTime();
    const e = new Date(axisEnd);
    e.setHours(0, 0, 0, 0);
    return e.getTime();
  }

  // An arrow step is possible while the range still touches the data (axis [t0, ...]) and does
  // not start after the presets' end.
  function canStep(b, dir, axisStart, end) {
    const [a, z] = blockRange(b, b.n + dir);
    return dir < 0 ? z > axisStart : a < end;
  }

  function quarterName(t, short) {
    const d = new Date(t);
    return `Q${Math.floor(d.getMonth() / 3) + 1} ${short ? String(d.getFullYear()).slice(2) : d.getFullYear()}`;
  }

  // "KW 49 · 26", "Dez 2026", "Q4 2026", "2026" for calendar blocks; "04.11.–03.12." otherwise.
  function blockLabel(b) {
    const [a, z] = blockRange(b);
    const d = new Date(a);
    if (b.calendar) {
      if (b.unit === "week") {
        const w = Cluster.isoWeek(a);
        return `KW ${w.week} · ${String(w.year).slice(2)}`;
      }
      if (b.unit === "month") return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
      if (b.unit === "quarter") return quarterName(a);
      return String(d.getFullYear());
    }
    const f = b.unit === "year" ? shortDate : dayMonth;
    return `${f.format(a)}–${f.format(z - DAY / 2)}`;
  }

  // Phones: the rolling year as months ("Nov 25–Nov 26"), the rest as on wide screens (null).
  function blockLabelShort(b) {
    if (b.calendar || b.unit !== "year") return null;
    const m = (t) => { const d = new Date(t); return `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`; };
    const [a, z] = blockRange(b);
    return `${m(a)}–${m(z - DAY / 2)}`;
  }

  // --- "Entwicklung": figure values and changes ---

  const UNITS = { load: "", elevation: "m" };

  // [value, unit] of a figure value. info: the sport's fmt and unit (the y metric).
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

  // Text of the change c (Trends.change), e.g. "+6,2 %", "0:08 schneller", "+1,3 km/h", "+5 Pkt.".
  // A change that rounds to zero in the figure's own format reads "unverändert". A change within
  // the usual scatter (c.level) still shows its size; the tile marks it with "≈" and no colour.
  function changeText(f, c, info) {
    if (show(f, Math.abs(c.diff), info)[0].replace(/[^1-9]/g, "") === "") return "unverändert";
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

  // How a change is marked everywhere: arrow, text and class. Pace: the arrow points up when
  // faster, like the chart (faster on top). Within the usual scatter: "≈" and no colour.
  function changeMark(f, c, info) {
    const text = changeText(f, c, info);
    const same = text === "unverändert";
    const up = f.format === "metric" && info.inverse ? c.diff < 0 : c.diff > 0;
    return {
      text,
      arrow: same ? "=" : c.level ? "≈" : up ? "▲" : "▼",
      cls: !same && c.good === true ? "is-good" : !same && c.good === false ? "is-bad" : "is-neutral",
      scatter: Boolean(c.level) && !same,
    };
  }

  // Bin [start, end) as "01.12." or "01.12.–07.12.".
  function binText([a, b]) {
    const last = b - DAY / 2;
    return dayMonth.format(a) === dayMonth.format(last) ? dayMonth.format(a) : `${dayMonth.format(a)}–${dayMonth.format(last)}`;
  }

  // Hover over sparkline point v of bin [a, b): what the tile then says. ref: the figure's
  // sparkRef, the comparison's normal level (sums: its weekly average; else its value), the same
  // for every point, so the comparison is always meaningful whatever its length. short: the
  // comparison's name ("Basis", "Vorjahr" ...). Returns {first, second, cls}.
  function hoverText(f, v, ref, info, short, bin) {
    let first = "kein Vergleich";
    let cls = "is-neutral";
    if (v != null && ref != null) {
      const c = Trends.change({ value: v, prev: ref, better: f.better, level: false });
      const text = changeText(f, c, info);
      const up = f.format === "metric" && info.inverse ? c.diff < 0 : c.diff > 0;
      first = `${text === "unverändert" ? "=" : up ? "▲" : "▼"} ${text}`;
      if (text !== "unverändert") cls = c.good === true ? "is-good" : c.good === false ? "is-bad" : "is-neutral";
    }
    // Sums are per week; a bin of several weeks says so.
    const perWeek = f.sum && bin[1] - bin[0] > 8 * DAY ? " (je Woche)" : "";
    // A weekly average of a count (3,6 activities) needs its decimal.
    const refValue = f.format === "num0" && f.sum && Math.abs(ref) < 10 ? n1.format(ref) : ref == null ? "" : show(f, ref, info)[0];
    const refText = ref == null ? "" : f.refWeekly || f.sum ? ` · ${short} Ø ${refValue} je Woche` : ` · ${short} ${refValue}`;
    return { first, second: `${binText(bin)}${perWeek}${refText}`, cls };
  }

  // --- "Entwicklung" timeline: month axis and the date pills above it ---

  // Month starts in [t0, t1] for an axis `width` px wide. Labels every `step` months (1, 2, 3, 6
  // or 12, the smallest that leaves ~minGap px per label); January shows the year instead of
  // "Jan". The year a timeline starts in is pinned at its left edge unless a January is close
  // by, and month labels that would run into it are left out. Ticks without label: tick only.
  // -> [{t, label|null, year: bool}]
  function monthTicks(t0, t1, width, minGap = 30) {
    if (!(t1 > t0) || !(width > 0)) return [];
    const perMonth = (width * 30.44 * DAY) / (t1 - t0);
    const step = [1, 2, 3, 6, 12].find((s) => s * perMonth >= minGap) || 12;
    const px = (t) => ((t - t0) / (t1 - t0)) * width;
    const out = [];
    const start = new Date(t0);
    let y = start.getFullYear();
    let m = start.getMonth() + 1;
    if (m === 12) { m = 0; y += 1; }
    for (let t = new Date(y, m, 1).getTime(); t <= t1; t = new Date(y, ++m, 1).getTime()) {
      const d = new Date(t);
      const month = d.getMonth();
      const year = month === 0;
      const labelled = year || month % step === 0;
      out.push({ t, label: labelled ? (year ? String(d.getFullYear()) : MONTHS[month]) : null, year });
    }
    const firstYear = out.find((k) => k.year);
    if (!firstYear || px(firstYear.t) > 44) {
      for (const k of out) if (k.label && !k.year && px(k.t) < 36) k.label = null;
      out.unshift({ t: t0, label: String(start.getFullYear()), year: true, pinned: true });
    }
    // Left to right, a month label that would run into the label before it or into the next
    // year goes (years stay); widths are estimates: "2025" ~32 px, "Okt" ~22 px at the axis' font.
    const wide = (k) => (k.year ? 34 : 24);
    const labelled = out.filter((k) => k.label);
    let prev = null;
    labelled.forEach((k, i) => {
      if (!k.year) {
        const next = labelled.slice(i + 1).find((n) => n.year);
        if ((prev && px(k.t) - px(prev.t) < wide(prev)) || (next && px(next.t) - px(k.t) < wide(k))) { k.label = null; return; }
      }
      prev = k;
    });
    return out;
  }

  // What the main chart shows: the window (and the comparison, when it is on) with `pad` of
  // their span on each side (`padEnd` after it), inside the axis [lo, hi]. -> [a, b]
  function viewRange(win, cmp, axis, pad = 0.05, padEnd = pad) {
    let a = win[0];
    let b = win[1];
    if (cmp) { a = Math.min(a, cmp[0]); b = Math.max(b, cmp[1]); }
    return [Math.max(axis[0], a - (b - a) * pad), Math.min(axis[1], b + (b - a) * padEnd)];
  }

  // The chart's time axis: the data's range with 5 % of it before and a small future after it
  // (12 %, at most 8 weeks: room for the trend's label), so the padded view of a window at the
  // data's edge still fits. The same whether the trend is on or not.
  const FUTURE_PAD = 0.12;
  const FUTURE_MAX = 56 * DAY;
  function axisRange(t) {
    const span = t[1] - t[0];
    return [t[0] - span * 0.05, t[1] + Math.min(FUTURE_MAX, span * FUTURE_PAD)];
  }

  // The plot moved by hand from view `from` to `to` (drag or pinch on the plot): the window
  // follows the same move and zoom. -> new window [a, b]
  function followView(win, from, to) {
    const k = (to[1] - to[0]) / (from[1] - from[0]);
    return [to[0] + (win[0] - from[0]) * k, to[0] + (win[1] - from[0]) * k];
  }

  // --- Analysis lines under the cluster buttons ---

  // Theil-Sen line through points [[t, y], ...]: the median of all pairwise slopes, robust against
  // single outliers (an interval run, a GPS glitch). Above `cap` points an even sample is used.
  // -> {slope (y per ms), at(t)} or null below 3 points / without a time span.
  function theilSen(points, cap = 160) {
    let pts = points.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (pts.length > cap) {
      const step = pts.length / cap;
      pts = Array.from({ length: cap }, (_, i) => pts[Math.floor(i * step)]);
    }
    if (pts.length < 3) return null;
    const slopes = [];
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const dx = pts[j][0] - pts[i][0];
        if (dx !== 0) slopes.push((pts[j][1] - pts[i][1]) / dx);
      }
    }
    if (!slopes.length) return null;
    const slope = median(slopes);
    const intercept = median(pts.map((p) => p[1] - slope * p[0]));
    return { slope, at: (t) => intercept + slope * t };
  }

  function median(list) {
    const v = list.slice().sort((a, b) => a - b);
    const m = v.length >> 1;
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  }

  // Rolling median for a smooth curve: at every Monday from the first to the last point, the
  // median of the points within ±half (default two weeks, so four weeks wide). Fewer than `min`
  // points there: a gap (null), so long breaks are not bridged. -> [[t, y | null], ...]
  function rollingMedian(points, half = 14 * DAY, min = 2) {
    const pts = points.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])).sort((a, b) => a[0] - b[0]);
    if (pts.length < min) return [];
    const out = [];
    const d = new Date(pts[0][0]);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    let lo = 0;
    let hi = 0;
    for (let t = d.getTime(); t <= pts[pts.length - 1][0] + 7 * DAY; d.setDate(d.getDate() + 7), t = d.getTime()) {
      while (lo < pts.length && pts[lo][0] < t - half) lo++;
      while (hi < pts.length && pts[hi][0] <= t + half) hi++;
      const inside = pts.slice(lo, hi).map((p) => p[1]);
      out.push([t, inside.length >= min ? median(inside) : null]);
    }
    // No gaps at the ends.
    while (out.length && out[0][1] == null) out.shift();
    while (out.length && out[out.length - 1][1] == null) out.pop();
    return out;
  }

  // Trend per month (30 days) as text: pace-like units in seconds ("−4 s/km pro Monat"), speeds
  // with one decimal ("+0,3 km/h pro Monat"). slope: y per ms; unit: the sport's axis unit.
  // Trend per month: absolute (paces in seconds) and, with `base` (the trend's value at the window's
  // end), relative in percent of it. "+0,5 W · +0,2 % pro Monat"
  function slopeText(slope, inverse, unit, base = null) {
    const perMonth = slope * 30 * DAY;
    const sign = (x, text) => `${x > 0 && !/^0(,0)?$/.test(text) ? "+" : x < 0 && !/^0(,0)?$/.test(text) ? "−" : "±"}${text}`;
    let abs;
    if (inverse && /^min\//.test(unit)) { // paces in seconds; other "smaller is better" values as they are
      const sec = Math.round(perMonth * 60);
      abs = `${sign(sec, String(Math.abs(sec)))} s/${unit.replace(/^min\//, "")}`;
    } else {
      abs = `${sign(perMonth, n1.format(Math.abs(perMonth)))}${unit ? ` ${unit}` : ""}`;
    }
    if (Number.isFinite(base) && Math.abs(base) > 1e-9) {
      const pct = (perMonth / Math.abs(base)) * 100;
      abs += ` · ${sign(pct, n1.format(Math.abs(pct)))} %`;
    }
    return `${abs} pro Monat`;
  }


  // A view set by hand that must show `need` [a, b]: moved just far enough (and widened only if
  // too short), inside the axis. -> [a, b]
  function keepVisible(v, need, axis) {
    let [a, b] = v;
    if (need[0] < a) { b -= a - need[0]; a = need[0]; }
    if (need[1] > b) { a += need[1] - b; b = need[1]; }
    if (need[0] < a) a = need[0];
    // Past an end of the axis: shifted back in (length kept where it fits).
    if (a < axis[0]) { b = Math.min(axis[1], b + axis[0] - a); a = axis[0]; }
    if (b > axis[1]) { a = Math.max(axis[0], a - (b - axis[1])); b = axis[1]; }
    return [a, b];
  }

  // "26.05.–26.08.26": the year once when both ends share it (short enough for two pills on a
  // phone), else "20.11.25–26.11.26".
  function rangeText(a, b) {
    const sameYear = new Date(a).getFullYear() === new Date(b).getFullYear();
    return `${sameYear ? dayMonth.format(a) : shortDate.format(a)}–${shortDate.format(b)}`;
  }

  // Length of a range in whole weeks: "33 Wochen", "1 Woche"; under a week in days ("3 Tage").
  function weeksText(a, b) {
    const days = Math.round((b - a) / DAY);
    if (days < 7) return `${days} ${days === 1 ? "Tag" : "Tage"}`;
    const weeks = Math.round(days / 7);
    return `${weeks} ${weeks === 1 ? "Woche" : "Wochen"}`;
  }

  // Every shown time range with its length: "21.04.–08.12.26 (33 Wochen)".
  function spanText(a, b) {
    return `${rangeText(a, b)} (${weeksText(a, b)})`;
  }

  // Pills above the timeline, each centred over its band as far as it can be: kept inside
  // [0, width] and apart by `gap`, pushed apart evenly when they meet. items: [{center, w}] in
  // their left-to-right order. -> lefts, or null when they don't fit side by side.
  function pillLayout(items, width, gap = 8) {
    const total = items.reduce((s, it) => s + it.w, 0) + gap * (items.length - 1);
    if (total > width) return null;
    const want = items.map((it) => Math.max(0, Math.min(width - it.w, it.center - it.w / 2)));
    const n = items.length;
    const after = (l, i) => l[i - 1] + items[i - 1].w + gap;
    // Each overlap resolved once by pushing right and once by pushing left; the mean of both
    // splits it evenly and keeps every gap. Then the edges: back inside, pushing the others along.
    const right = want.slice();
    for (let i = 1; i < n; i++) right[i] = Math.max(right[i], after(right, i));
    const left = want.slice();
    for (let i = n - 2; i >= 0; i--) left[i] = Math.min(left[i], left[i + 1] - gap - items[i].w);
    const out = want.map((_, i) => (left[i] + right[i]) / 2);
    for (let i = n - 1; i >= 0; i--) out[i] = Math.min(out[i], (i === n - 1 ? width : out[i + 1] - gap) - items[i].w);
    for (let i = 0; i < n; i++) out[i] = Math.max(out[i], i === 0 ? 0 : after(out, i));
    return out;
  }

  // Trend through the window, of a kind: "linear" (Theil-Sen, robust), "quad" (least-squares
  // parabola) or "log" (saturation: y = a + b * ln(1 + days / 30), fast change that flattens).
  // -> {at(t), slopeAt(t)} with the slope in units per ms, or null for too few points.
  function fitTrend(points, kind = "linear") {
    const pts = points.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (kind === "linear" || pts.length < 4) {
      const l = theilSen(pts);
      return l && { at: l.at, slopeAt: () => l.slope };
    }
    const t0 = pts[0][0];
    const D = 864e5;
    if (kind === "log") {
      const S = 30 * D;
      const f = (t) => Math.log(1 + Math.max(0, t - t0) / S);
      const ls = leastSquares(pts.map((p) => [f(p[0]), p[1]]), 1);
      if (!ls) return null;
      return { at: (t) => ls[0] + ls[1] * f(t), slopeAt: (t) => ls[1] / (S + Math.max(0, t - t0)) };
    }
    const span = pts[pts.length - 1][0] - t0 || D;
    const x = (t) => (t - t0) / span;
    const ls = leastSquares(pts.map((p) => [x(p[0]), p[1]]), 2);
    if (!ls) return null;
    return { at: (t) => ls[0] + ls[1] * x(t) + ls[2] * x(t) ** 2, slopeAt: (t) => (ls[1] + 2 * ls[2] * x(t)) / span };
  }

  // Polynomial least squares of a degree (1 or 2) by the normal equations: [c0, c1, (c2)].
  function leastSquares(pts, degree) {
    const n = degree + 1;
    const A = Array.from({ length: n }, () => new Array(n + 1).fill(0));
    for (const [x, y] of pts) {
      const pw = [1, x, x * x, x * x * x, x * x * x * x];
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) A[i][j] += pw[i + j];
        A[i][n] += pw[i] * y;
      }
    }
    for (let c = 0; c < n; c++) {
      let piv = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
      if (Math.abs(A[piv][c]) < 1e-12) return null;
      [A[c], A[piv]] = [A[piv], A[c]];
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const f = A[r][c] / A[c][c];
        for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k];
      }
    }
    return A.map((row, i) => row[n] / row[i]);
  }

  // Forecast from the window's trend: the robust slope (realistic) plus/minus its standard error
  // (optimistic: the better side, pessimistic: the worse; better = smaller on an inverse axis).
  // -> {start: [t, y], slope: {opt, real, pess}} or null.
  function forecast(points, end, inverse) {
    const pts = points.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    const l = theilSen(pts);
    if (!l || pts.length < 3) return null;
    const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    let sxx = 0;
    let sse = 0;
    for (const p of pts) { sxx += (p[0] - mx) ** 2; sse += (p[1] - l.at(p[0])) ** 2; }
    const se = sxx > 0 ? Math.sqrt(sse / (pts.length - 2) / sxx) : 0;
    const lo = l.slope - se;
    const hi = l.slope + se;
    return { start: [end, l.at(end)], slope: { real: l.slope, opt: inverse ? lo : hi, pess: inverse ? hi : lo } };
  }

  // y axis fitted to the shown values: a margin of padTop of the span at the visual top and
  // padBottom at the visual bottom (an inverse axis, pace, has its small values on top).
  // minSpan keeps a lone value from collapsing the axis; the result stays within clamp [lo, hi].
  function fitRange(values, inverse, clamp, minSpan = 0, padTop = 0.05, padBottom = 0.1) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of values) if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (!(hi >= lo)) return clamp ? clamp.slice() : null;
    if (hi - lo < minSpan) { const m = (lo + hi) / 2; lo = m - minSpan / 2; hi = m + minSpan / 2; }
    const span = hi - lo;
    const below = (inverse ? padTop : padBottom) * span; // under the smallest value
    const above = (inverse ? padBottom : padTop) * span;
    let a = lo - below;
    let b = hi + above;
    if (clamp) { a = Math.max(clamp[0], a); b = Math.min(clamp[1], b); }
    return [a, b];
  }

  // --- Bars in the time lanes (view frame, window, comparison): double click and wheel ---

  // Double click on a bar: in = half its length around the clicked time `at` (at least `min`);
  // the same double click again (bar unchanged since, or only moved) = out to the length before.
  // memo: what the last zoom-in left ({ from, to }) or null. -> { range, memo }
  function zoomBar(range, at, memo, bounds, min, factor = 0.5) {
    const [a, b] = range;
    const len = b - a;
    const tol = (x) => Math.max(DAY / 2, x * 0.02);
    if (memo && Math.abs(len - (memo.to[1] - memo.to[0])) <= tol(len)) {
      // Not moved: exactly back; moved: the old length around the current middle.
      if (Math.abs(a - memo.to[0]) <= tol(len)) return { range: memo.from.slice(), memo: null };
      const l = Math.min(memo.from[1] - memo.from[0], bounds[1] - bounds[0]);
      const s = Math.min(bounds[1] - l, Math.max(bounds[0], (a + b) / 2 - l / 2));
      return { range: [s, s + l], memo: null };
    }
    const l = Math.max(min, len * factor);
    if (l >= len) return { range: range.slice(), memo: null };
    const x = Math.min(b, Math.max(a, at));
    const s = x - (x - a) * (l / len);
    const out = [s, s + l];
    return { range: out, memo: { from: range.slice(), to: out } };
  }

  // Double click on a time bar: out to the whole range, again = back to the length before.
  // memo: the range before, or null. -> { range, memo }
  function wholeBar(range, memo, bounds) {
    const all = range[0] <= bounds[0] + DAY / 2 && range[1] >= bounds[1] - DAY / 2;
    return all ? { range: (memo || range).slice(), memo: null } : { range: bounds.slice(), memo: range.slice() };
  }

  // Wheel over a lane: the bar moves by dt (ms), length kept, inside bounds.
  function shiftBar(range, dt, bounds) {
    const len = range[1] - range[0];
    if (len >= bounds[1] - bounds[0]) return range.slice();
    const s = Math.min(bounds[1] - len, Math.max(bounds[0], range[0] + dt));
    return [s, s + len];
  }

  // Finest of the time units (fine to coarse) whose periods are at least minGap px wide, else the
  // coarsest one; null when even that would be a hatching (or without units).
  const UNIT_DAYS = { week: 7, month: 28, quarter: 90, year: 365 };
  function gridUnit(units, pxPerMs, minGap) {
    const px = (u) => UNIT_DAYS[u] * DAY * pxPerMs;
    const last = units[units.length - 1];
    return units.find((u) => px(u) >= minGap) || (last && px(last) >= 6 ? last : null);
  }

  const api = {
    DAY, gridUnit, MONTHS, fmtPace, windowValues, pctOf, quantile, stripRef, yearRef, computeBounds, rebaseWindow,
    pickPace, optionalNumber, parseRuns, outliers, stripRows, symbolSize, lineAt, hexToRgb, rampAt, hueRamp, zoneRamps, zonePos, volumeColor,
    shiftUnit, blockRange, presetEnd, canStep, quarterName, blockLabel, blockLabelShort,
    show, changeText, changeMark, binText, hoverText, lanes, sportHours, hoursText, monthTicks, pillLayout, rangeText, weeksText, spanText, viewRange, axisRange, FUTURE_PAD, followView, keepVisible, theilSen, rollingMedian, slopeText, median, fitRange, fitTrend, forecast, zoomBar, wholeBar, shiftBar,
  };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.Calc = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
