// Goals ("Ziele"): target times per race or distance, how far the prediction is away from them and
// whether the trend gets there in time. Pure functions (unit tested) plus the list in localStorage
// (goes to the account like the settings). Tab and wizard: goals-view.js.
//
// A goal: {id, name, event, sport, km | legs: [swim, bike, run] km, date: "YYYY-MM-DD" | null,
//          target (s), parts: {swim, t1, bike, t2, run} (s, triathlon only), locks: [part], active,
//          course?: {bike?, run?: metres of climb, temp?: °C, group?: true}}
// event: key of a Prognose event, or "custom" for own distances. All times here in whole seconds;
// Prognose works in minutes.
(function (root) {
  "use strict";

  const DAY = 864e5;
  const P = root.Prognose || (typeof require === "function" ? require("./prognose.js") : null);
  const PARTS = ["swim", "t1", "bike", "t2", "run"];
  const SPORTS = ["tri", "run", "bike", "swim"];
  const MAX_GOALS = 30;
  const NAME_MAX = 40;
  const MAX_TIME = 99 * 3600 + 3599;
  const MIN_PART = 60; // a leg never shrinks below a minute (transitions may be set lower by hand)
  const TREND_DAYS = 84; // the trend: the prediction's last 12 weeks
  const MAX_CHANGE = 0.08; // carried on, the trend changes the time by at most 8 %
  const DEFAULT_SPREAD = 0.05; // band of predictions that bring none (Garmin's)
  // Without a prediction: easy starting values (min/km, km/h, min/100 m).
  const GENERIC = { run: 6, bike: 27, swim: 2.25 };

  const finite = (v) => typeof v === "number" && Number.isFinite(v);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // ---------------- distances ----------------

  const eventOf = (key) => P.EVENTS.find((e) => e.key === key) || null;
  const legsOf = (g) => (g.sport === "tri" ? g.legs : null);

  // The event to predict for a goal: a standard one, or one built from its own distances.
  function goalEvent(g) {
    const std = g.event !== "custom" && eventOf(g.event);
    if (std && !g.course) return std;
    const ev = { key: `goal-${g.id}`, label: g.name || distanceText(g), sport: g.sport };
    if (g.course) ev.course = g.course;
    if (std) return Object.assign({}, std, ev, { long: g.name ? distanceText(g) : undefined });
    return g.sport === "tri" ? Object.assign(ev, { legs: g.legs, kind: P.triKind(g.legs[2]) }) : Object.assign(ev, { km: g.km });
  }

  const num = (v) => String(+v.toFixed(2)).replace(".", ",");

  function distanceText(g) {
    const std = g.event !== "custom" && eventOf(g.event);
    if (std) return std.long || std.label;
    if (g.sport === "tri") return `${g.legs.map(num).join(" / ")} km`;
    return g.sport === "swim" && g.km < 10 ? `${Math.round(g.km * 1000)} m` : `${num(g.km)} km`;
  }

  // ---------------- stored list ----------------

  function validDate(v) {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const d = new Date(`${v}T12:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
  }

  // What is known about the race: climb per sport, temperature, riding in a group (bike races only).
  // -> null when nothing is, or for a swim.
  function validCourse(sport, raw) {
    if (!raw || typeof raw !== "object") return null;
    const out = {};
    for (const k of sport === "tri" ? ["bike", "run"] : ["run", "bike"].filter((s) => s === sport)) {
      if (finite(raw[k]) && raw[k] >= 0 && raw[k] <= 20000) out[k] = Math.round(raw[k]);
    }
    if (["tri", "run"].includes(sport) && finite(raw.temp) && raw.temp >= -20 && raw.temp <= 45) out.temp = Math.round(raw.temp);
    if (sport === "bike" && raw.group === true) out.group = true;
    return Object.keys(out).length ? out : null;
  }

  // "Rad 1.490 Hm · Laufen 118 Hm · 24 °C"
  function courseText(g) {
    const c = g.course;
    if (!c) return "";
    const hm = (v) => `${v.toLocaleString("de-DE")}\u00a0Hm`;
    return [
      c.bike != null && (g.sport === "tri" ? `Rad ${hm(c.bike)}` : hm(c.bike)),
      c.run != null && (g.sport === "tri" ? `Laufen ${hm(c.run)}` : hm(c.run)),
      c.temp != null && `${c.temp}\u00a0°C`.replace("-", "−"),
      c.group && "in der Gruppe",
    ].filter(Boolean).join(" · ");
  }

  const validKm = (v) => (finite(v) && v > 0 && v <= 1000 ? v : null);

  function normalizeGoal(raw) {
    if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !/^[a-z0-9]{1,16}$/.test(raw.id)) return null;
    const std = eventOf(raw.event);
    const sport = std ? std.sport : raw.sport;
    if (!SPORTS.includes(sport)) return null;
    const g = { id: raw.id, name: cleanName(raw.name), event: std ? std.key : "custom", sport, date: validDate(raw.date), active: raw.active !== false };
    const course = validCourse(sport, raw.course);
    if (course) g.course = course;
    if (sport === "tri") {
      const legs = std ? std.legs : Array.isArray(raw.legs) && raw.legs.length === 3 && raw.legs.every(validKm) ? raw.legs : null;
      if (!legs) return null;
      g.legs = legs.slice();
      const p = raw.parts;
      if (!p || !PARTS.every((k) => finite(p[k]) && p[k] >= 0 && p[k] <= MAX_TIME)) return null;
      g.parts = Object.fromEntries(PARTS.map((k) => [k, Math.round(p[k])]));
      g.locks = Array.isArray(raw.locks) ? PARTS.filter((k) => raw.locks.includes(k)) : ["t1", "t2"];
      g.target = sumParts(g.parts); // one truth: the parts
    } else {
      g.km = std ? std.km : validKm(raw.km);
      g.target = Math.round(raw.target);
      if (!g.km) return null;
    }
    return finite(g.target) && g.target >= MIN_PART && g.target <= MAX_TIME ? g : null;
  }

  function cleanName(v) {
    return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, NAME_MAX) : "";
  }

  // {show, list, weight}: show = the "Ziele" switch in Entwicklung (default on); weight: see below.
  function normalize(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const list = [];
    const ids = new Set();
    for (const r of Array.isArray(src.list) ? src.list : []) {
      const g = normalizeGoal(r);
      if (!g || ids.has(g.id)) continue;
      ids.add(g.id);
      list.push(g);
      if (list.length >= MAX_GOALS) break;
    }
    return { show: src.show !== false, list, weight: normalizeWeight(src.weight) };
  }

  // ---------------- target weight ----------------
  // The kilograms in use are settings.goalWeight (also entered in the card "Gewicht und Pace"), the
  // only place for them. Here is what belongs around it: name, date, and while the goal is switched
  // off its kilograms, which then are in nobody's use.

  const validKg = (v) => (finite(v) && v >= 30 && v <= 250 ? Math.round(v * 10) / 10 : null);

  function normalizeWeight(raw) {
    if (!raw || typeof raw !== "object") return null;
    const w = { name: cleanName(raw.name), date: validDate(raw.date), off: validKg(raw.off) };
    return w.name || w.date || w.off ? w : null;
  }

  // The weight goal as the tab shows it, null without one. kg: settings.goalWeight.
  function weightGoal(state, kg) {
    const w = state.weight || { name: "", date: null, off: null };
    const value = kg || w.off;
    return value ? { id: "weight", sport: "weight", name: w.name, date: w.date, kg: value, active: Boolean(kg) } : null;
  }

  const WEIGHT_TREND_DAYS = 42;
  const WEIGHT_STALE_DAYS = 21; // older: no statement about today
  const WEIGHT_WEEK = 0.01; // carried on, at most 1 % of the body weight per week
  const WEIGHT_BAND = 0.015; // "close": within 1.5 % of the target

  // trend: smoothed weight [[t, kg]] or null. Same shape as status() where it means the same;
  // gap in kg, sign as for times: > 0 still to go, whichever direction the goal lies in.
  function weightStatus(g, trend, now) {
    const days = g.date ? daysUntil(g.date, now) : null;
    const out = { today: null, at: null, gap: null, down: true, days, light: days != null && days < 0 ? "past" : null, race: null };
    const list = (trend || []).filter((p) => p[0] <= now);
    if (!list.length) return out;
    const [t, kg] = list[list.length - 1];
    out.at = t;
    if (now - t > WEIGHT_STALE_DAYS * DAY) return out;
    // Which way: from where the weight was at the start of the trend, so passing the target counts.
    const recent = list.filter((p) => p[0] > t - WEIGHT_TREND_DAYS * DAY);
    out.today = kg;
    out.down = g.kg <= recent[0][1];
    out.gap = out.down ? kg - g.kg : g.kg - kg;
    if (days == null || days < 0) return out;
    const mt = recent.reduce((s, p) => s + p[0], 0) / recent.length;
    const mk = recent.reduce((s, p) => s + p[1], 0) / recent.length;
    const long = recent.length >= 4 && t - recent[0][0] >= 14 * DAY;
    const slope = long ? recent.reduce((s, p) => s + (p[0] - mt) * (p[1] - mk), 0) / recent.reduce((s, p) => s + (p[0] - mt) ** 2, 0) : null; // kg per ms
    const ahead = Math.max(0, raceTime(g.date) - now);
    const cap = (WEIGHT_WEEK * kg * ahead) / (7 * DAY);
    const real = kg + clamp((slope || 0) * ahead, -cap, cap);
    out.race = { slope, real };
    const miss = out.down ? real - g.kg : g.kg - real;
    out.light = miss <= 0.05 ? "good" : miss <= g.kg * WEIGHT_BAND ? "close" : "bad";
    return out;
  }

  const kgText = (v) => `${v.toFixed(1).replace(".", ",")} kg`;

  function weightGapText(gap) {
    if (Math.abs(gap) < 0.05) return "im Ziel";
    return gap > 0 ? `${kgText(gap)} fehlen` : `${kgText(-gap)} über das Ziel hinaus`;
  }

  function newId(list) {
    const ids = new Set(list.map((g) => g.id));
    for (;;) {
      const id = `z${Math.floor(Math.random() * 36 ** 6).toString(36)}`;
      if (!ids.has(id)) return id;
    }
  }

  // Active goals, the next race first, goals without a date after them, past ones last.
  function sorted(list, today) {
    const rank = (g) => (!g.date ? 1 : g.date < today ? 2 : 0);
    return list.slice().sort((a, b) => rank(a) - rank(b) || (a.date && b.date ? (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) : 0));
  }

  // ---------------- split of a triathlon ----------------

  const sumParts = (p) => PARTS.reduce((s, k) => s + p[k], 0);

  // Shares `total` seconds among `keys` in the ratio of their weights, at least MIN_PART each,
  // whole seconds that add up exactly.
  function share(total, keys, weights) {
    const out = {};
    let open = keys.slice();
    let rest = total;
    for (;;) { // legs at their minimum drop out, the others share what is left
      const sum = open.reduce((s, k) => s + Math.max(1, weights[k]), 0);
      const low = open.filter((k) => (rest * Math.max(1, weights[k])) / sum < MIN_PART);
      if (!low.length || low.length === open.length) {
        let given = 0;
        open.forEach((k, i) => {
          out[k] = i === open.length - 1 ? rest - given : Math.round((rest * Math.max(1, weights[k])) / sum);
          given += out[k];
        });
        return out;
      }
      for (const k of low) { out[k] = MIN_PART; rest -= MIN_PART; }
      open = open.filter((k) => !low.includes(k));
    }
  }

  // Another total: the unlocked parts share the difference in their current ratio. Not below what
  // the locked parts take (all locked: nothing changes).
  function setTotal(parts, locks, total) {
    const open = PARTS.filter((k) => !locks.includes(k));
    if (!open.length) return Object.assign({}, parts);
    const fixed = PARTS.filter((k) => locks.includes(k)).reduce((s, k) => s + parts[k], 0);
    const rest = Math.max(open.length * MIN_PART, Math.round(total) - fixed);
    return Object.assign({}, parts, share(rest, open, parts));
  }

  // Another time for one part: the other unlocked parts make up for it, the total stays. With all
  // others locked the total moves instead.
  function setPart(parts, locks, key, seconds) {
    const others = PARTS.filter((k) => k !== key && !locks.includes(k));
    const total = sumParts(parts);
    if (!others.length) return Object.assign({}, parts, { [key]: clamp(Math.round(seconds), 0, MAX_TIME - (total - parts[key])) });
    const fixed = PARTS.filter((k) => k !== key && locks.includes(k)).reduce((s, k) => s + parts[k], 0);
    const value = clamp(Math.round(seconds), 0, Math.max(0, total - fixed - others.length * MIN_PART));
    return Object.assign({}, parts, { [key]: value }, share(total - fixed - value, others, parts));
  }

  // First split: the prediction's (Prognose point with parts, minutes) or generic paces.
  function startParts(legs, point) {
    const kind = P.TRI[P.triKind(legs[2])];
    const t1 = Math.round((kind.transitions * 60 * 4) / 7);
    const out = { t1, t2: Math.round(kind.transitions * 60) - t1 };
    const p = point && point.parts;
    ["swim", "bike", "run"].forEach((k, i) => { out[k] = Math.round((p ? p[k] : genericMinutes(k, legs[i]) * kind[k]) * 60); });
    return out;
  }

  function genericMinutes(sport, km) {
    return sport === "bike" ? (km / GENERIC.bike) * 60 : sport === "swim" ? GENERIC.swim * km * 10 : GENERIC.run * km;
  }

  // Seconds to start from: the prediction today, else generic.
  function startTime(g, point) {
    if (point) return Math.round(point.real * 60);
    return g.sport === "tri" ? sumParts(startParts(g.legs)) : Math.round(genericMinutes(g.sport, g.km) * 60);
  }

  // ---------------- pace <-> time ----------------

  // Pace in the app's units: min/km, km/h, min/100 m.
  function paceOf(sport, km, seconds) {
    if (!(km > 0) || !(seconds > 0)) return null;
    const min = seconds / 60;
    return sport === "bike" ? (km / min) * 60 : sport === "swim" ? min / (km * 10) : min / km;
  }

  function secondsForPace(sport, km, pace) {
    if (!(pace > 0)) return null;
    return Math.round((sport === "bike" ? (km / pace) * 60 : sport === "swim" ? pace * km * 10 : pace * km) * 60);
  }

  function paceText(sport, km, seconds) {
    const p = paceOf(sport, km, seconds);
    if (p == null) return "–";
    if (sport === "bike") return `${p.toFixed(1).replace(".", ",")} km/h`;
    return `${clock(Math.round(p * 60))} ${sport === "swim" ? "/100 m" : "/km"}`;
  }

  // 45:00, 5:40:00
  function clock(seconds) {
    const s = Math.max(0, Math.round(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const pad = (v) => String(v).padStart(2, "0");
    return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
  }

  // What someone types: "5:40:00", "45:30", "5:40" (h:mm when the reference is over 100 min, else
  // mm:ss), "45" (minutes; with a long reference up to 24 hours). -> seconds or null
  function parseClock(text, reference) {
    const t = String(text).trim().replace(/[.,]/g, ":");
    if (!/^\d{1,3}(:\d{1,2}){0,2}$/.test(t)) return null;
    const n = t.split(":").map(Number);
    if (n.slice(1).some((v) => v > 59)) return null;
    const long = reference >= 6000;
    const s = n.length === 3 ? n[0] * 3600 + n[1] * 60 + n[2]
      : n.length === 2 ? (long ? n[0] * 3600 + n[1] * 60 : n[0] * 60 + n[1])
        : long && n[0] <= 24 ? n[0] * 3600 : n[0] * 60;
    return s >= 0 && s <= MAX_TIME ? s : null;
  }

  // Pace as typed: "5:48", "5,8" is not a pace; km/h: "31,3". -> app units or null
  function parsePace(sport, text) {
    const t = String(text).trim().replace(/\s*(km\/h|\/km|\/100 ?m|min.*)$/i, "");
    if (sport === "bike") {
      const v = Number(t.replace(",", "."));
      return v > 0 && v < 120 ? v : null;
    }
    const m = /^(\d{1,2})[:.,](\d{2})$/.exec(t) || /^(\d{1,2})()$/.exec(t);
    if (!m || Number(m[2]) > 59) return null;
    const v = Number(m[1]) + Number(m[2] || 0) / 60;
    return v > 0 ? v : null;
  }

  // ---------------- where it goes: trend, band, traffic light ----------------

  const raceTime = (date) => new Date(`${date}T12:00:00`).getTime();

  // Straight line through the last 12 weeks of predictions (same source and formula as the latest one:
  // a switch, like the first rides with power, is a jump and no progress), carried
  // on from today's value to `at`. Below 4 points there is no trend.
  // -> {slope (min/day) | null, real, opt, pess} in minutes
  function project(points, now, at) {
    const last = P.valueAt(points, now);
    if (!last) return null;
    const recent = points.filter((p) => p.t > last.t - TREND_DAYS * DAY && p.t <= last.t && p.src === last.src && p.model === last.model);
    let slope = null;
    if (recent.length >= 4 && recent[recent.length - 1].t - recent[0].t >= 21 * DAY) {
      const s = [];
      for (let i = 0; i < recent.length; i++) for (let j = i + 1; j < recent.length; j++) {
        const dt = (recent[j].t - recent[i].t) / DAY;
        if (dt > 0) s.push((recent[j].real - recent[i].real) / dt);
      }
      slope = P.quantile(s, 0.5);
    }
    const days = Math.max(0, (at - now) / DAY);
    const real = last.real + clamp((slope || 0) * days, -MAX_CHANGE * last.real, MAX_CHANGE * last.real);
    const spread = last.opt ? Math.log(last.real / last.opt) : DEFAULT_SPREAD;
    const slower = last.pess ? Math.log(last.pess / last.real) : spread;
    return { slope, real, opt: real * Math.exp(-spread), pess: real * Math.exp(slower) };
  }

  // Everything a goal's card shows. data: {points, races} of its event (Prognose.compute) or null.
  // gap in seconds: > 0 still missing, <= 0 there already.
  // light: "good" the trend reaches the target by race day, "close" the target lies within the
  // band around the trend, "bad" outside; "unsure" instead of "good" while long sessions are missing (support
  // low); null without a date or prediction; "past" after the race.
  function status(g, data, now) {
    const points = (data && data.points) || [];
    const today = P.valueAt(points, now);
    const out = { today: today ? today.real * 60 : null, gap: null, parts: null, lever: null, days: null, light: null, race: null, result: null, support: today ? today.support || null : null };
    if (today) {
      out.gap = Math.round(today.real * 60) - g.target;
      if (today.parts && g.parts) {
        const seen = { swim: today.parts.swim, bike: today.parts.bike, run: today.parts.run, change: today.transitions };
        const want = { swim: g.parts.swim, bike: g.parts.bike, run: g.parts.run, change: g.parts.t1 + g.parts.t2 };
        out.parts = Object.keys(seen).map((k) => ({ key: k, today: Math.round(seen[k] * 60), target: want[k], gap: Math.round(seen[k] * 60) - want[k] }));
        const most = out.parts.filter((p) => p.key !== "change").reduce((a, b) => (b.gap > a.gap ? b : a));
        out.lever = most.gap > 0 ? most.key : null;
      }
    }
    if (!g.date) return out;
    out.days = daysUntil(g.date, now);
    if (out.days < 0) {
      out.light = "past";
      const day = raceTime(g.date);
      const race = ((data && data.races) || []).find((r) => Math.abs(r.t - day) < DAY / 2);
      out.result = race ? Math.round(race.time * 60) : null;
      return out;
    }
    if (!today) return out;
    out.race = project(points, now, raceTime(g.date));
    const target = g.target / 60;
    const low = Boolean(out.support && out.support.level === "low");
    out.light = out.race.real <= target ? (low ? "unsure" : "good") : out.race.opt <= target ? "close" : "bad";
    return out;
  }

  // Calendar days from today to the race.
  function daysUntil(date, now) {
    const d = new Date(now);
    const [y, m, day] = date.split("-").map(Number);
    return Math.round((Date.UTC(y, m - 1, day) - Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())) / DAY);
  }

  // Three proposals for the target (s): today's level; where the trend leads by race day (at least
  // 1 % faster than today, without a date 3 %); 3 % faster than that. Rounded to a clean time.
  function suggestions(points, now, date) {
    const last = P.valueAt(points || [], now);
    if (!last) return null;
    const today = last.real * 60;
    const race = date && daysUntil(date, now) > 0 ? project(points, now, raceTime(date)) : null;
    const real = race ? Math.min(race.real * 60, today * 0.99) : today * 0.97;
    const step = today < 3600 ? 5 : today < 3 * 3600 ? 30 : 60;
    const round = (v) => Math.round(v / step) * step;
    return { safe: round(today), real: round(real), bold: round(real * 0.97) };
  }

  // ---------------- lines in the charts ----------------

  // Goals the switch shows for a sport: active, race not over.
  function visible(state, sport, now) {
    if (!state.show) return [];
    return state.list.filter((g) => g.active && g.sport === sport && (!g.date || daysUntil(g.date, now) >= 0));
  }

  // Target paces in the main chart for a sport's tab: [{sport, pace, label}]; triathlon: per lane.
  function paceLines(state, sport, now) {
    return visible(state, sport, now).flatMap((g) => {
      const name = g.name || distanceText(g);
      if (g.sport !== "tri") return [{ sport, pace: paceOf(sport, g.km, g.target), label: `Ziel ${name} · ${paceText(sport, g.km, g.target)}` }];
      return ["swim", "bike", "run"].map((k, i) => ({ sport: k, pace: paceOf(k, g.legs[i], g.parts[k]), label: `Ziel ${name} · ${paceText(k, g.legs[i], g.parts[k])}` }));
    }).filter((l) => finite(l.pace));
  }

  // Race distances (km) for the tile "Längste Einheit".
  function distances(state, sport, now) {
    return [...new Set(visible(state, sport, now).filter((g) => g.km).map((g) => g.km))].sort((a, b) => a - b);
  }

  // Gap in words: seconds up to an hour of race time, minutes above.
  function gapText(gap, target) {
    const a = Math.abs(gap);
    if (target < 3600 ? a < 1 : a < 30) return "im Ziel";
    const t = target < 3600 ? (a < 60 ? `${a} s` : `${clock(a)} min`) : `${Math.round(a / 60)} min`;
    return gap > 0 ? `${t} fehlen` : `${t} Puffer`;
  }

  // ---------------- browser: the list and the predictions for it ----------------

  const listeners = new Set();
  let current = null;
  function load() {
    if (!current) current = normalize(root.Local ? root.Local.load("goals") : null);
    return current;
  }
  function store(next) {
    current = normalize(next);
    if (root.Local) root.Local.save("goals", current);
    for (const fn of listeners) fn();
  }

  // One computation for Entwicklung and the goals tab; again only with other data or distances.
  let cache = { key: "", result: null };
  function predictions(input, draft) {
    const own = load().list.concat(draft ? [draft] : []).filter((g) => g.event === "custom" || g.course);
    const extra = [...new Map(own.map((g) => { const e = goalEvent(g); return [e.key, e]; })).values()];
    const key = `${input.key}|${new Date(input.now || Date.now()).toDateString()}|${JSON.stringify(extra.map((e) => [e.key, e.km, e.legs, e.course]))}`;
    if (key !== cache.key) cache = { key, result: P.compute(Object.assign({}, input, { extra })) };
    return cache.result;
  }

  const put = (patch) => { const { show, list, weight } = load(); store(Object.assign({ show, list, weight }, patch)); };

  const api = {
    weightGoal, weightStatus, kgText, weightGapText, validKg,
    PARTS, SPORTS, MAX_GOALS, NAME_MAX, TREND_DAYS, eventOf, goalEvent, distanceText, validCourse, courseText, legsOf, normalize, normalizeGoal, cleanName, newId, sorted,
    sumParts, setTotal, setPart, startParts, startTime, paceOf, secondsForPace, paceText, clock, parseClock, parsePace,
    raceTime, project, status, daysUntil, suggestions, visible, paceLines, distances, gapText,
    get state() { return load(); },
    save: (g) => { const { list } = load(); put({ list: list.some((x) => x.id === g.id) ? list.map((x) => (x.id === g.id ? g : x)) : list.concat(g) }); },
    remove: (id) => put({ list: load().list.filter((g) => g.id !== id) }),
    setWeight: (weight) => put({ weight }), // null: gone; the kilograms go through app.saveSettings
    setShow: (show) => put({ show }),
    onChange: (fn) => listeners.add(fn),
    predictions,
  };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.Goals = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
