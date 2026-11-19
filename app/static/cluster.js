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

  const api = { clusterByTime, filterRuns };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.RunCluster = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
