// Synced activities per Garmin account, in IndexedDB (room for many accounts; localStorage has
// only ~5 MB per site). Falls back to localStorage where IndexedDB is unavailable (some private
// modes). Keys and settings stay in localStorage (local.js); this only holds the data.
(function (root) {
  "use strict";

  const DB = "laufanalyse";
  const STORE = "data";
  // The first account's data lived in localStorage under "data" before accounts existed.
  const legacyName = (id) => (id === "main" ? "data" : `data.${id}`);

  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const req = root.indexedDB.open(DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
    return dbPromise;
  }

  function run(mode, fn) {
    return open().then((db) => {
      if (!db) return Promise.reject(new Error("no IndexedDB"));
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    });
  }

  // Activities whose key was changed or removed on another device (marked by account.js) must not
  // mix with the new key's: they go before anything is read.
  let dropped = null;
  function dropStale() {
    if (!dropped) {
      const ids = Local.load("stale") || [];
      dropped = Promise.all(ids.map(remove)).then(() => { if (ids.length) Local.remove("stale"); });
    }
    return dropped;
  }

  // Data of an account, or null. Takes over data left in localStorage (older versions, fallback).
  async function get(id) {
    await dropStale();
    let value = null;
    try {
      value = await run("readonly", (s) => s.get(id));
    } catch (e) {
      return Local.load(legacyName(id));
    }
    if (value == null) {
      const legacy = Local.load(legacyName(id));
      if (legacy != null && (await put(id, legacy))) Local.remove(legacyName(id));
      return legacy;
    }
    return value;
  }

  // Writes are queued per account so an older state never lands after a newer one.
  const queue = new Map();
  function put(id, data) {
    const prev = queue.get(id) || dropStale();
    const next = prev.then(() => run("readwrite", (s) => s.put(data, id)).then(() => true, () => Local.save(legacyName(id), data)));
    queue.set(id, next);
    return next;
  }

  async function remove(id) {
    Local.remove(legacyName(id));
    try { await run("readwrite", (s) => s.delete(id)); } catch (e) { /* nothing stored there */ }
  }

  dropStale();
  root.DataStore = { get, put, remove };
})(typeof globalThis !== "undefined" ? globalThis : this);
