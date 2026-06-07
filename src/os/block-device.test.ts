/**
 * block-device — immutable base + copy-on-write overlay + byte-range fetch.
 * Unit-level (no worker): proves the disk semantics the channel relies on.
 */
import { describe, it, expect } from "vitest";
import { BlockDevice } from "@/os/block-device";
import { OS_SECTOR_SIZE } from "@/os/os-engine";

function baseImage(sectors: number): Uint8Array {
  const buf = new Uint8Array(sectors * OS_SECTOR_SIZE);
  // Mark each sector's first byte with its index so reads are identifiable.
  for (let i = 0; i < sectors; i++) buf[i * OS_SECTOR_SIZE] = i + 1;
  return buf;
}

describe("BlockDevice (in-memory base + COW overlay)", () => {
  it("reads the immutable base by sector", async () => {
    const dev = new BlockDevice({ name: "root", base: baseImage(4) });
    expect(dev.sectorCount).toBe(4);
    const s2 = await dev.readSectors(2, 1);
    expect(s2.length).toBe(OS_SECTOR_SIZE);
    expect(s2[0]).toBe(3); // sector 2 → marker (i+1)
  });

  it("reads multiple sectors contiguously", async () => {
    const dev = new BlockDevice({ name: "root", base: baseImage(4) });
    const all = await dev.readSectors(0, 4);
    expect(all.length).toBe(4 * OS_SECTOR_SIZE);
    expect([all[0], all[OS_SECTOR_SIZE], all[2 * OS_SECTOR_SIZE], all[3 * OS_SECTOR_SIZE]]).toEqual([1, 2, 3, 4]);
  });

  it("returns zeros for sectors past the base", async () => {
    const dev = new BlockDevice({ name: "root", base: baseImage(2) });
    const past = await dev.readSectors(10, 1);
    expect(past.every((b) => b === 0)).toBe(true);
  });

  it("write goes to the overlay and shadows the base; base is untouched", async () => {
    const base = baseImage(4);
    const dev = new BlockDevice({ name: "root", base });
    const sector = new Uint8Array(OS_SECTOR_SIZE).fill(0xab);
    dev.writeSectors(1, sector);
    expect(dev.isDirty).toBe(true);
    const read = await dev.readSectors(1, 1);
    expect(read[0]).toBe(0xab);
    expect(read.every((b) => b === 0xab)).toBe(true);
    // The base array itself must NOT have been mutated.
    expect(base[1 * OS_SECTOR_SIZE]).toBe(2);
  });

  it("rejects an unaligned write", async () => {
    const dev = new BlockDevice({ name: "root", base: baseImage(2) });
    expect(() => dev.writeSectors(0, new Uint8Array(100))).toThrow(/sector-aligned/);
  });

  it("overlayEntries / loadOverlay round-trips the written sectors", async () => {
    const dev = new BlockDevice({ name: "root", base: baseImage(4) });
    dev.writeSectors(3, new Uint8Array(OS_SECTOR_SIZE).fill(7));
    const entries = dev.overlayEntries();
    expect(entries.map(([i]) => i)).toEqual([3]);

    const dev2 = new BlockDevice({ name: "root", base: baseImage(4) });
    dev2.loadOverlay(entries);
    const read = await dev2.readSectors(3, 1);
    expect(read[0]).toBe(7);
  });

  it("reset() discards the overlay (disk reverts to base)", async () => {
    const dev = new BlockDevice({ name: "root", base: baseImage(4) });
    dev.writeSectors(2, new Uint8Array(OS_SECTOR_SIZE).fill(9));
    dev.reset();
    expect(dev.isDirty).toBe(false);
    const read = await dev.readSectors(2, 1);
    expect(read[0]).toBe(3); // back to the base marker
  });

  it("fetchRange encodes BOTH ?s=&e= query params and the Range header (plan §3.5)", async () => {
    const base = baseImage(8);
    const calls: Array<{ url: string; range: string | null }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const range = (init?.headers as Record<string, string> | undefined)?.Range ?? null;
      calls.push({ url, range });
      // Parse the query-param range and serve the slice (status 206).
      const m = /[?&]s=(\d+)&e=(\d+)/.exec(url)!;
      const s = Number(m[1]);
      const e = Number(m[2]);
      const slice = new Uint8Array(base.subarray(s, e + 1)); // copy → ArrayBuffer-backed body
      return new Response(slice, { status: 206 });
    };
    const dev = new BlockDevice({ name: "root", url: "https://cdn.example/root.img", size: base.length, fetchImpl: fakeFetch });
    expect(dev.sectorCount).toBe(8);

    const s5 = await dev.readSectors(5, 1);
    expect(s5[0]).toBe(6); // sector 5 marker (i+1)
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("s=2560&e=3071"); // sector 5 = bytes 2560..3071 inclusive
    expect(calls[0].range).toBe("bytes=2560-3071");

    // A second read of the same sector is served from cache (no extra fetch).
    await dev.readSectors(5, 1);
    expect(calls).toHaveLength(1);
  });

  it("a byte-range `url` base requires a `size`", () => {
    expect(() => new BlockDevice({ name: "root", url: "https://x/y.img" })).toThrow(/requires `size`/);
  });
});
