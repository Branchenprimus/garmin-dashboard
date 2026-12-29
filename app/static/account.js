// The signed-in person's account: Garmin keys (as references, the keys themselves stay on the
// server) and settings follow them to every device. Runs in <head>, before anything reads
// localStorage: the server puts the account into the page (#account-data) and this file copies it
// into localStorage, which stays the working copy for the rest of the app. Changes go back through
// Account.changed(). Without a login (local development) there is no #account-data and nothing
// happens. Activities are never sent, they stay in this browser (datastore.js).
(function (root) {
  "use strict";

  const PREFIX = "laufanalyse.";
  const KEY_ENTRIES = ["key", "accounts"]; // change together
  // Same list as ENTRIES in app/accounts.py. Panel sizes, zoom and the like stay per device.
  const ENTRIES = KEY_ENTRIES.concat(["settings", "bodySource", "favorites", "hidden", "compare", "compareOn", "metrics",
    "analysis", "theme", "prognoseEvent", "goals", "wizardSkipped"]);
  const FLUSH_MS = 400;

  // id -> key of every Garmin account in a set of entries.
  function keysById(data) {
    const out = {};
    if (typeof data.key === "string" && data.key) out.main = data.key;
    for (const a of Array.isArray(data.accounts) ? data.accounts : []) {
      if (a && a.id && a.id !== "main" && typeof a.key === "string") out[a.id] = a.key;
    }
    return out;
  }

  // Accounts whose activities in this browser belong to another key than `next` says.
  function staleIds(prev, next) {
    const a = keysById(prev);
    const b = keysById(next);
    return Object.keys(a).filter((id) => a[id] !== b[id]);
  }

  // First login of a browser that was used before: `local` with references instead of keys.
  // The account wins where both have an entry; keys it does not know yet are added.
  function adopt(local, server) {
    const out = Object.assign({}, local, server);
    const serverKeys = keysById(server);
    if (!Object.keys(serverKeys).length) {
      for (const name of KEY_ENTRIES) { if (name in local) out[name] = local[name]; else delete out[name]; }
      return out;
    }
    const known = new Set(Object.values(serverKeys));
    const list = (Array.isArray(server.accounts) ? server.accounts : []).slice();
    const used = new Set(Object.keys(serverKeys).concat(list.map((a) => a.id)));
    const aliases = Array.isArray(local.accounts) ? local.accounts : [];
    for (const [id, key] of Object.entries(keysById(local))) {
      if (known.has(key)) continue;
      known.add(key);
      let n = 1;
      while (used.has(`g${n}`)) n += 1;
      used.add(`g${n}`);
      const old = aliases.find((a) => a && a.id === id) || {};
      list.push({ id: `g${n}`, alias: old.alias || "Weiteres Konto", key, personal: old.personal || null });
    }
    if (server.key) out.key = server.key; else delete out.key;
    if (list.length) out.accounts = list; else delete out.accounts;
    return out;
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { ENTRIES, keysById, staleIds, adopt };
    return;
  }

  const block = document.getElementById("account-data");
  if (!block) return;
  const info = JSON.parse(block.textContent);
  block.remove();

  function read(name) {
    try {
      const raw = localStorage.getItem(PREFIX + name);
      return raw == null ? null : JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }
  function write(name, value) {
    try {
      if (value == null) localStorage.removeItem(PREFIX + name);
      else localStorage.setItem(PREFIX + name, JSON.stringify(value));
    } catch (e) { /* storage blocked: works from memory until the page closes */ }
  }
  function readAll() {
    const out = {};
    for (const name of ENTRIES) { const v = read(name); if (v != null) out[name] = v; }
    return out;
  }

  // Everything of this app in this browser, activities included.
  function wipe() {
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k);
    } catch (e) { /* storage blocked */ }
    return new Promise((resolve) => {
      try {
        const req = indexedDB.deleteDatabase("laufanalyse");
        req.onsuccess = req.onerror = req.onblocked = resolve;
      } catch (e) { resolve(); }
    });
  }

  async function request(method, url, body, keepalive) {
    const res = await fetch(url, {
      method, keepalive: Boolean(keepalive), cache: "no-store", redirect: "manual",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    // Cloudflare sends expired logins to its sign-in page.
    if (res.type === "opaqueredirect") throw Object.assign(new Error("Anmeldung abgelaufen – Seite neu laden"), { status: 401 });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(json.error || `Anfrage fehlgeschlagen (HTTP ${res.status})`), { status: res.status });
    return json;
  }

  let rev = info.rev;
  let ready = false; // false until this browser's own entries are taken over
  let error = null;
  let timer = 0;
  let sending = false;
  const listeners = [];
  const dirty = new Set();

  function setError(message) {
    if (message === error) return;
    error = message;
    for (const fn of listeners) fn();
  }

  // Ids whose activities must go before they are read; kept until datastore.js has removed them.
  function markStale(ids) {
    if (ids.length) write("stale", Array.from(new Set((read("stale") || []).concat(ids))));
  }

  // The account's entries into localStorage; changes not sent yet (`keep`) win.
  function apply(data, keep) {
    const before = readAll();
    const next = {};
    for (const name of ENTRIES) next[name] = keep.has(name) ? before[name] : data[name];
    markStale(staleIds(before, next));
    if (JSON.stringify(before.bodySource) !== JSON.stringify(next.bodySource)) write("bodyData", null);
    for (const name of ENTRIES) write(name, next[name]);
    write("owner", info.owner);
    write("keysRev", rev);
  }

  function start() {
    const owner = read("owner");
    if (owner && owner !== info.owner) wipe(); // someone else used this browser before
    const local = readAll();
    if (!owner && Object.keys(local).length) {
      takeOver(local);
      return;
    }
    const unsent = new Set(owner === info.owner ? (read("dirty") || []).filter((n) => ENTRIES.includes(n)) : []);
    // Keys changed on another device meanwhile: that state counts.
    if (read("keysRev") !== rev) for (const name of KEY_ENTRIES) unsent.delete(name);
    apply(info.data, unsent);
    ready = true;
    write("dirty", null);
    for (const name of unsent) changed(name);
  }

  async function takeOver(local) {
    try {
      const refs = {};
      for (const key of new Set(Object.values(keysById(local)))) refs[key] = key.startsWith("ref:") ? key : (await request("POST", "/api/account/keys", { key })).key;
      if (local.key) local.key = refs[local.key];
      if (Array.isArray(local.accounts)) local.accounts = local.accounts.map((a) => (a && refs[a.key] ? Object.assign({}, a, { key: refs[a.key] }) : a));
      const merged = adopt(local, info.data);
      rev = (await request("PATCH", "/api/account", { rev, set: merged })).rev;
      // Same activities as before where the key is still the same.
      for (const name of KEY_ENTRIES) write(name, local[name]);
      apply(merged, new Set());
      location.reload();
    } catch (e) {
      setError(e.message); // everything stays as it was in this browser; the next visit tries again
    }
  }

  function changed(name) {
    if (!ready || !ENTRIES.includes(name)) return;
    for (const n of KEY_ENTRIES.includes(name) ? KEY_ENTRIES : [name]) dirty.add(n);
    write("dirty", Array.from(dirty));
    clearTimeout(timer);
    timer = setTimeout(flush, FLUSH_MS);
  }

  async function flush(leaving) {
    if (!ready || !dirty.size || (sending && leaving !== true)) return;
    clearTimeout(timer);
    const names = Array.from(dirty);
    const set = {};
    for (const name of names) set[name] = read(name);
    dirty.clear();
    sending = true;
    try {
      rev = (await request("PATCH", "/api/account", { rev, set }, leaving === true)).rev;
      write("keysRev", rev);
      write("dirty", dirty.size ? Array.from(dirty) : null);
      setError(null);
    } catch (e) {
      if (e.status === 409) { location.reload(); return; } // another device changed the keys: take those
      for (const name of names) dirty.add(name);
      write("dirty", Array.from(dirty));
      setError(e.status ? e.message : "Server nicht erreichbar");
      return; // sent again with the next change, on return to the page or on the next visit
    } finally {
      sending = false;
    }
    if (dirty.size) flush();
  }

  // Server and this browser; then a fresh start.
  async function remove() {
    await request("DELETE", "/api/account");
    ready = false;
    dirty.clear();
    await wipe();
    write("owner", info.owner);
    location.reload();
  }

  root.Account = {
    email: info.email,
    get error() { return error; },
    changed,
    remove,
    onChange: (fn) => listeners.push(fn),
  };
  start();
  document.addEventListener("visibilitychange", () => { if (document.hidden) flush(true); else flush(); });
  root.addEventListener("pagehide", () => flush(true));
})(typeof globalThis !== "undefined" ? globalThis : this);
