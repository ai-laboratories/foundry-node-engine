/**
 * os/snapshot — overlay (de)serialisation + the snapshot stores.
 */
import { describe, it, expect } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import {
  serializeOverlay,
  deserializeOverlay,
  makeSnapshot,
  MemoryOsSnapshotStore,
  IndexedDbOsSnapshotStore,
} from "@/os/snapshot";
import { OS_SECTOR_SIZE } from "@/os/os-engine";

function sector(fill: number): Uint8Array {
  return new Uint8Array(OS_SECTOR_SIZE).fill(fill);
}

describe("overlay (de)serialisation", () => {
  it("round-trips sparse sectors, binary-safe (bytes > 127), sorted by index", () => {
    const hi = new Uint8Array(OS_SECTOR_SIZE);
    hi[0] = 0xff;
    hi[1] = 0x80;
    hi[OS_SECTOR_SIZE - 1] = 0xfe;
    const entries: Array<[number, Uint8Array]> = [
      [9, sector(0x11)],
      [2, hi],
    ];
    const wire = serializeOverlay(entries);
    expect(wire.sectors.map(([i]) => i)).toEqual([2, 9]); // sorted

    const back = deserializeOverlay(wire);
    const byIdx = new Map(back.map(([i, b]) => [i, b]));
    expect(byIdx.get(2)![0]).toBe(0xff);
    expect(byIdx.get(2)![1]).toBe(0x80);
    expect(byIdx.get(2)![OS_SECTOR_SIZE - 1]).toBe(0xfe);
    expect(byIdx.get(9)!.every((b) => b === 0x11)).toBe(true);
    expect(byIdx.get(2)!.length).toBe(OS_SECTOR_SIZE);
  });

  it("makeSnapshot wraps one device's overlay in a versioned envelope", () => {
    const snap = makeSnapshot("root", [[1, sector(5)]]);
    expect(snap).toMatchObject({ version: 1, kind: "foundry-os", sectorSize: OS_SECTOR_SIZE });
    expect(snap.devices.root.sectors).toHaveLength(1);
  });
});

describe("MemoryOsSnapshotStore", () => {
  it("get/put/delete/keys, and stores a defensive clone", async () => {
    const store = new MemoryOsSnapshotStore();
    const snap = makeSnapshot("root", [[0, sector(1)]]);
    await store.put("a", snap);
    // Mutating the original after put must not change the stored copy.
    snap.devices.root.sectors = [];
    const got = await store.get("a");
    expect(got?.devices.root.sectors).toHaveLength(1);
    expect(await store.keys()).toEqual(["a"]);
    await store.delete("a");
    expect(await store.get("a")).toBeNull();
  });
});

describe("IndexedDbOsSnapshotStore (fake-indexeddb)", () => {
  it("persists and reads back a snapshot through its own DB", async () => {
    const store = new IndexedDbOsSnapshotStore(new IDBFactory());
    const snap = makeSnapshot("root", [[3, sector(0xaa)]]);
    await store.put("proj", snap);
    const got = await store.get("proj");
    expect(got?.devices.root.sectors[0][0]).toBe(3);
    expect(deserializeOverlay(got!.devices.root)[0][1][0]).toBe(0xaa);
    expect(await store.keys()).toContain("proj");
  });

  it("throws loudly when there is no indexedDB (no silent fallback)", () => {
    expect(() => new IndexedDbOsSnapshotStore(undefined as unknown as IDBFactory)).toThrow(/MemoryOsSnapshotStore/);
  });
});
