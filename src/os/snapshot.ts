/**
 * os/snapshot — persist a FoundryOS disk overlay (the copy-on-write sectors).
 * ===========================================================================
 *
 * A FoundryOS disk is an immutable base image + a sparse copy-on-write overlay of
 * the sectors the guest has written. Persisting the *overlay* (not the whole disk)
 * is what makes a workspace survive a refresh — the CheerpOS `cjFS_…` model, but
 * clean-room and sector-keyed. This mirrors `sdk/persistence.ts` (the FNE snapshot
 * store) one runtime-category over, with its own IndexedDB database so the two
 * never collide.
 *
 * The on-the-wire form is JSON-safe (base64 sectors) so it round-trips through
 * IndexedDB / `structuredClone` / `postMessage` unchanged.
 */

import { bytesToBase64, base64ToBytes } from "../helpers/byte-encoding";
import { OS_SECTOR_SIZE } from "./os-engine";

/** A single device's sparse overlay: `[sectorIndex, base64(512 bytes)]` pairs. */
export interface OsDeviceOverlay {
  sectors: Array<[number, string]>;
}

/** A portable, versioned FoundryOS disk snapshot (one or more device overlays). */
export interface OsSnapshot {
  version: 1;
  kind: "foundry-os";
  sectorSize: number;
  /** Keyed by device name (e.g. "root"). */
  devices: Record<string, OsDeviceOverlay>;
}

/** Async key → snapshot persistence (the OS analog of FNE's `SnapshotStore`). */
export interface OsSnapshotStore {
  get(key: string): Promise<OsSnapshot | null>;
  put(key: string, snapshot: OsSnapshot): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

// --- (de)serialise one device's overlay ----------------------------------

/** Sparse overlay entries → JSON-safe form (sorted by sector for determinism). */
export function serializeOverlay(entries: Iterable<[number, Uint8Array]>): OsDeviceOverlay {
  const sectors: Array<[number, string]> = [];
  for (const [idx, bytes] of entries) sectors.push([idx, bytesToBase64(bytes)]);
  sectors.sort((a, b) => a[0] - b[0]);
  return { sectors };
}

/** JSON-safe overlay → sparse entries (each padded/truncated to a full sector). */
export function deserializeOverlay(overlay: OsDeviceOverlay): Array<[number, Uint8Array]> {
  return overlay.sectors.map(([idx, b64]) => {
    const raw = base64ToBytes(b64);
    const sector = new Uint8Array(OS_SECTOR_SIZE);
    sector.set(raw.subarray(0, OS_SECTOR_SIZE));
    return [idx, sector] as [number, Uint8Array];
  });
}

/** Build a single-device snapshot from live overlay entries. */
export function makeSnapshot(deviceName: string, entries: Iterable<[number, Uint8Array]>): OsSnapshot {
  return {
    version: 1,
    kind: "foundry-os",
    sectorSize: OS_SECTOR_SIZE,
    devices: { [deviceName]: serializeOverlay(entries) },
  };
}

// --- in-memory store (SSR / Node / tests) --------------------------------

/** A `Map`-backed `OsSnapshotStore`. Snapshots are cloned in/out so a later
 *  mutation can't corrupt the stored copy. */
export class MemoryOsSnapshotStore implements OsSnapshotStore {
  private store = new Map<string, OsSnapshot>();
  async get(key: string): Promise<OsSnapshot | null> {
    const v = this.store.get(key);
    return v ? structuredClone(v) : null;
  }
  async put(key: string, snapshot: OsSnapshot): Promise<void> {
    this.store.set(key, structuredClone(snapshot));
  }
  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
  async keys(): Promise<string[]> {
    return [...this.store.keys()];
  }
}

// --- IndexedDB store (browser) -------------------------------------------

const DB_NAME = "foundry-os";
const STORE_NAME = "overlays";
const DB_VERSION = 1;

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

/**
 * An `OsSnapshotStore` over IndexedDB — its OWN database (`foundry-os`), separate
 * from FNE's `foundry-node-engine` DB so the two runtimes never collide. Throws
 * loudly at construction if `indexedDB` is absent (no silent fallback — the caller
 * picks `MemoryOsSnapshotStore` explicitly).
 */
export class IndexedDbOsSnapshotStore implements OsSnapshotStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(private idb: IDBFactory = (globalThis as { indexedDB?: IDBFactory }).indexedDB!) {
    if (!this.idb) {
      throw new Error("IndexedDbOsSnapshotStore: no `indexedDB` in this environment — use MemoryOsSnapshotStore");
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

  async get(key: string): Promise<OsSnapshot | null> {
    return (await this.tx("readonly", (s) => s.get(key) as IDBRequest<OsSnapshot | undefined>)) ?? null;
  }
  async put(key: string, snapshot: OsSnapshot): Promise<void> {
    await this.tx("readwrite", (s) => s.put(snapshot, key) as IDBRequest<IDBValidKey>);
  }
  async delete(key: string): Promise<void> {
    await this.tx("readwrite", (s) => s.delete(key) as IDBRequest<undefined>);
  }
  async keys(): Promise<string[]> {
    return (await this.tx("readonly", (s) => s.getAllKeys() as IDBRequest<IDBValidKey[]>)).map(String);
  }
}

/** The default OS persistence: IndexedDB when available, else in-memory. Picks
 *  explicitly (no silent capability fallback inside the IndexedDB path). */
export function defaultOsSnapshotStore(): OsSnapshotStore {
  const hasIdb = typeof (globalThis as { indexedDB?: IDBFactory }).indexedDB !== "undefined";
  return hasIdb ? new IndexedDbOsSnapshotStore() : new MemoryOsSnapshotStore();
}
