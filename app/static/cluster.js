// Groups runs by average heart rate: sort by HR, then take consecutive chunks
// of `groupSize` runs. groupSize 1 returns every run as its own point.
(function (root) {
  "use strict";

  function clusterByHr(runs, groupSize) {
    const size = Math.max(1, Math.floor(Number(groupSize) || 1));
    const sorted = runs.slice().sort((a, b) => a.hr - b.hr || a.t - b.t);
    const clusters = [];
    for (let i = 0; i < sorted.length; i += size) {
      const members = sorted.slice(i, i + size);
      const n = members.length;
      let sumT = 0;
      let sumHr = 0;
      let sumDistance = 0;
      let tMin = Infinity;
      let tMax = -Infinity;
      for (const run of members) {
        sumT += run.t;
        sumHr += run.hr;
        sumDistance += run.distance;
        if (run.t < tMin) tMin = run.t;
        if (run.t > tMax) tMax = run.t;
      }
      clusters.push({
        n,
        t: sumT / n,
        hr: sumHr / n,
        hrMin: members[0].hr,
        hrMax: members[n - 1].hr,
        tMin,
        tMax,
        distance: sumDistance / n,
        members,
      });
    }
    return clusters;
  }

  function filterWindow(runs, tFrom, tTo, hrFrom, hrTo) {
    return runs.filter((r) => r.t >= tFrom && r.t <= tTo && r.hr >= hrFrom && r.hr <= hrTo);
  }

  const api = { clusterByHr, filterWindow };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.RunCluster = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
