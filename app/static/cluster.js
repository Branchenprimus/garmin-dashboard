// Groups activities in time, per HR band (see clusterByBand). Rules, in this order:
//  1. Never across a break: a band's activities are first split into segments wherever the gap
//     to the previous one is clearly longer than usual for that band (see breakGap).
//  2. Within a segment, blocks of `groupSize` consecutive activities, counted back from the
//     newest, so the latest point is always a full group. A remainder smaller than half a block
//     joins the oldest block of its segment instead of standing alone as a noisy point.
//  3. Physically correct means: pace = total time / total distance (distance weighted), speed =
//     total distance / total time (time weighted), HR time weighted. A 25 km run counts more
//     than a 3 km jog, just as it does on the watch's lap summary.
// groupSize 1 keeps every activity.
(function (root) {
  "use strict";

  const DAY = 24 * 60 * 60 * 1000;
  const MIN_BREAK = 21 * DAY; // a gap of three weeks is always a break
  const BREAK_FACTOR = 3; // ... and so is one three times the band's typical (median) gap

  // Time of an activity in minutes: recorded duration, else derived from distance and metric.
  function minutes(run, inverse) {
    if (run.duration > 0) return run.duration;
    if (!(run.distance > 0) || !(run.pace > 0)) return 0;
    return inverse ? run.pace * run.distance : (run.distance / run.pace) * 60;
  }

  // weight (other metrics than the sport's speed): "time" = by duration, "mean" = plain mean.
  function summarize(members, inverse, weight) {
    const n = members.length;
    let sumT = 0, sumPace = 0, sumHr = 0, sumDistance = 0;
    let wPace = 0, wPaceSum = 0, wHr = 0, wHrSum = 0;
    let hrMin = Infinity, hrMax = -Infinity, paceMin = Infinity, paceMax = -Infinity;
    for (const run of members) {
      sumT += run.t;
      if (weight) {
        const w = weight === "time" ? run.duration : 0;
        if (w > 0) { wPace += w; wPaceSum += w * run.pace; }
      }
      sumPace += run.pace;
      sumHr += run.hr;
      sumDistance += run.distance;
      if (!weight && run.distance > 0) {
        // Pace weighted by distance; speed by time (= distance / speed).
        const w = inverse ? run.distance : run.distance / run.pace;
        wPace += w;
        wPaceSum += w * run.pace;
      }
      const m = weight ? Math.max(0, run.duration || 0) : minutes(run, inverse);
      if (m > 0) {
        wHr += m;
        wHrSum += m * run.hr;
      }
      if (run.hr < hrMin) hrMin = run.hr;
      if (run.hr > hrMax) hrMax = run.hr;
      if (run.pace < paceMin) paceMin = run.pace;
      if (run.pace > paceMax) paceMax = run.pace;
    }
    // Weights only if every member has one; otherwise a plain mean (no silent half-weighting).
    const allDist = weight === "time" ? members.every((r) => r.duration > 0) : !weight && members.every((r) => r.distance > 0);
    const allTime = members.every((r) => (weight ? r.duration > 0 : minutes(r, inverse) > 0));
    return {
      n,
      t: sumT / n,
      pace: allDist && wPace > 0 ? wPaceSum / wPace : sumPace / n,
      hr: allTime && wHr > 0 ? wHrSum / wHr : sumHr / n,
      hrMin,
      hrMax,
      paceMin,
      paceMax,
      tMin: members[0].t,
      tMax: members[n - 1].t,
      distance: sumDistance / n,
      totalDistance: sumDistance,
      gapBefore: false,
      members,
    };
  }

  function median(xs) {
    const s = xs.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // Gap (ms) from which two activities of a band count as separated by a break.
  function breakGap(sorted) {
    if (sorted.length < 3) return MIN_BREAK;
    const gaps = [];
    for (let i = 1; i < sorted.length; i++) gaps.push(sorted[i].t - sorted[i - 1].t);
    return Math.max(MIN_BREAK, BREAK_FACTOR * median(gaps));
  }

  function segments(sorted, gap) {
    const out = [];
    let cur = [];
    for (const run of sorted) {
      if (cur.length && run.t - cur[cur.length - 1].t > gap) {
        out.push(cur);
        cur = [];
      }
      cur.push(run);
    }
    if (cur.length) out.push(cur);
    return out;
  }

  // Index ranges [start, end) of the blocks of one segment, oldest first.
  function blocks(len, size) {
    const out = [];
    for (let end = len; end > 0; end -= size) out.push([Math.max(0, end - size), end]);
    out.reverse();
    if (out.length > 1 && out[0][1] - out[0][0] < Math.ceil(size / 2)) {
      out[1][0] = 0; // the small remainder joins the next (older end) block
      out.shift();
    }
    return out;
  }

  function clusterByTime(runs, groupSize, opts) {
    const size = Math.max(1, Math.floor(Number(groupSize) || 1));
    const inverse = !opts || opts.inverse !== false;
    const weight = (opts && opts.weight) || null;
    const sorted = runs.slice().sort((a, b) => a.t - b.t);
    const clusters = [];
    const segs = size === 1 ? [sorted] : segments(sorted, breakGap(sorted));
    segs.forEach((seg, k) => {
      blocks(seg.length, size).forEach(([a, b], i) => {
        const c = summarize(seg.slice(a, b), inverse, weight);
        c.gapBefore = k > 0 && i === 0;
        clusters.push(c);
      });
    });
    return clusters;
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
    return hrSteps(10, hrMin, hrMax);
  }

  // Bands of equal width (bpm) from multiples of the width: 5 -> 140–144, 145–149, ...
  function hrSteps(width, hrMin, hrMax) {
    const bands = [];
    for (let lo = Math.floor(hrMin / width) * width; lo <= hrMax; lo += width) {
      bands.push({ key: `b${lo}`, label: width === 1 ? String(lo) : `${lo}–${lo + width - 1}`, lo, hi: lo + width });
    }
    return bands;
  }

  // Zone of a group that may span two zones: by its mean HR, unless that zone is hidden (groups
  // only hold activities of shown zones); then the zone of the member closest to the mean.
  function groupZone(c, zones, isHidden) {
    const z = bandIndex(c.hr, zones);
    if (z >= 0 && !isHidden(z)) return z;
    const near = c.members.reduce((a, b) => (Math.abs(b.hr - c.hr) < Math.abs(a.hr - c.hr) ? b : a));
    return bandIndex(near.hr, zones);
  }

  function bandIndex(hr, bands) {
    for (let i = 0; i < bands.length; i++) {
      if (hr >= bands[i].lo && hr < bands[i].hi) return i;
    }
    return -1;
  }

  // Splits runs by HR band, then groups them in time within each band (clusterByTime).
  // Returns per-band cluster lists (each chronological; gapBefore marks the first after a break).
  // opts.inverse: the metric is a pace (lower = faster, default) rather than a speed.
  // opts.weight: another metric than the sport's speed, averaged by "time" or as plain "mean".
  function clusterByBand(runs, bands, groupSize, opts) {
    const perBand = bands.map(() => []);
    for (const run of runs) {
      const i = bandIndex(run.hr, bands);
      if (i >= 0) perBand[i].push(run);
    }
    return perBand.map((bandRuns) => clusterByTime(bandRuns, groupSize, opts));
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

  // First and last time of the runs, widened to span [t0, t1] when given: the strips then cover the
  // whole plotted range, also where a sparse source (e.g. weight with years between readings) has
  // no volume.
  function extent(runs, span) {
    let first = Infinity, last = -Infinity;
    for (const r of runs) {
      if (r.t < first) first = r.t;
      if (r.t > last) last = r.t;
    }
    if (span) {
      if (span[0] < first) first = span[0];
      if (span[1] > last) last = span[1];
    }
    return [first, last];
  }

  // Every week from the first to the last run (empty weeks included, so breaks stay visible).
  function weeklyVolume(runs, span) {
    if (!runs.length && !span) return [];
    const [first, last] = extent(runs, span);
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
  function monthlyVolume(runs, span) {
    if (!runs.length && !span) return [];
    const [first, last] = extent(runs, span);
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

  // Calendar quarters (Jan–Mar, Apr–Jun, …) from the first to the last activity, empty ones included.
  function quarterlyVolume(runs, span) {
    if (!runs.length && !span) return [];
    const [first, last] = extent(runs, span);
    const f = new Date(first);
    const qIndex = (d) => d.getFullYear() * 4 + Math.floor(d.getMonth() / 3);
    const q0 = qIndex(f);
    const quarters = [];
    for (let q = q0; q <= qIndex(new Date(last)); q++) {
      const y = Math.floor(q / 4);
      const m = (q % 4) * 3;
      quarters.push({ start: new Date(y, m, 1).getTime(), end: new Date(y, m + 3, 1).getTime(), km: 0, runs: 0 });
    }
    for (const r of runs) {
      const x = quarters[qIndex(new Date(r.t)) - q0];
      x.km += r.distance || 0;
      x.runs += 1;
    }
    return quarters;
  }

  // Calendar years from the first to the last activity (local time), empty ones included.
  function yearlyVolume(runs, span) {
    if (!runs.length && !span) return [];
    const [first, last] = extent(runs, span);
    const y0 = new Date(first).getFullYear();
    const years = [];
    for (let y = y0; y <= new Date(last).getFullYear(); y++) {
      years.push({ start: new Date(y, 0, 1).getTime(), end: new Date(y + 1, 0, 1).getTime(), km: 0, runs: 0 });
    }
    for (const r of runs) {
      const yr = years[new Date(r.t).getFullYear() - y0];
      yr.km += r.distance || 0;
      yr.runs += 1;
    }
    return years;
  }

  const api = { clusterByTime, filterRuns, hrBands, hrSteps, groupZone, bandIndex, clusterByBand, weekStart, isoWeek, weeklyVolume, monthlyVolume, quarterlyVolume, yearlyVolume };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.RunCluster = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
