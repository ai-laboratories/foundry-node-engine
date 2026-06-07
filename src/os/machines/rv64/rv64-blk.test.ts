/**
 * virtio-blk persistence (M3) — the BlockDevice + overlay layer the guest disk
 * sits on. Deterministic; no kernel. The full guest↔virtio-blk↔host path is
 * exercised by the guarded `rv64-wasm-disk.test.ts`.
 */
import { describe, it, expect } from "vitest";
import { BlockDevice } from "@/os/block-device";
import { makeSnapshot, deserializeOverlay } from "@/os/snapshot";

describe("virtio-blk disk (BlockDevice + COW overlay)", () => {
  it("a size-only BLANK disk reports its capacity and reads zeros", async () => {
    const dev = new BlockDevice({ name: "disk", size: 16 * 1024 * 1024 });
    expect(dev.sectorCount).toBe(32768); // 16 MiB / 512
    const s = await dev.readSectors(0, 4); // unwritten → zeros (regression: was a base fetch)
    expect(s.length).toBe(2048);
    expect(s.every((b) => b === 0)).toBe(true);
  });

  it("guest writes go to the overlay and survive a snapshot → restore (a 'refresh')", async () => {
    const dev = new BlockDevice({ name: "disk", size: 16 * 1024 * 1024 });
    const tok = new Uint8Array(512);
    new TextEncoder().encodeInto("SURVIVES_REFRESH", tok);
    dev.writeSectors(5, tok);
    expect(dev.overlayEntries().length).toBe(1);
    expect(dev.isDirty).toBe(true);

    // persist the overlay, then restore it into a fresh device (the reboot)
    const snap = makeSnapshot(dev.name, dev.overlayEntries());
    const dev2 = new BlockDevice({ name: "disk", size: 16 * 1024 * 1024 });
    expect((await dev2.readSectors(5, 1)).every((b) => b === 0)).toBe(true); // fresh: zeros
    dev2.loadOverlay(deserializeOverlay(snap.devices["disk"]));
    const back = await dev2.readSectors(5, 1);
    expect(new TextDecoder().decode(back.subarray(0, 16))).toBe("SURVIVES_REFRESH");
  });

  it("the snapshot overlay is JSON/base64-safe (round-trips through a store)", () => {
    const dev = new BlockDevice({ name: "disk", size: 1024 * 1024 });
    dev.writeSectors(0, new Uint8Array(512).fill(0xab));
    const snap = makeSnapshot(dev.name, dev.overlayEntries());
    const wire = JSON.parse(JSON.stringify(snap)); // survives structured-clone / IndexedDB
    const entries = deserializeOverlay(wire.devices["disk"]);
    expect(entries[0][0]).toBe(0);
    expect(entries[0][1].every((b) => b === 0xab)).toBe(true);
  });
});
