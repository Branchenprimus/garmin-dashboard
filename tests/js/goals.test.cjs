const test = require("node:test");
const assert = require("node:assert/strict");
const G = require("../../app/static/goals.js");
const P = require("../../app/static/prognose.js");

const DAY = 864e5;
const NOW = new Date(2026, 11, 29, 14).getTime();
const tri = (over) => Object.assign({ id: "a", event: "t703", date: "2027-05-23", parts: { swim: 2288, t1: 240, bike: 10353, t2: 180, run: 7339 }, locks: ["t1", "t2"] }, over);
const run = (over) => Object.assign({ id: "b", event: "10k", target: 2700 }, over);
// Weekly predictions (min) up to today, changing by `perWeek`.
const points = (today, perWeek, extra) => Array.from({ length: 13 }, (_, i) => Object.assign({ t: NOW - (12 - i) * 7 * DAY, real: today - (12 - i) * perWeek, src: "own" }, extra));

test("normalize: keeps good goals, drops broken ones, fills defaults", () => {
  const s = G.normalize({ list: [run(), tri(), { id: "c", event: "10k" }, { id: "d", event: "custom", sport: "run", target: 100 }, run(), { id: "X!", event: "10k", target: 1 }, null] });
  assert.deepEqual(s.list.map((g) => g.id), ["b", "a"]);
  assert.equal(s.show, true);
  assert.equal(s.list[0].active, true);
  assert.equal(s.list[0].date, null);
  assert.equal(s.list[0].km, 10);
  assert.equal(s.list[1].target, 20400); // the sum of the parts
  assert.deepEqual(G.normalize("x"), { show: true, list: [], weight: null });
  assert.equal(G.normalize({ show: false }).show, false);
  assert.equal(G.normalizeGoal(run({ date: "2027-02-30" })).date, null);
  assert.deepEqual(G.normalize(JSON.parse(JSON.stringify(s))), s); // stable
});

test("setTotal: unlocked parts share the difference, sums stay exact", () => {
  const p = tri().parts;
  const q = G.setTotal(p, ["t1", "t2"], 19999);
  assert.equal(G.sumParts(q), 19999);
  assert.equal(q.t1, 240);
  assert.ok(Math.abs(q.bike / q.run - p.bike / p.run) < 0.001);
  assert.equal(G.sumParts(G.setTotal(p, ["t1", "t2"], 10)), 240 + 180 + 180); // each leg at least a minute
  assert.deepEqual(G.setTotal(p, G.PARTS, 5), p);
});

test("setPart: total stays, others give way, locks hold; all others locked moves the total", () => {
  const p = tri().parts;
  const q = G.setPart(p, ["t1", "t2"], "run", 6600);
  assert.equal(G.sumParts(q), 20400);
  assert.equal(q.run, 6600);
  assert.ok(q.swim > p.swim && q.bike > p.bike);
  const max = G.setPart(p, ["t1", "t2"], "run", 1e6);
  assert.equal(G.sumParts(max), 20400);
  assert.equal(Math.min(max.swim, max.bike), 60);
  const alone = G.setPart(p, ["swim", "t1", "bike", "t2"], "run", 7000);
  assert.equal(G.sumParts(alone), 20400 - 339);
  for (let i = 0; i < 300; i++) {
    const r = G.setPart(p, ["t1"], G.PARTS[i % 5], i * 97);
    assert.equal(G.sumParts(r), 20400);
    assert.ok(Object.values(r).every((v) => v >= 0 && Number.isInteger(v)));
  }
});

test("times and paces: text and typed input", () => {
  assert.equal(G.clock(20400), "5:40:00");
  assert.equal(G.paceText("run", 10, 2700), "4:30 /km");
  assert.equal(G.paceText("bike", 90, 10353), "31,3 km/h");
  assert.equal(G.paceText("swim", 1.9, 2288), "2:00 /100 m");
  assert.equal(G.parseClock("5:40", 20000), 20400);
  assert.equal(G.parseClock("44:30", 2700), 2670);
  assert.equal(G.parseClock("45", 2700), 2700);
  assert.equal(G.parseClock("12", 40000), 43200);
  assert.equal(G.parseClock("5:77", 2700), null);
  assert.equal(G.parseClock("abc", 2700), null);
  assert.equal(G.parsePace("run", "4:30 /km"), 4.5);
  assert.equal(G.parsePace("bike", "31,3 km/h"), 31.3);
  assert.equal(G.parsePace("run", "4:75"), null);
  for (const [s, km, sec] of [["run", 10, 2700], ["bike", 90, 10353], ["swim", 1.9, 2288]]) assert.equal(G.secondsForPace(s, km, G.paceOf(s, km, sec)), sec);
});

