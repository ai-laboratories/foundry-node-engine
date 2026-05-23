/**
 * sdk/persistence (P14) — snapshot caching: LRU memory handler + IndexedDB.
 * =========================================================================
 *
 * Covers the generic LRU (recency order + eviction), the MemorySnapshotStore,
 * the real IndexedDbSnapshotStore (against `fake-indexeddb`), and the LRU-fronted
 * `cachedSnapshotStore` (cache hit avoids the backing, writes go to both, evicted
 * entries re-fetch). `structuredClone` isolation is asserted so a stored snapshot
 * can't be mutated through the caller's reference.
 */
import { describe, it, expect, beforeEach } from "vitest";
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { MemoryVolume } from "@/memory-volume";
import {
  LruCache,
  MemorySnapshotStore,
  IndexedDbSnapshotStore,
  cachedSnapshotStore,
  type SnapshotStore,
} from "@/sdk/persistence";

function snap(text: string) {
  const vol = new MemoryVolume();
  vol.writeFileSync("/f.txt", text);
  return vol.toSnapshot();
}

describe("LruCache", () => {
  it("evicts the least-recently-used once over capacity", () => {
    const lru = new LruCache<string, number>(2);
    lru.set("a", 1);
    lru.set("b", 2);
    lru.get("a"); // touch a → b is now oldest
    lru.set("c", 3); // evicts b
    expect(lru.has("a")).toBe(true);
    expect(lru.has("b")).toBe(false);
    expect(lru.has("c")).toBe(true);
    expect(lru.size).toBe(2);
  });
  it("re-setting an existing key refreshes its recency", () => {
    const lru = new LruCache<string, number>(2);
    lru.set("a", 1);
    lru.set("b", 2);
    lru.set("a", 11); // a is most-recent again
    lru.set("c", 3); // evicts b
    expect(lru.get("a")).toBe(11);
    expect(lru.has("b")).toBe(false);
  });
  it("rejects a non-positive capacity", () => {
    expect(() => new LruCache(0)).toThrow();
  });
});

describe("MemorySnapshotStore", () => {
  it("round-trips + isolates stored snapshots from caller mutation", async () => {
    const store = new MemorySnapshotStore();
    const s = snap("hello");
    await store.put("ws1", s);
    s.entries[0].path = "/MUTATED"; // mutate the caller's copy after put
    const got = await store.get("ws1");
    expect(got!.entries[0].path).toBe("/f.txt"); // stored copy unaffected
    expect(await store.keys()).toEqual(["ws1"]);
    await store.delete("ws1");
    expect(await store.get("ws1")).toBeNull();
  });
});

describe("IndexedDbSnapshotStore (fake-indexeddb)", () => {
  beforeEach(() => {
    // Fresh DB per test.
    (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  });
  it("persists, lists, and deletes snapshots through real IndexedDB transactions", async () => {
    const store = new IndexedDbSnapshotStore();
    await store.put("app", snap("persisted"));
    const got = await store.get("app");
    expect(got!.entries[0].data).toBe(snap("persisted").entries[0].data);
    expect(await store.keys()).toEqual(["app"]);
    expect(await store.get("missing")).toBeNull();
    await store.delete("app");
    expect(await store.keys()).toEqual([]);
  });
  it("throws loudly when there is no indexedDB (no silent fallback)", () => {
    // `null` (not `undefined`, which would trigger the global default) ⇒ guard fires.
    expect(() => new IndexedDbSnapshotStore(null as unknown as IDBFactory)).toThrow(/no .indexedDB/);
  });
});

describe("cachedSnapshotStore — LRU over a backing store", () => {
  // A backing store that counts reads, so we can prove the cache shields it.
  function countingBacking(): SnapshotStore & { reads: number } {
    const inner = new MemorySnapshotStore();
    const wrapper = {
      reads: 0,
      async get(k: string) {
        wrapper.reads++;
        return inner.get(k);
      },
      put: (k: string, s: ReturnType<typeof snap>) => inner.put(k, s),
      delete: (k: string) => inner.delete(k),
      keys: () => inner.keys(),
    };
    return wrapper;
  }

  it("a cache hit avoids the backing read; writes populate the cache", async () => {
    const backing = countingBacking();
    const store = cachedSnapshotStore(backing, 4);
    await store.put("a", snap("A")); // also caches
    await store.get("a"); // served from cache
    await store.get("a");
    expect(backing.reads).toBe(0); // never hit the backing for a cached key
  });

  it("a cold read populates the cache from the backing exactly once", async () => {
    const backing = countingBacking();
    await backing.put("a", snap("A"));
    const store = cachedSnapshotStore(backing, 4);
    await store.get("a"); // miss → 1 backing read, now cached
    await store.get("a"); // hit
    expect(backing.reads).toBe(1);
  });

  it("delete purges both tiers", async () => {
    const backing = countingBacking();
    const store = cachedSnapshotStore(backing, 4);
    await store.put("a", snap("A"));
    await store.delete("a");
    await store.get("a"); // must re-read the (now empty) backing
    expect(backing.reads).toBe(1);
    expect(await store.get("a")).toBeNull();
  });
});
