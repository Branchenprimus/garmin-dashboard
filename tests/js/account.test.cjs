const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ENTRIES, keysById, staleIds, adopt } = require("../../app/static/account.js");

test("same entries as the server", () => {
  const py = fs.readFileSync(path.join(__dirname, "../../app/accounts.py"), "utf8");
  const block = py.slice(py.indexOf("KEY_ENTRIES = ("), py.indexOf("})", py.indexOf("ENTRIES = frozenset")));
  const names = Array.from(block.matchAll(/"([A-Za-z]+)"/g), (m) => m[1]);
  assert.deepEqual(names.sort(), ENTRIES.slice().sort());
});

test("keysById: main from key, others from accounts", () => {
  assert.deepEqual(keysById({ key: "a", accounts: [{ id: "main", alias: "x" }, { id: "k1", key: "b" }, null] }), { main: "a", k1: "b" });
  assert.deepEqual(keysById({}), {});
});

test("staleIds: changed and removed accounts", () => {
  const prev = { key: "a", accounts: [{ id: "k1", key: "b" }, { id: "k2", key: "c" }] };
  assert.deepEqual(staleIds(prev, { key: "a", accounts: [{ id: "k1", key: "x" }] }), ["k1", "k2"]);
  assert.deepEqual(staleIds({}, prev), []);
});

test("adopt: an empty account takes everything over", () => {
  const local = { key: "a", accounts: [{ id: "main", alias: "Jan" }], settings: { gap: false }, theme: "nord" };
  assert.deepEqual(adopt(local, {}), local);
});

test("adopt: second device keeps the account and adds unknown keys", () => {
  const server = { key: "a", accounts: [{ id: "main", alias: "Jan" }], theme: "forest" };
  const same = adopt({ key: "a", accounts: [{ id: "main", alias: "iPad" }], theme: "nord", metrics: { run: ["pace"] } }, server);
  assert.deepEqual(same, { ...server, metrics: { run: ["pace"] } });
  const more = adopt({ key: "b", accounts: [{ id: "main", alias: "Anna" }, { id: "k1", key: "a", alias: "Jan" }] }, server);
  assert.equal(more.key, "a");
  assert.deepEqual(more.accounts, [{ id: "main", alias: "Jan" }, { id: "g1", alias: "Anna", key: "b", personal: null }]);
});