test("status: gap, traffic light and days", () => {
  const g = (t, date = "2027-03-09") => G.normalizeGoal(run({ target: t, date })); // 10 weeks
  const data = { points: points(47, -0.1), races: [] }; // 46:00 on race day
  assert.equal(G.status(g(2700), data, NOW).days, 70);
  assert.equal(G.status(g(2700), data, NOW).gap, 120);
  assert.equal(G.status(g(2765), data, NOW).light, "good");
  assert.equal(G.status(g(2700), data, NOW).light, "close"); // within 5 %
  assert.equal(G.status(g(2400), data, NOW).light, "bad");
  assert.equal(G.status(g(2700, null), data, NOW).light, null);
  assert.equal(G.status(g(2700), null, NOW).light, null);
  assert.equal(G.status(g(2700, "2026-12-29"), data, NOW).days, 0);
  const past = G.status(g(2700, "2026-12-20"), { points: data.points, races: [{ t: new Date(2026, 11, 20, 10).getTime(), time: 45.5 }] }, NOW);
  assert.equal(past.light, "past");
  assert.equal(past.result, 2730);
});

test("project: capped at 8 %, needs four points of the same source", () => {
  const far = NOW + 400 * DAY;
  assert.ok(Math.abs(G.project(points(50, -1), NOW, far).real - 46) < 1e-9);
  assert.ok(Math.abs(G.project(points(50, 1), NOW, far).real - 54) < 1e-9);
  const mixed = points(50, -1).map((p, i) => Object.assign(p, { src: i < 11 ? "own" : "garmin" }));
  assert.equal(G.project(mixed, NOW, far).slope, null);
  assert.equal(G.project(mixed, NOW, far).real, 50);
  assert.equal(G.project([], NOW, far), null);
});

test("triathlon: gap per part, biggest lever", () => {
  const pt = { parts: { swim: 39.7, bike: 180, run: 127.6 }, transitions: 7, opt: 339 };
  const s = G.status(G.normalizeGoal(tri()), { points: points(354.3, 0, pt), races: [] }, NOW);
  assert.deepEqual(s.parts.map((p) => p.key), ["swim", "bike", "run", "change"]);
  assert.equal(s.lever, "bike");
  assert.equal(s.parts[3].gap, 0);
  assert.equal(G.sumParts(G.startParts([1.9, 90, 21.0975], pt)), Math.round(39.7 * 60) + 10800 + Math.round(127.6 * 60) + 420);
});

test("suggestions get faster step by step, also when the trend gets slower", () => {
  for (const w of [-0.2, 0, 0.3]) for (const d of [null, "2027-05-23"]) {
    const s = G.suggestions(points(47, w), NOW, d);
    assert.ok(s.safe > s.real && s.real > s.bold, `${w} ${d} ${JSON.stringify(s)}`);
  }
  assert.equal(G.suggestions([], NOW, null), null);
});

test("lines: only active goals of the sport, switch and past races respected", () => {
  const st = G.normalize({ list: [run({ name: "Zehner" }), run({ id: "c", active: false }), run({ id: "d", date: "2026-01-01" }), tri()] });
  assert.deepEqual(G.paceLines(st, "run", NOW).map((l) => l.label), ["Ziel Zehner · 4:30 /km"]);
  assert.deepEqual(G.paceLines(st, "tri", NOW).map((l) => l.sport), ["swim", "bike", "run"]);
  assert.deepEqual(G.distances(st, "run", NOW), [10]);
  assert.deepEqual(G.paceLines(Object.assign({}, st, { show: false }), "run", NOW), []);
  assert.equal(G.gapText(156, 2700), "2:36 min fehlen");
  assert.equal(G.gapText(-840, 20400), "14 min Puffer");
  assert.equal(G.gapText(10, 20400), "im Ziel");
});

test("own distances and short triathlons get a prediction", () => {
  const runs = [];
  let id = 0;
  for (let d = 120; d > 0; d -= 2) {
    const t = NOW - d * DAY;
    runs.push({ id: String(++id), t, sport: "run", distance: 10, duration: 55, realPace: 5.5, pace: 5.5, hr: 150 });
    runs.push({ id: String(++id), t, sport: "bike", distance: 40, duration: 85, pace: 28 + (d % 5), hr: 135 + (d % 5) * 3, elevation: 100 });
    runs.push({ id: String(++id), t, sport: "swim", distance: 1.5, duration: 32, pace: 2.13, hr: 135 });
  }
  const g = G.normalizeGoal({ id: "e", event: "custom", sport: "run", km: 15, target: 4500 });
  const ev = G.goalEvent(g);
  const res = P.compute({ runs, maxHr: { run: 190, bike: 180, swim: 180 }, now: NOW, extra: [ev] });
  const at = (k) => P.valueAt(res.events[k].points, NOW).real;
  assert.ok(at("10k") < at(ev.key) && at(ev.key) < at("hm"));
  assert.ok(at("tsprint") < at("toly") && at("toly") < at("t703"));
});

