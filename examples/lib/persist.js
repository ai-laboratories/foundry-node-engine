// persist.js — temporary, per-page workspace persistence for the example gallery.
// ===============================================================================
// Snapshots the WHOLE virtual FS (the npm install in node_modules + Vite's
// .vite dep-optimize cache + your source) into IndexedDB, so a PAGE REFRESH
// restores the built workspace instead of re-installing and re-building. The
// big blob rides the engine's snapshot store (`fp.save`/`fp.load` → IndexedDB);
// a tiny localStorage record carries the TTL clock so we never rewrite tens of
// MB just to bump a timestamp.
//
// Lifetime (what the user asked for):
//   • survives UNLIMITED refreshes while you stay on the page;
//   • expires only when you navigate AWAY for more than `ttlMs` (default 5 min)
//     — measured as the gap between the page going hidden/unloaded and the next
//     load — or when you press Reset.
//
// Mechanism: while the page lives, a heartbeat (+ visibilitychange/pagehide)
// writes `lastSeenAt = now`. On boot we restore only if `now - lastSeenAt <= ttl`.
// A refresh has a ~0 gap → always restores; a long absence → discarded. Keyed by
// `location.pathname`, so `/react/` and `/vue/` keep separate workspaces + clocks.
import { defaultSnapshotStore } from "/dist/browser.js";

// ── side-blob store (raw bytes, e.g. a SQLite file) ──────────────────────────
// The VFS snapshot is whole-volume + replace-on-restore, so a small, frequently-
// changing file (the DB) can't ride a second snapshot. We keep its bytes in a
// tiny separate IndexedDB and write them back into the VFS after the big restore.
const BLOB_DB = "foundry-node-engine-persist";
const BLOB_STORE = "blobs";
function openBlobDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(BLOB_DB, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(BLOB_STORE)) r.result.createObjectStore(BLOB_STORE); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function blobTx(mode, run) {
  const db = await openBlobDb();
  return new Promise((resolve, reject) => {
    const req = run(db.transaction(BLOB_STORE, mode).objectStore(BLOB_STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function createPersistence({ key = location.pathname, ttlMs = 5 * 60 * 1000 } = {}) {
  const store = defaultSnapshotStore();
  const metaKey = "fne-persist:" + key;
  const blobKey = (name) => key + ":" + name;

  const readMeta = () => {
    try { return JSON.parse(localStorage.getItem(metaKey) || "null"); } catch { return null; }
  };
  const writeMeta = (m) => {
    try { localStorage.setItem(metaKey, JSON.stringify(m)); } catch { /* private mode / quota */ }
  };
  // Cheap (localStorage-only) "the page is still alive" stamp.
  const touch = () => {
    const m = readMeta();
    writeMeta({ savedAt: (m && m.savedAt) || 0, lastSeenAt: Date.now() });
  };

  let lastSave = 0;

  return {
    key,

    /** A snapshot exists AND the away-gap is within the TTL (→ safe to restore). */
    isFresh() {
      const m = readMeta();
      return !!(m && m.savedAt && Date.now() - m.lastSeenAt <= ttlMs);
    },

    /** Restore the VFS snapshot into `fp`. Returns true if one was loaded. */
    async restore(fp) {
      const ok = await fp.load(key);
      if (ok) { touch(); lastSave = Date.now(); }
      return ok;
    },

    /** Snapshot the whole VFS into IndexedDB and stamp the metadata.
     *  `exclude: []` overrides fp.save's DEFAULT (which drops node_modules to keep
     *  portable snapshots small) — here node_modules IS the point: persisting it is
     *  what lets a refresh skip the npm install. */
    async save(fp) {
      await fp.save(key, { exclude: [] });
      lastSave = Date.now();
      writeMeta({ savedAt: Date.now(), lastSeenAt: Date.now() });
    },

    /** Wipe the snapshot + metadata + any side blobs (the Reset button). */
    async reset(blobNames = []) {
      try { await store.delete(key); } catch { /* ignore */ }
      try { localStorage.removeItem(metaKey); } catch { /* ignore */ }
      for (const n of blobNames) { try { await blobTx("readwrite", (s) => s.delete(blobKey(n))); } catch { /* ignore */ } }
    },

    /** Persist a raw byte blob (Uint8Array) under `name` — cheap + frequent-safe,
     *  for a small file like the SQLite DB. */
    async saveBytes(name, bytes) {
      try { await blobTx("readwrite", (s) => s.put(bytes, blobKey(name))); return true; } catch { return false; }
    },
    /** Read back a byte blob saved with `saveBytes`, or null. */
    async loadBytes(name) {
      try { return (await blobTx("readonly", (s) => s.get(blobKey(name)))) || null; } catch { return null; }
    },

    /** Keep `lastSeenAt` fresh while the page lives, and stamp it on hide/unload.
     *  `onHide()` (optional) is called — throttled to once per `minResaveMs` — when
     *  the page is hidden, so in-page edits get re-captured before you leave.
     *  Returns a stop() fn. */
    startHeartbeat({ intervalMs = 30000, onHide, minResaveMs = 30000 } = {}) {
      touch();
      const t = setInterval(touch, intervalMs);
      const onVis = () => {
        if (document.visibilityState !== "hidden") return;
        touch(); // stamp the TTL clock even if we skip the (throttled) re-save
        if (onHide && Date.now() - lastSave >= minResaveMs) {
          lastSave = Date.now();
          Promise.resolve(onHide()).catch(() => {});
        }
      };
      addEventListener("visibilitychange", onVis);
      addEventListener("pagehide", touch);
      addEventListener("beforeunload", touch);
      return () => {
        clearInterval(t);
        removeEventListener("visibilitychange", onVis);
        removeEventListener("pagehide", touch);
        removeEventListener("beforeunload", touch);
      };
    },
  };
}
