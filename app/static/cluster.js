// Groups runs in time: sort by date and take blocks of `groupSize` consecutive runs,
// counted back from the newest run so the latest point is always a full group
// (a smaller remainder falls on the oldest runs). groupSize 1 keeps every run.
(function (root) {
  "use strict";

  function summarize(members) {
    const n = members.length;
    let sumT = 0, sumPace = 0, sumHr = 0, sumDistance = 0;
    let hrMin = Infinity, hrMax = -Infinity, paceMin = Infinity, paceMax = -Infinity;
    for (const run of members) {
      sumT += run.t;
      sumPace += run.pace;
      sumHr += run.hr;
      sumDistance += run.distance;
      if (run.hr < hrMin) hrMin = run.hr;
      if (run.hr > hrMax) hrMax = run.hr;
      if (run.pace < paceMin) paceMin = run.pace;
      if (run.pace > paceMax) paceMax = run.pace;
    }
    return {
      n,
      t: sumT / n,
      pace: sumPace / n,
      hr: sumHr / n,
      hrMin,
      hrMax,
      paceMin,
      paceMax,
      tMin: members[0].t,
      tMax: members[n - 1].t,
      distance: sumDistance / n,
      totalDistance: sumDistance,
      members,
    };
  }

  function clusterByTime(runs, groupSize) {
    const size = Math.max(1, Math.floor(Number(groupSize) || 1));
    const sorted = runs.slice().sort((a, b) => a.t - b.t);
    const clusters = [];
    for (let end = sorted.length; end > 0; end -= size) {
      clusters.push(summarize(sorted.slice(Math.max(0, end - size), end)));
    }
    return clusters.reverse();
  }

  function filterRuns(runs, w) {
    return runs.filter(
      (r) => r.t >= w.t[0] && r.t <= w.t[1]
        && r.pace >= w.pace[0] && r.pace <= w.pace[1]
        && r.hr >= w.hr[0] && r.hr <= w.hr[1],
    );
  }

  // HR bands from the personal Garmin zones ({floors: [z1..z5]}); without zones fixed 10 bpm bands.
  function hrBands(zones, hrMin, hrMax) {
    const floors = zones && Array.isArray(zones.floors) && zones.floors.length === 5 ? zones.floors : null;
    if (floors) {
      const bands = [{ key: "z0", label: "unter Z1", lo: -Infinity, hi: floors[0] }];
      floors.forEach((lo, i) => {
        const hi = i < 4 ? floors[i + 1] : Infinity;
        bands.push({ key: `z${i + 1}`, label: `Z${i + 1}`, lo, hi });
      });
      return bands;
    }
    const bands = [];
    for (let lo = Math.floor(hrMin / 10) * 10; lo <= hrMax; lo += 10) {
      bands.push({ key: `b${lo}`, label: `${lo}–${lo + 9}`, lo, hi: lo + 10 });
    }
    return bands;
  }

  function bandIndex(hr, bands) {
    for (let i = 0; i < bands.length; i++) {
      if (hr >= bands[i].lo && hr < bands[i].hi) return i;
    }
    return -1;
  }

  // Splits runs by HR band, then groups consecutive runs within each band.
  // Returns per-band cluster lists (each chronological, ready to be connected by a line).
  function clusterByBand(runs, bands, groupSize) {
    const perBand = bands.map(() => []);
    for (const run of runs) {
      const i = bandIndex(run.hr, bands);
      if (i >= 0) perBand[i].push(run);
    }
    return perBand.map((bandRuns) => clusterByTime(bandRuns, groupSize));
  }

  // Monday 00:00 local time of the week containing t.
  function weekStart(t) {
    const d = new Date(t);
    const back = (d.getDay() + 6) % 7;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime();
  }

  function nextWeek(start) {
    const d = new Date(start);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7).getTime();
  }

  // ISO 8601 week number (weeks start Monday, week 1 contains the first Thursday).
  function isoWeek(t) {
    const d = new Date(t);
    const thursday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7) + 3);
    const firstThursday = new Date(thursday.getFullYear(), 0, 4);
    const week = 1 + Math.round(((thursday - firstThursday) / 86400000 - 3 + ((firstThursday.getDay() + 6) % 7)) / 7);
    return { week, year: thursday.getFullYear() };
  }

  // Every week from the first to the last run (empty weeks included, so breaks stay visible).
  function weeklyVolume(runs) {
    if (!runs.length) return [];
    let first = Infinity, last = -Infinity;
    for (const r of runs) {
      if (r.t < first) first = r.t;
      if (r.t > last) last = r.t;
    }
    const weeks = [];
    const index = new Map();
    for (let start = weekStart(first); start <= last; start = nextWeek(start)) {
      index.set(start, weeks.length);
      weeks.push({ start, end: nextWeek(start), km: 0, runs: 0 });
    }
    for (const r of runs) {
      const w = weeks[index.get(weekStart(r.t))];
      w.km += r.distance || 0;
      w.runs += 1;
    }
    return weeks;
  }

  // Every calendar month from the first to the last run (empty months included).
  function monthlyVolume(runs) {
    if (!runs.length) return [];
    let first = Infinity, last = -Infinity;
    for (const r of runs) {
      if (r.t < first) first = r.t;
      if (r.t > last) last = r.t;
    }
    const f = new Date(first);
    const months = [];
    const index = new Map();
    for (let d = new Date(f.getFullYear(), f.getMonth(), 1); d.getTime() <= last; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
      index.set(d.getFullYear() * 12 + d.getMonth(), months.length);
      months.push({ start: d.getTime(), end: new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime(), km: 0, runs: 0 });
    }
    for (const r of runs) {
      const d = new Date(r.t);
      const m = months[index.get(d.getFullYear() * 12 + d.getMonth())];
      m.km += r.distance || 0;
      m.runs += 1;
    }
    return months;
  }

  const api = { clusterByTime, filterRuns, hrBands, bandIndex, clusterByBand, weekStart, isoWeek, weeklyVolume, monthlyVolume };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.RunCluster = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