test("target weight: one value in the settings, date and name beside it", () => {
  const st = G.normalize({ weight: { name: " Klagenfurt ", date: "2027-06-13", off: 88.04 } });
  assert.deepEqual(G.weightGoal(st, 87.5), { id: "weight", sport: "weight", name: "Klagenfurt", date: "2027-06-13", kg: 87.5, active: true });
  assert.equal(G.weightGoal(st, null).active, false);
  assert.equal(G.weightGoal(st, null).kg, 88);
  assert.equal(G.weightGoal(G.normalize({}), 87).kg, 87); // entered in "Gewicht und Pace" only
  assert.equal(G.weightGoal(G.normalize({}), null), null);
  assert.equal(G.normalize({ weight: { name: "", date: "x", off: 900 } }).weight, null);
});

test("target weight: gap, trend and light in both directions", () => {
  const trend = (kg, perWeek, age = 0) => Array.from({ length: 60 }, (_, i) => [NOW - (59 - i + age) * DAY, kg - ((59 - i) * perWeek) / 7]);
  const g = (kg, date = "2027-03-09") => ({ sport: "weight", kg, date }); // 10 weeks
  const s = G.weightStatus(g(88), trend(92, -0.5), NOW); // 87 kg on the day
  assert.ok(Math.abs(s.gap - 4) < 1e-9 && s.light === "good" && Math.abs(s.race.real - 87) < 0.01);
  assert.equal(G.weightStatus(g(86), trend(92, -0.5), NOW).light, "close");
  assert.equal(G.weightStatus(g(80), trend(92, -0.5), NOW).light, "bad");
  assert.equal(G.weightStatus(g(94), trend(92, 0.3), NOW).light, "good"); // gaining
  assert.ok(G.weightStatus(g(94), trend(92, 0.3), NOW).gap > 0);
  assert.equal(G.weightStatus(g(88, null), trend(92, -0.5), NOW).light, null);
  assert.equal(G.weightStatus(g(88), trend(92, -0.5, 40), NOW).today, null);
  assert.equal(G.weightStatus(g(88), null, NOW).gap, null);
  assert.equal(G.weightGapText(4.2), "4,2 kg fehlen");
});

test("course: checked per sport, own event with it, text", () => {
  const c = (g) => G.normalizeGoal(g).course;
  assert.deepEqual(c(run({ course: { run: 196.4, temp: 9, bike: 5, group: true } })), { run: 196, temp: 9 });
  assert.deepEqual(c({ id: "r", event: "b100", target: 10800, course: { bike: 1170, group: true, temp: 20 } }), { bike: 1170, group: true });
  assert.equal(c({ id: "s", event: "s2000", target: 2400, course: { run: 1 } }), undefined);
  assert.equal(c(run({ course: { run: -1, temp: "x" } })), undefined);
  const g = G.normalizeGoal(tri({ course: { bike: 1490, run: 118, temp: 24 } }));
  assert.equal(G.courseText(g), "Rad 1.490\u00a0Hm · Laufen 118\u00a0Hm · 24\u00a0°C");
  const ev = G.goalEvent(g);
  assert.equal(ev.key, "goal-a");
  assert.equal(ev.kind, "middle");
  assert.equal(G.goalEvent(G.normalizeGoal(tri())).key, "t703");
  assert.equal(G.goalEvent(G.normalizeGoal(run({ course: { run: 50 } }))).garmin, "10k");
});

test("light: no green while long sessions are missing, red stays red", () => {
  const g = (t) => G.normalizeGoal(run({ target: t, date: "2027-03-09" }));
  const data = (level) => ({ points: points(47, -0.1, { support: { level } }), races: [] });
  assert.equal(G.status(g(2765), data("low"), NOW).light, "unsure");
  assert.equal(G.status(g(2765), data("mid"), NOW).light, "good");
  assert.equal(G.status(g(2700), data("low"), NOW).light, "close");
  assert.equal(G.status(g(2400), data("low"), NOW).light, "bad");
});

test("project: a change of the formula is no trend", () => {
  const mixed = points(50, -1).map((p, i) => Object.assign(p, { model: i < 11 ? "hr" : "power" }));
  assert.equal(G.project(mixed, NOW, NOW + 70 * DAY).slope, null);
});
