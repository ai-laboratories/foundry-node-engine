/**
 * sdk/persistence — snapshot caching: an LRU memory handler over IndexedDB.
 * =========================================================================
 *
 * FoundryNodeEngine persists a workspace as a `VolumeSnapshot` (the CR9 format). The
 * SDK keeps the active snapshot in IndexedDB so a reload restores the app, and
 * fronts it with a bounded in-memory LRU so repeated reads/writes don't churn
 * the database. Two tiers, matching NodePod's "IndexedDB cache + LRU memory
 * handler":
 *
 *   - `SnapshotStore`           — the async key→snapshot interface.
 *   - `MemorySnapshotStore`     — a `Map` impl (SSR / Node / no-IndexedDB).
 *   - `IndexedDbSnapshotStore`  — the persistent browser impl (one object store).
 *   - `LruCache`                — a generic bounded LRU (recency-ordered).
 *   - `cachedSnapshotStore`     — composes the LRU in front of any backing
 *                                 store (the "memory handler").
 *
 * No silent fallback (CR7): asking for `IndexedDbSnapshotStore` where there's no
 * `indexedDB` throws loudly — the caller picks `MemorySnapshotStore` explicitly.
 */

import type { VolumeSnapshot } from "../memory-volume";

/** Async key→snapshot persistence. */
export interface SnapshotStore {
  get(key: string): Promise<VolumeSnapshot | null>;
  put(key: string, snapshot: VolumeSnapshot): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

// ---- in-memory store (SSR / Node / tests) ------------------------------

/** A `Map`-backed `SnapshotStore`. Snapshots are cloned on the way in/out so a
 *  later mutation of the caller's object can't corrupt the stored copy. */
export class MemorySnapshotStore implements SnapshotStore {
  private store = new Map<string, VolumeSnapshot>();

  async get(key: string): Promise<VolumeSnapshot | null> {
    const v = this.store.get(key);
    return v ? structuredClone(v) : null;
  }
  async put(key: string, snapshot: VolumeSnapshot): Promise<void> {
    this.store.set(key, structuredClone(snapshot));
  }
  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
  async keys(): Promise<string[]> {
    return [...this.store.keys()];
  }
}

// ---- IndexedDB store (browser) -----------------------------------------

const DB_NAME = "foundry-node-engine";
const STORE_NAME = "snapshots";
const DB_VERSION = 1;

/** Promisify an IDBRequest. */
function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

/**
 * A `SnapshotStore` over IndexedDB. One database (`foundry-node-engine`) with a single
 * object store (`snapshots`) keyed by workspace id. The DB is opened lazily +
 * memoised. Throws loudly at construction if `indexedDB` is absent.
 */
export class IndexedDbSnapshotStore implements SnapshotStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(private idb: IDBFactory = (globalThis as { indexedDB?: IDBFactory }).indexedDB!) {
    if (!this.idb) {
      throw new Error("IndexedDbSnapshotStore: no `indexedDB` in this environment — use MemorySnapshotStore");
    }
  }

  private db(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const open = this.idb.open(DB_NAME, DB_VERSION);
        open.onupgradeneeded = () => {
          if (!open.result.objectStoreNames.contains(STORE_NAME)) open.result.createObjectStore(STORE_NAME);
        };
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error ?? new Error("IndexedDB open failed"));
      });
    }
    return this.dbPromise;
  }

  private async tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.db();
    const store = db.transaction(STORE_NAME, mode).objectStore(STORE_NAME);
    return reqToPromise(run(store));
  }

  async get(key: string): Promise<VolumeSnapshot | null> {
    return (await this.tx("readonly", (s) => s.get(key) as IDBRequest<VolumeSnapshot | undefined>)) ?? null;
  }
  async put(key: string, snapshot: VolumeSnapshot): Promise<void> {
    await this.tx("readwrite", (s) => s.put(snapshot, key) as IDBRequest<IDBValidKey>);
  }
  async delete(key: string): Promise<void> {
    await this.tx("readwrite", (s) => s.delete(key) as IDBRequest<undefined>);
  }
  async keys(): Promise<string[]> {
    return (await this.tx("readonly", (s) => s.getAllKeys() as IDBRequest<IDBValidKey[]>)).map(String);
  }
}

// ---- generic LRU --------------------------------------------------------

/**
 * A bounded least-recently-used cache. A `Map` preserves insertion order, so
 * "touch" = delete + re-set moves a key to the most-recent end; eviction drops
 * the first (oldest) key once `max` is exceeded.
 */
export class LruCache<K, V> {
  private map = new Map<K, V>();
  constructor(private max: number) {
    if (max < 1) throw new Error("LruCache: max must be >= 1");
  }

  get(key: K): V | undefined {
    if (!this.map.has(key)) return undefined;
    const v = this.map.get(key)!;
    this.map.delete(key);
    this.map.set(key, v); // re-insert → most recent
    return v;
  }
  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) {
      this.map.delete(this.map.keys().next().value as K); // evict oldest
    }
  }
  has(key: K): boolean {
    return this.map.has(key);
  }
  delete(key: K): boolean {
    return this.map.delete(key);
  }
  get size(): number {
    return this.map.size;
  }
  keys(): K[] {
    return [...this.map.keys()];
  }
}

// ---- LRU-fronted store (the "memory handler") --------------------------

/**
 * Compose an in-memory LRU in front of a backing `SnapshotStore`. Reads hit the
 * cache first (and populate it on a miss); writes go to both; deletes purge
 * both. The cache is invisible for correctness — it only saves IndexedDB
 * round-trips — so a `max`-bounded LRU is safe (an evicted entry is re-fetched).
 */
export function cachedSnapshotStore(backing: SnapshotStore, maxCached = 8): SnapshotStore {
  const cache = new LruCache<string, VolumeSnapshot>(maxCached);
  return {
    async get(key) {
      const hit = cache.get(key);
      if (hit) return structuredClone(hit);
      const v = await backing.get(key);
      if (v) cache.set(key, structuredClone(v));
      return v;
    },
    async put(key, snapshot) {
      cache.set(key, structuredClone(snapshot));
      await backing.put(key, snapshot);
    },
    async delete(key) {
      cache.delete(key);
      await backing.delete(key);
    },
    keys: () => backing.keys(),
  };
}

/**
 * The default persistence for a browser SDK: an LRU over IndexedDB when it's
 * available, else an LRU over an in-memory store (Node/SSR). Picks explicitly —
 * no silent capability fallback inside the IndexedDB path itself.
 */
export function defaultSnapshotStore(maxCached = 8): SnapshotStore {
  const hasIdb = typeof (globalThis as { indexedDB?: IDBFactory }).indexedDB !== "undefined";
  return cachedSnapshotStore(hasIdb ? new IndexedDbSnapshotStore() : new MemorySnapshotStore(), maxCached);
}
