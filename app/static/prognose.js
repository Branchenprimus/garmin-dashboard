// Race time prediction ("Prognose" in Entwicklung): own model per sport, calibrated on the person's
// own races, or Garmin's run predictions. Pure functions (unit tested); app.js / insights.js draw.
//
// Model (all times in minutes, distances in km, t in ms):
// - Run: VDOT (Jack Daniels) per run from its pace and its share of the HR reserve (Swain: %HRR =
//   %VO2 reserve; max and resting HR: prepare()), climb and heat taken out, upper quartile of the
//   last 6 weeks -> times by Daniels' formula. Marathon (and above 25 km): Tanda's formula from
//   weekly km and mean training pace of 8 weeks, never faster than Daniels.
// - Bike: with power (last 8 weeks): FTP from the best ride (P·(min/60)^0.07) or, when
//   higher, from power against heart rate, or Garmin's when wanted; race power FTP·(T/60)^-0.15; speed on the flat from physics (body weight + 9 kg bike,
//   CdA 0.32 m², Crr 0.005). Without power: speed against share of max HR on outdoor rides, hills
//   taken out (Theil-Sen), at the HR share a race of that length allows (0.91·(T/60)^-0.08).
// - Swim: each swim's time converted to the distance with Riegel (exponent 1.06), the fastest quarter.
// - Triathlon: legs from the models above times fatigue factors (swim 1.03, bike 1.03, run 1.12
//   middle / 1.25 long distance) plus transitions (7 / 12 min).
// - Calibration per person: every own race (Garmin event type "race", or a race-like name at high
//   HR) is predicted from the data before it; the log ratio actual/predicted is shrunk towards 0 by
//   n/(n+2) and multiplies later predictions. Its spread (prior 5–8 %) gives the band. A race of
//   another length, or predicted by another formula, says less and counts less.
// - Course (goals): climb and heat slow a run by factors blended from literature and the person's
//   own runs (conditionsOf); climbing and riding in a group go through the bike physics.
// - Support: the longest session of the last 8 weeks against what the race asks for. Too short: the
//   band opens towards slower times and the prediction is marked as less reliable.
(function (root) {
  "use strict";

  const DAY = 864e5;
  const WEEK = 7 * DAY;
  const EVENTS = [
    { key: "5k", label: "5 km", sport: "run", km: 5, garmin: "5k" },
    { key: "10k", label: "10 km", sport: "run", km: 10, garmin: "10k" },
    { key: "hm", label: "HM", long: "Halbmarathon", sport: "run", km: 21.0975, garmin: "hm" },
    { key: "m", label: "M", long: "Marathon", sport: "run", km: 42.195, garmin: "m" },
    { key: "b50", label: "50 km", sport: "bike", km: 50 },
    { key: "b100", label: "100 km", sport: "bike", km: 100 },
    { key: "b150", label: "150 km", sport: "bike", km: 150 },
    { key: "s1000", label: "1000 m", sport: "swim", km: 1 },
    { key: "s2000", label: "2000 m", sport: "swim", km: 2 },
    { key: "tsprint", label: "Sprint", long: "Sprintdistanz", sport: "tri", legs: [0.75, 20, 5], kind: "short" },
    { key: "toly", label: "Olympisch", long: "Olympische Distanz", sport: "tri", legs: [1.5, 40, 10], kind: "short" },
    { key: "t703", label: "70.3", long: "Mitteldistanz (70.3)", sport: "tri", legs: [1.9, 90, 21.0975], kind: "middle" },
    { key: "tld", label: "Langdistanz", long: "Langdistanz (Ironman)", sport: "tri", legs: [3.8, 180, 42.195], kind: "long" },
  ];
  // Triathlon fatigue factors per leg and race length (before calibration) and transitions (min).
  const TRI = {
    short: { swim: 1.03, bike: 1.02, run: 1.05, transitions: 4 },
    middle: { swim: 1.03, bike: 1.03, run: 1.12, transitions: 7 },
    long: { swim: 1.03, bike: 1.03, run: 1.25, transitions: 12 },
  };
  const PRIOR_SPREAD = { run: 0.05, bike: 0.08, swim: 0.06, triSwim: 0.08, triBike: 0.08, triRun: 0.1 };
  const SHRINK = 2; // calibration weight n/(n+SHRINK)
  const RUN_LOOKBACK = 6 * WEEK;
  const LONG_LOOKBACK = 8 * WEEK;
  const DEFAULT_WEIGHT = 75;
  const DEFAULT_REST = 55; // resting HR when Garmin's zones don't carry one
  const MAX_ZONE_REST = 60; // a resting HR in the zones is often years old: not above this
  const BIKE_KG = 9;
  const CDA = 0.32;
  const GROUP_CDA = 0.72; // share of the air resistance left when riding in a group
  const COOL = 12; // °C: no slowdown up to here
  // Slowdown (log) per metre of climb per km and per °C above COOL: mean, sd before own runs count.
  const PRIOR_CLIMB = [0.005, 0.002];
  const PRIOR_HEAT = [0.0035, 0.0015];
  const LACK_SPREAD = 0.15; // added towards slower times when long sessions are missing altogether
  const RACE_NAME = /(wettkampf|rennen|\brace\b|marathon|parkrun|triathlon|duathlon|ironman|70\.3|zeitfahren|meisterschaft|\b\d{1,2}\s?k\b|volkslauf|stadtlauf|firmenlauf|citylauf)/i;
  const NOT_RACE = /(training|locker|easy|einlaufen|auslaufen|recovery|vorbereitung)/i;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const finite = (v) => typeof v === "number" && Number.isFinite(v);

  function quantile(values, q) {
    const s = values.filter(finite).sort((a, b) => a - b);
    if (!s.length) return null;
    const pos = (s.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  }

  // ---------------- run: Daniels / Tanda ----------------

  const vo2AtSpeed = (v) => -4.6 + 0.182258 * v + 0.000104 * v * v; // v in m/min
  const pctMaxFor = (minutes) => 0.8 + 0.1894393 * Math.exp(-0.012778 * minutes) + 0.2989558 * Math.exp(-0.1932605 * minutes);

  // VDOT of one run from pace (min/km) and its share of the HR reserve (Swain: %HRR = %VO2 reserve,
  // resting VO2 3.5 ml/kg/min); null when unsuited (short, easy, implausible).
  function vdotOfRun(r, maxHr, restHr = DEFAULT_REST, heat = 0) {
    const pace = (finite(r.gapPace) && r.gapPace > 0 ? r.gapPace : r.realPace) / Math.exp(heat * warmth(r.temp));
    if (!finite(pace) || pace < 2.5 || pace > 12 || !maxHr || !(r.hr > 0)) return null;
    if (!(r.duration >= 15) || !(r.distance >= 3)) return null;
    const share = (r.hr - restHr) / (maxHr - restHr);
    if (share < 0.5 || share > 1.02) return null;
    return (vo2AtSpeed(1000 / pace) - 3.5) / clamp(share, 0.5, 1) + 3.5;
  }

  // Race time (min) over km for a VDOT (Daniels: VO2 of the pace = VDOT · share sustainable for T).
  function timeForVdot(km, vdot) {
    if (!finite(vdot) || vdot <= 10) return null;
    let lo = 3;
    let hi = 900;
    const f = (T) => vo2AtSpeed((km * 1000) / T) / pctMaxFor(T) - vdot;
    if (f(lo) < 0 || f(hi) > 0) return null;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (f(mid) > 0) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }

  // Tanda (2011): marathon pace (s/km) = 17.1 + 140·exp(-0.0053·km per week) + 0.55·training pace.
  function tandaMarathon(kmWeek, trainPaceSec) {
    if (!(kmWeek >= 10) || !(trainPaceSec > 150 && trainPaceSec < 600)) return null;
    return ((17.1 + 140 * Math.exp(-0.0053 * kmWeek) + 0.55 * trainPaceSec) * 42.195) / 60;
  }

  // ---------------- climb and heat on foot ----------------

  const warmth = (temp) => (finite(temp) ? clamp(temp - COOL, 0, 25) : 0);

  // How much climb and heat slow this person at the same heart rate: least squares of ln(pace) on
  // HR, climb per km and warmth over the outdoor runs, with the literature values as a prior, so
  // few or noisy runs change little. -> {climb, heat, n} (log slowdown per m/km and per °C)
  function conditionsOf(runs) {
    let rows = runs.filter((r) => !r.multi && !isIndoor(r) && r.distance >= 4 && r.distance <= 25 && r.duration >= 20 && r.hr > 0 && finite(r.realPace) && r.realPace > 2.5 && r.realPace < 12 && finite(r.elevation))
      .map((r) => ({ x: [1, r.hr / 10, Math.min(r.elevation / r.distance, 40), warmth(r.temp)], y: Math.log(r.realPace) }));
    const prior = [null, null, PRIOR_CLIMB, PRIOR_HEAT];
    const start = [0, 0, PRIOR_CLIMB[0], PRIOR_HEAT[0]];
    if (rows.length < 12) return { climb: start[2], heat: start[3], n: 0 };
    let s2 = 0.07 ** 2;
    let b = start;
    for (let pass = 0; pass < 3; pass++) {
      const A = prior.map((p, i) => prior.map((_, j) => rows.reduce((s, r) => s + r.x[i] * r.x[j], 0) / s2 + (i === j ? (p ? 1 / p[1] ** 2 : 1e-6) : 0)));
      const c = prior.map((p, i) => rows.reduce((s, r) => s + r.x[i] * r.y, 0) / s2 + (p ? p[0] / p[1] ** 2 : 0));
      b = solve(A, c);
      const res = (r) => r.y - r.x.reduce((s, v, i) => s + v * b[i], 0);
      s2 = Math.max(0.02 ** 2, rows.reduce((s, r) => s + res(r) ** 2, 0) / (rows.length - 4));
      const kept = rows.filter((r) => Math.abs(res(r)) <= 2.5 * Math.sqrt(s2)); // intervals, walks
      if (kept.length >= 12) rows = kept;
    }
    return { climb: clamp(b[2], 0, 0.012), heat: clamp(b[3], 0, 0.01), n: rows.length };
  }

  // Gauss elimination for the small symmetric system above.
  function solve(A, c) {
    const m = A.map((row, i) => row.concat(c[i]));
    const n = c.length;
    for (let i = 0; i < n; i++) {
      let top = i;
      for (let k = i + 1; k < n; k++) if (Math.abs(m[k][i]) > Math.abs(m[top][i])) top = k;
      [m[i], m[top]] = [m[top], m[i]];
      for (let k = i + 1; k < n; k++) {
        const f = m[k][i] / m[i][i];
        for (let j = i; j <= n; j++) m[k][j] -= f * m[i][j];
      }
    }
    const x = Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) x[i] = (m[i][n] - x.reduce((s, v, j) => (j > i ? s + m[i][j] * v : s), 0)) / m[i][i];
    return x;
  }

  // Factor on a flat, cool run time. course: {climb (m), temp (°C)}, both optional.
  function runCourse(cond, km, course) {
    if (!course) return 1;
    const climb = finite(course.climb) ? Math.min(course.climb / km, 60) : 0;
    return Math.exp(cond.climb * climb + cond.heat * warmth(course.temp));
  }

  // ---------------- bike: physics ----------------

  // Speed (km/h) for a power (W) and the total mass (kg), on the flat or on a grade (0.04 = 4 %).
  function speedForPower(watts, mass, cda = CDA, crr = 0.005, grade = 0) {
    if (!(watts > 0) || !(mass > 0)) return null;
    const p = watts * 0.97;
    const need = (v) => (crr + grade) * mass * 9.81 * v + 0.5 * 1.2 * cda * v * v * v;
    let lo = 0;
    let hi = 30;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (need(mid) < p) lo = mid; else hi = mid;
    }
    return ((lo + hi) / 2) * 3.6;
  }

  // The power (W) a speed on the flat takes (speedForPower the other way round).
  function powerForSpeed(kmh, mass, cda = CDA, crr = 0.005) {
    const v = kmh / 3.6;
    return (crr * mass * 9.81 * v + 0.5 * 1.2 * cda * v * v * v) / 0.97;
  }

  // Minutes over a course: its climb ridden up and down again on 4 % (steeper if the course is that
  // hilly), a little harder uphill, easier and at most 55 km/h downhill, the rest flat.
  function routeMinutes(watts, mass, km, climb, cda) {
    const m = km * 1000;
    const up = Math.min(climb > 0 ? climb / 0.04 : 0, m / 2);
    const grade = up ? climb / up : 0;
    const min = (metres, w, g) => { const v = speedForPower(w, mass, cda, 0.005, g); return metres && v ? metres / (Math.min(v, 55) / 3.6) / 60 : 0; };
    return min(m - 2 * up, watts, 0) + min(up, watts * 1.1, grade) + min(up, watts * 0.5, -grade);
  }

  const ftpOfRide = (r) => (r.power > 30 && r.duration >= 20 ? r.power * Math.pow(Math.min(r.duration, 300) / 60, 0.07) : null);
  // FTP a ride points to from its heart rate, for people who never ride an hour flat out: power
  // over the share of the HR reserve, at threshold about 80 % on the bike.
  function ftpFromHr(r, maxHr, restHr) {
    if (!(r.power > 30) || !(r.duration >= 30) || !(r.hr > 0) || !maxHr) return null;
    const share = (r.hr - restHr) / (maxHr - restHr);
    return share >= 0.42 && share <= 1 ? (r.power * 0.8) / share : null;
  }

  // Speed (km/h) a ride would have had on the flat: the watts its climb and time ask for.
  function flatSpeed(r, mass) {
    if (!(r.elevation > 0) || !(r.distance > 0)) return r.pace;
    const minutes = (r.distance / r.pace) * 60;
    let lo = 10;
    let hi = 600;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (routeMinutes(mid, mass, r.distance, r.elevation, CDA) > minutes) lo = mid; else hi = mid;
    }
    return speedForPower((lo + hi) / 2, mass);
  }

  const raceShareOfFtp = (minutes) => Math.min(1.05, Math.pow(Math.max(minutes, 10) / 60, -0.15));
  const raceShareOfMaxHr = (minutes) => Math.min(0.95, 0.91 * Math.pow(Math.max(minutes, 10) / 60, -0.08));
  const isIndoor = (r) => typeof r.type === "string" && /(virtual|indoor|trainer|treadmill)/i.test(r.type);

  function theilSen(points) {
    const slopes = [];
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        const dx = points[j][0] - points[i][0];
        if (Math.abs(dx) > 1e-6) slopes.push((points[j][1] - points[i][1]) / dx);
      }
    }
    const b = quantile(slopes, 0.5);
    if (b == null) return null;
    const a = quantile(points.map(([x, y]) => y - b * x), 0.5);
    return { a, b };
  }

  // ---------------- data access ----------------

  // Sorted activities per sport, max HR per sport, body weights; one context for all dates.
  function prepare(input) {
    const by = { run: [], bike: [], swim: [], body: [] };
    for (const r of input.runs || []) if (by[r.sport] && finite(r.t)) by[r.sport].push(r);
    for (const k of Object.keys(by)) by[k].sort((a, b) => a.t - b.t);
    const maxHr = {};
    for (const s of ["run", "bike", "swim"]) {
      const given = input.maxHr && input.maxHr[s];
      if (given > 100) { maxHr[s] = measuredMax(by[s], given); continue; }
      // Without zones: the highest max HR the watch saw (98th percentile against spikes).
      const seen = quantile(by[s].map((r) => r.maxHr).filter((v) => v > 100 && v < 230), 0.98);
      maxHr[s] = seen || null;
    }
    // Nobody gets higher on the bike or in the water than on foot.
    if (maxHr.run && input.maxHr && maxHr.run < input.maxHr.run) for (const s of ["bike", "swim"]) if (maxHr[s]) maxHr[s] = Math.min(maxHr[s], maxHr.run);
    if (!maxHr.swim) maxHr.swim = maxHr.run || maxHr.bike;
    const plausible = (v) => v > 30 && v < 100;
    const rest = plausible(input.restHr) ? input.restHr
      : plausible(input.zoneRest) ? Math.min(input.zoneRest, MAX_ZONE_REST) : DEFAULT_REST;
    return { cond: conditionsOf(by.run), by, maxHr, rest, garmin: input.garmin || null, useGarmin: input.source === "garmin", ftpGarmin: input.ftpGarmin || null };
  }

  // The max HR of the zones is often a formula (220 - age). Someone who has gone hard (92 % of it and
  // more) often enough without getting there has a lower one: the second highest measured + 3.
  function measuredMax(list, given) {
    const seen = list.filter((r) => r.t > list[list.length - 1].t - 365 * DAY).map((r) => r.maxHr).filter((v) => v > 100 && v < 230).sort((a, b) => b - a);
    return seen.length >= 30 && seen[1] >= given * 0.92 ? Math.min(given, seen[1] + 3) : given;
  }

  function before(list, from, to) {
    // list sorted by t: items with from <= t < to.
    let lo = 0;
    let hi = list.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].t < from) lo = m + 1; else hi = m; }
    const out = [];
    for (let i = lo; i < list.length && list[i].t < to; i++) out.push(list[i]);
    return out;
  }

  function weightAt(ctx, t) {
    const rows = before(ctx.by.body, t - 120 * DAY, t + DAY).filter((r) => finite(r.pace) && r.pace > 30);
    return rows.length ? rows[rows.length - 1].pace : null;
  }

  // ---------------- per sport: time (min) for a distance at time t ----------------

  function runModel(ctx, t) {
    const runs = before(ctx.by.run, t - RUN_LOOKBACK, t).filter((r) => !r.multi);
    const vdots = runs.map((r) => vdotOfRun(r, ctx.maxHr.run, ctx.rest, ctx.cond.heat)).filter(finite);
    if (vdots.length < 3) return null;
    const long = before(ctx.by.run, t - LONG_LOOKBACK, t).filter((r) => !r.multi && r.distance > 0 && r.duration > 0);
    const km = long.reduce((s, r) => s + r.distance, 0);
    const minutes = long.reduce((s, r) => s + r.duration, 0);
    return { vdot: quantile(vdots, 0.75), n: vdots.length, kmWeek: km / 8, trainPace: km ? (minutes * 60) / km : null };
  }

  function runTime(m, km) {
    if (!m) return null;
    const daniels = timeForVdot(km, m.vdot);
    if (daniels == null || km <= 25) return daniels;
    const tanda = tandaMarathon(m.kmWeek, m.trainPace);
    const scaled = tanda == null ? daniels * 1.05 : tanda * Math.pow(km / 42.195, 1.06);
    return Math.max(daniels, scaled);
  }

  function bikeModel(ctx, t, garminFtp) {
    const recent = before(ctx.by.bike, t - LONG_LOOKBACK, t).filter((r) => !r.multi);
    const weight = weightAt(ctx, t);
    const mass = (weight || DEFAULT_WEIGHT) + BIKE_KG;
    const ftps = recent.map(ftpOfRide).filter(finite);
    if (garminFtp && garminFtp.watts > 0) return { kind: "power", ftp: garminFtp.watts, mass, weight, source: "garmin" };
    if (ftps.length >= 2) {
      // The best ride, or what the heart rate says is in the legs (at most a quarter more).
      const best = Math.max(...ftps);
      const byHr = recent.map((r) => ftpFromHr(r, ctx.maxHr.bike, ctx.rest)).filter(finite);
      const ftp = byHr.length >= 3 ? clamp(quantile(byHr, 0.5), best, best * 1.25) : best;
      return { kind: "power", ftp, mass, weight, n: ftps.length };
    }
    // No power: speed vs HR share on flat outdoor rides (longer look back when few).
    const max = ctx.maxHr.bike;
    if (!max) return null;
    for (const back of [LONG_LOOKBACK, 2 * LONG_LOOKBACK]) {
      const pts = before(ctx.by.bike, t - back, t)
        .filter((r) => !r.multi && !isIndoor(r) && r.duration >= 40 && r.hr > 0 && finite(r.pace) && r.pace > 10
          && !(r.elevation != null && r.distance > 0 && r.elevation / r.distance > 20))
        .map((r) => [r.hr / max, flatSpeed(r, mass)]);
      if (pts.length < 4) continue;
      const fit = theilSen(pts);
      if (!fit || !(fit.b > 0)) {
        const speed = quantile(pts.map((p) => p[1]), 0.75);
        return { kind: "hr", fit: { a: speed, b: 0 }, top: 1, n: pts.length, mass };
      }
      return { kind: "hr", fit, top: Math.max(...pts.map((p) => p[0])) + 0.05, n: pts.length, mass };
    }
    return null;
  }

  // course: {climb (m), group}. Without power the speed on the flat gives the watts for the hills.
  function bikeTime(m, km, course) {
    if (!m) return null;
    const climb = course && course.climb > 0 ? course.climb : 0;
    const group = Boolean(course && course.group);
    let T = (km / 28) * 60;
    for (let i = 0; i < 30; i++) {
      const speed = m.kind === "power"
        ? speedForPower(m.ftp * raceShareOfFtp(T), m.mass)
        : m.fit.a + m.fit.b * Math.min(raceShareOfMaxHr(T), m.top);
      if (!(speed > 5)) return null;
      const next = climb || group
        ? routeMinutes(m.kind === "power" ? m.ftp * raceShareOfFtp(T) : powerForSpeed(speed, m.mass), m.mass, km, climb, group ? CDA * GROUP_CDA : CDA)
        : (km / speed) * 60;
      if (Math.abs(next - T) < 0.01) { T = next; break; }
      T = next;
    }
    return T;
  }

  function swimModel(ctx, t) {
    for (const back of [LONG_LOOKBACK, 2 * LONG_LOOKBACK]) {
      const swims = before(ctx.by.swim, t - back, t).filter((r) => !r.multi && r.distance >= 0.4 && finite(r.pace) && r.pace > 0.8 && r.pace < 5);
      if (swims.length >= 2) return { swims, n: swims.length };
    }
    return null;
  }

  function swimTime(m, km) {
    if (!m) return null;
    // Training swims are not raced: the fastest quarter (pace per 100 m · distance, then Riegel).
    return quantile(m.swims.map((r) => r.pace * r.distance * 10 * Math.pow(km / r.distance, 1.06)), 0.25);
  }

  // Garmin's run prediction for a day (the last one up to t), or null.
  function garminRun(ctx, t, key) {
    const list = ctx.garmin;
    if (!list || !list.length) return null;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].t <= t) lo = m + 1; else hi = m; }
    for (let i = lo - 1; i >= 0 && t - list[i].t < 14 * DAY; i--) if (finite(list[i][key])) return list[i][key] / 60;
    return null;
  }

  // Garmin's run time for any distance: its nearest distance, scaled with Riegel (1.06).
  const GARMIN_KM = [["5k", 5], ["10k", 10], ["hm", 21.0975], ["m", 42.195]];
  function garminRunKm(ctx, t, km) {
    if (!ctx.useGarmin) return null;
    const [key, base] = GARMIN_KM.reduce((best, cur) => (Math.abs(Math.log(cur[1] / km)) < Math.abs(Math.log(best[1] / km)) ? cur : best));
    const g = garminRun(ctx, t, key);
    return g == null ? null : g * Math.pow(km / base, 1.06);
  }

  function garminFtpAt(ctx, t) {
    const f = ctx.ftpGarmin;
    return ctx.useGarmin && f && f.watts > 0 && (!f.t || f.t <= t) ? f : null;
  }

  // Raw (uncalibrated) time for one sport and distance at t; garmin: allowed to use Garmin's values.
  // course: {climb, temp, group} (default flat, cool, alone).
  function rawTime(ctx, sport, km, t, cache, course) {
    const key = `${sport}|${t}`;
    if (!cache.has(key)) {
      cache.set(key, sport === "run" ? runModel(ctx, t) : sport === "bike" ? bikeModel(ctx, t, garminFtpAt(ctx, t)) : swimModel(ctx, t));
    }
    const m = cache.get(key);
    if (sport === "swim") return swimTime(m, km);
    if (sport === "bike") return bikeTime(m, km, course);
    const time = runTime(m, km);
    return time == null ? null : time * runCourse(ctx.cond, km, course);
  }

  // Which formula a raw time comes from: a race corrects mainly the formula it was predicted with.
  function modelOf(cache, sport, km, t) {
    if (sport === "run") return km > 25 ? "tanda" : "daniels";
    const m = cache.get(`${sport}|${t}`);
    return sport === "bike" && m ? (m.source === "garmin" ? "ftp" : m.kind) : "own";
  }

  // The run of a triathlon: Garmin's prediction or the own model, over the course.
  function triRun(ctx, km, t, cache, course) {
    const g = garminRunKm(ctx, t, km);
    return g != null ? { time: g * runCourse(ctx.cond, km, course), model: "garmin" }
      : { time: rawTime(ctx, "run", km, t, cache, course), model: modelOf(cache, "run", km, t) };
  }

  // ---------------- support: are there sessions long enough for this race? ----------------

  // Longest session a race over km asks for: training need not cover the whole distance.
  const needKm = (sport, km) => km * (sport === "swim" ? 0.75 : sport === "bike" ? 0.7 : km <= 10 ? 0.6 : km <= 25 ? 0.75 : 0.7);

  // -> {sport, km, longest, need, cover (0..1)} for one distance at t.
  function supportOf(ctx, sport, km, t, cache) {
    const key = `long|${sport}|${t}`;
    if (!cache.has(key)) cache.set(key, Math.max(0, ...before(ctx.by[sport], t - LONG_LOOKBACK, t).map((r) => r.distance).filter(finite)));
    const longest = cache.get(key);
    const need = needKm(sport, km);
    return { sport, km, longest, need, cover: Math.min(1, longest / need) };
  }

  // The weakest part decides. low: clearly too short; mid: a bit short, or no own race yet.
  function reliability(parts, races) {
    const weak = parts.reduce((a, b) => (b.cover < a.cover ? b : a));
    return Object.assign({ level: weak.cover < 0.7 ? "low" : weak.cover < 1 || !races ? "mid" : "high", races }, weak);
  }

  const SESSION = { run: ["Lauf", "Läufe"], bike: ["Radfahrt", "Radfahrten"], swim: ["Schwimmeinheit", "Schwimmeinheiten"] };
  const LEVEL = { low: "niedrig", mid: "mittel", high: "hoch" };
  // "Verlässlichkeit niedrig: längster Lauf 16,6 von 42,2 km. …"
  function supportText(s) {
    if (!s) return "";
    const num = (v) => v.toFixed(1).replace(/\.0$/, "").replace(".", ",");
    const [one, many] = SESSION[s.sport];
    const km = (v) => (s.sport === "swim" ? `${Math.round(v * 1000)} m` : `${num(v)} km`);
    const head = `Verlässlichkeit ${LEVEL[s.level]}`;
    if (s.cover < 1) {
      const goal = s.sport === "swim" ? `${Math.round(s.need * 10) * 100} m` : `${Math.round(s.need)} km`;
      return `${head}: ${s.sport === "run" ? "längster" : "längste"} ${one} der letzten 8 Wochen ${km(s.longest)}, das Rennen hat ${km(s.km)}. Am meisten helfen ${many}, die du schrittweise bis etwa ${goal} verlängerst.`;
    }
    return s.races ? `${head}: genug lange Einheiten und ${s.races === 1 ? "ein eigener Wettkampf" : `${s.races} eigene Wettkämpfe`} zum Abgleich.`
      : `${head}: genug lange Einheiten, aber noch kein eigener Wettkampf zum Abgleich.`;
  }

  // What a prediction rests on (for the hint under the chart).
  function basisOf(cache, sport, t) {
    const m = cache.get(`${sport}|${t}`);
    if (!m) return null;
    if (sport === "run") return { vdot: m.vdot, runs: m.n, kmWeek: m.kmWeek };
    if (sport === "bike") return m.kind === "power" ? { kind: "power", ftp: m.ftp, weight: m.weight, garmin: m.source === "garmin" } : { kind: "hr", rides: m.n };
    return { swims: m.n };
  }

  // ---------------- races and calibration ----------------

  function isRace(r, maxHr) {
    if (r.race) return true;
    if (typeof r.name !== "string" || !RACE_NAME.test(r.name) || NOT_RACE.test(r.name)) return false;
    return maxHr > 0 && r.hr / maxHr >= 0.8;
  }

  const triKind = (runKm) => (runKm <= 12 ? "short" : runKm <= 30 ? "middle" : "long");

  // Own races with their log ratio actual / predicted (prediction from the data before the race).
  function races(ctx, cache) {
    const solo = [];
    for (const sport of ["run", "bike", "swim"]) {
      for (const r of ctx.by[sport]) {
        if (r.multi || !(r.duration > 0) || !(r.distance > 0) || !isRace(r, ctx.maxHr[sport])) continue;
        if (sport === "run" && r.distance < 3) continue;
        const pred = rawTime(ctx, sport, r.distance, r.t, cache, { climb: r.elevation, temp: r.temp });
        if (pred) solo.push({ model: modelOf(cache, sport, r.distance, r.t), sport, t: r.t, km: r.distance, actual: r.duration, pred, lr: Math.log(r.duration / pred), name: r.name });
      }
    }
    // Multisport races: parts grouped by their race; legs compared with leg predictions.
    const groups = new Map();
    for (const sport of ["swim", "bike", "run"]) {
      for (const r of ctx.by[sport]) {
        if (!r.multi || !(r.duration > 0) || !(r.distance > 0)) continue;
        if (!groups.has(r.multi)) groups.set(r.multi, {});
        groups.get(r.multi)[sport] = r;
      }
    }
    const tri = [];
    for (const [id, legs] of groups) {
      if (!legs.swim || !legs.bike || !legs.run) continue;
      const t = Math.min(legs.swim.t, legs.bike.t, legs.run.t);
      const kind = triKind(legs.run.distance);
      const entry = { id, t, kind, name: legs.run.name || legs.swim.name, actual: 0, legs: {} };
      let ok = true;
      for (const sport of ["swim", "bike", "run"]) {
        const leg = legs[sport];
        const course = { climb: leg.elevation, temp: leg.temp };
        const run = sport === "run" ? triRun(ctx, leg.distance, t, cache, course) : null;
        const pred = run ? run.time : rawTime(ctx, sport, leg.distance, t, cache, course);
        if (!pred) { ok = false; continue; }
        const expected = pred * TRI[kind][sport];
        entry.legs[sport] = { km: leg.distance, actual: leg.duration, pred: expected, lr: Math.log(leg.duration / expected), model: run ? run.model : modelOf(cache, sport, leg.distance, t) };
        entry.actual += leg.duration;
      }
      // Transitions: from the end of a leg to the start of the next.
      const gaps = [["swim", "bike"], ["bike", "run"]].map(([a, b]) => (legs[b].t - legs[a].t) / 6e4 - legs[a].duration);
      entry.transitions = gaps.every((g) => g > -1 && g < 45) ? Math.max(1, gaps[0] + gaps[1]) : null;
      entry.actual += entry.transitions || TRI[kind].transitions;
      entry.complete = ok;
      tri.push(entry);
    }
    return { solo, tri };
  }

  // Calibration from the races before t: factor exp(shrunk mean log ratio) and the spread.
  // items: log ratios, or [log ratio, weight 0..1].
  function calibrate(items, prior) {
    const rows = items.map((v) => (Array.isArray(v) ? v : [v, 1]));
    const n = rows.reduce((s, r) => s + r[1], 0);
    const mean = n ? rows.reduce((s, [v, w]) => s + v * w, 0) / (n + SHRINK) : 0;
    const ss = rows.reduce((s, [v, w]) => s + w * (v - mean) ** 2, 0);
    const spread = Math.sqrt((SHRINK * prior * prior + ss) / (SHRINK + n));
    return { factor: Math.exp(mean), spread, n: rows.length };
  }

  const KINDS = ["short", "middle", "long"];
  const kindWeight = (a, b) => [1, 0.5, 0.25][Math.abs(KINDS.indexOf(a) - KINDS.indexOf(b))];
  const modelWeight = (a, b) => (a === b ? 1 : 0.5);

  function calibrationAt(rc, sport, t, model) {
    return calibrate(rc.solo.filter((r) => r.sport === sport && r.t < t).map((r) => [r.lr, modelWeight(r.model, model)]), PRIOR_SPREAD[sport]);
  }

  // Per leg, and the transitions (min) this person needs for a race of that kind.
  function triCalibrationAt(rc, kind, t, models) {
    const past = rc.tri.filter((r) => r.t < t);
    const out = {};
    for (const leg of ["swim", "bike", "run"]) {
      out[leg] = calibrate(past.filter((r) => r.legs[leg]).map((r) => [r.legs[leg].lr, kindWeight(r.kind, kind) * modelWeight(r.legs[leg].model, models[leg])]), PRIOR_SPREAD[`tri${leg[0].toUpperCase()}${leg.slice(1)}`]);
    }
    const change = calibrate(past.filter((r) => r.transitions).map((r) => [Math.log(r.transitions / TRI[r.kind].transitions), kindWeight(r.kind, kind)]), 0.3);
    out.transitions = TRI[kind].transitions * change.factor;
    return out;
  }

  // ---------------- series ----------------

  // Sample times: every Sunday evening from 6 weeks after the first activity, and "now".
  function samples(ctx, now) {
    const first = Math.min(...["run", "bike", "swim"].map((s) => (ctx.by[s].length ? ctx.by[s][0].t : Infinity)));
    if (!finite(first)) return [];
    const d = new Date(first + RUN_LOOKBACK);
    d.setHours(23, 59, 0, 0);
    d.setDate(d.getDate() + ((7 - d.getDay()) % 7));
    const out = [];
    for (let t = d.getTime(); t < now; t += WEEK) out.push(t);
    out.push(now);
    return out;
  }

  // One event's prediction at t: {real, opt, pess, src, model, support, parts?}; null without data.
  // ev.course (goals): {run, bike: metres of climb, temp (°C), group}.
  function predictAt(ctx, rc, ev, t, cache) {
    const c0 = ev.course || {};
    const courseOf = (sport) => ({ climb: c0[sport], temp: c0.temp, group: c0.group });
    if (ev.sport === "run") {
      const part = supportOf(ctx, "run", ev.km, t, cache);
      if (ctx.useGarmin) {
        // A distance Garmin has no prediction for (own goals): scaled from its nearest one.
        const g = ev.garmin ? garminRun(ctx, t, ev.garmin) : garminRunKm(ctx, t, ev.km);
        if (g != null) {
          const past = rc.solo.filter((r) => r.sport === "run" && r.t < t).length;
          return Object.assign(band(g * runCourse(ctx.cond, ev.km, courseOf("run")), PRIOR_SPREAD.run, lack(part), "garmin", past), { model: "garmin", support: reliability([part], past) });
        }
      }
    }
    if (ev.sport !== "tri") {
      const raw = rawTime(ctx, ev.sport, ev.km, t, cache, courseOf(ev.sport));
      if (raw == null) return null;
      const model = modelOf(cache, ev.sport, ev.km, t);
      const c = calibrationAt(rc, ev.sport, t, model);
      const part = supportOf(ctx, ev.sport, ev.km, t, cache);
      const src = ev.sport === "bike" && garminFtpAt(ctx, t) ? "garmin-ftp" : "own";
      return Object.assign(band(raw * c.factor, c.spread, lack(part), src, c.n), { factor: c.factor, basis: basisOf(cache, ev.sport, t), model, support: reliability([part], c.n) });
    }
    // Triathlon: legs + transitions; each leg with its own calibration from multisport races.
    const kind = TRI[ev.kind];
    const [swimKm, bikeKm, runKm] = ev.legs;
    const run = triRun(ctx, runKm, t, cache, courseOf("run"));
    const legRaw = {
      swim: rawTime(ctx, "swim", swimKm, t, cache),
      bike: rawTime(ctx, "bike", bikeKm, t, cache, { climb: c0.bike }), // no riding in groups
      run: run.time,
    };
    if (legRaw.swim == null || legRaw.bike == null || legRaw.run == null) return null;
    const models = { swim: "own", bike: modelOf(cache, "bike", bikeKm, t), run: run.model };
    const cal = triCalibrationAt(rc, ev.kind, t, models);
    const parts = {};
    let real = cal.transitions;
    let varSum = 0;
    let lackSum = 0;
    const support = [];
    ["swim", "bike", "run"].forEach((leg, i) => {
      parts[leg] = legRaw[leg] * kind[leg] * cal[leg].factor;
      real += parts[leg];
      varSum += (parts[leg] * cal[leg].spread) ** 2;
      support.push(supportOf(ctx, leg, ev.legs[i], t, cache));
      lackSum += (parts[leg] * lack(support[i])) ** 2;
    });
    const n = Math.min(cal.swim.n, cal.bike.n, cal.run.n);
    const res = band(real, Math.sqrt(varSum) / real, Math.sqrt(lackSum) / real, run.model === "garmin" ? "garmin-run" : "own", n);
    return Object.assign(res, { parts, transitions: cal.transitions, model: `${models.bike}|${models.run}`, support: reliability(support, n) });
  }

  const lack = (part) => LACK_SPREAD * (1 - part.cover);

  // missing: extra spread towards slower times (long sessions that are not there).
  function band(real, spread, missing, src, n) {
    return { real, opt: real * Math.exp(-spread), pess: real * Math.exp(Math.hypot(spread, missing)), src, n };
  }

  // input: {runs, maxHr: {run, bike, swim}, restHr (measured), zoneRest (Garmin's zones), source: "garmin"|"own", garmin: [{date, 5k, ...}],
  //         ftpGarmin: {watts, date}, now, extra: further events (own distances and courses, see goals.js)}
  // -> {events: {key: {points: [{t, real, opt, pess, src}], races: [{t, time, name}]}}}
  function compute(input) {
    const now = input.now || Date.now();
    const garmin = (input.garmin || []).map((g) => Object.assign({ t: Date.parse(`${g.date}T23:59:00`) }, g)).filter((g) => finite(g.t)).sort((a, b) => a.t - b.t);
    const ftp = input.ftpGarmin && input.ftpGarmin.watts > 0
      ? { watts: input.ftpGarmin.watts, t: input.ftpGarmin.date ? Date.parse(`${input.ftpGarmin.date}T00:00:00`) : null } : null;
    const ctx = prepare(Object.assign({}, input, { garmin, ftpGarmin: ftp }));
    const cache = new Map();
    const rc = races(ctx, cache);
    const times = samples(ctx, now);
    const events = {};
    const list = EVENTS.concat(input.extra || []);
    for (const ev of list) {
      const points = [];
      for (const t of times) {
        const p = predictAt(ctx, rc, ev, t, cache);
        if (p) points.push(Object.assign({ t }, p));
      }
      events[ev.key] = { points, races: racesFor(ev, rc) };
    }
    // With Garmin as the source: the own model alongside (run), as a thin comparison line.
    if (ctx.useGarmin && ctx.garmin.length) {
      const own = Object.assign({}, ctx, { useGarmin: false });
      for (const ev of list.filter((e) => e.sport === "run")) {
        events[ev.key].own = times.map((t) => { const p = predictAt(own, rc, ev, t, cache); return p ? { t, real: p.real } : null; }).filter(Boolean);
      }
    }
    return { events, races: rc, maxHr: ctx.maxHr, restHr: ctx.rest, conditions: ctx.cond };
  }

  // Own results that fit an event (±5 % distance; triathlons: same kind and about the same run, so
  // a sprint is no result over the olympic distance) as points in its chart.
  function racesFor(ev, rc) {
    if (ev.sport === "tri") {
      return rc.tri.filter((r) => r.kind === ev.kind && r.complete && Math.abs(r.legs.run.km / ev.legs[2] - 1) <= 0.25).map((r) => ({ t: r.t, time: r.actual, name: r.name }));
    }
    return rc.solo.filter((r) => r.sport === ev.sport && Math.abs(r.km / ev.km - 1) <= 0.05)
      .map((r) => ({ t: r.t, time: r.actual, name: r.name }));
  }

  // The point at (or last before) t.
  function valueAt(points, t) {
    let best = null;
    for (const p of points) { if (p.t <= t + 1) best = p; else break; }
    return best;
  }

  function timeText(minutes) {
    if (!finite(minutes)) return "–";
    const s = Math.round(minutes * 60);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
  }

  function deltaText(minutes) {
    if (!finite(minutes)) return "";
    const sign = minutes < 0 ? "−" : "+";
    return `${sign}${timeText(Math.abs(minutes))}`;
  }

  const eventsFor = (sport) => EVENTS.filter((e) => e.sport === sport);

  const api = {
    EVENTS, TRI, triKind, eventsFor, compute, valueAt, timeText, deltaText, supportText,
    // for tests
    vdotOfRun, timeForVdot, tandaMarathon, speedForPower, raceShareOfFtp, calibrate, isRace, quantile, conditionsOf, routeMinutes,
  };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.Prognose = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
