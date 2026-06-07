/**
 * M5a.1 — the RV64 core's guest RAM is a SHARED linear memory.
 * ===========================================================
 *
 * SMP (M5c) runs several harts on several worker threads over ONE guest RAM, which
 * requires the WASM memory to be a `SharedArrayBuffer` (imported, not exported). This
 * pins the invariants: the memory is shared, sized exactly to `memMiB` (no 2 GiB waste),
 * and snapshots still slice into a *non-shared* buffer (so they stay transferable).
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { WasmRv64, makeSharedMemory, pagesForMem } from "@/os/machines/rv64/wasm-cpu";

const wasmPath = fileURLToPath(new URL("./rv64-core.wasm", import.meta.url));
const hasWasm = fs.existsSync(wasmPath);

describe("M5a.1 — shared guest memory", () => {
  it("pagesForMem covers the 1 MiB control region + guest RAM", () => {
    expect(pagesForMem(0)).toBe(16); // RAM_BASE 0x100000 = 16 pages
    expect(pagesForMem(256)).toBe(4112); // 16 + 256·16
    expect(pagesForMem(2048)).toBe(32784); // the 2 GiB ceiling (== maximumMemory)
  });

  it("makeSharedMemory returns a SharedArrayBuffer sized exactly to memMiB", () => {
    const mem = makeSharedMemory(64);
    expect(mem.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(mem.buffer.byteLength).toBe(pagesForMem(64) * 65536); // sized, not the 2 GiB max
  });

  (hasWasm ? it : it.skip)("the core imports that shared memory as its guest RAM", () => {
    const wasm = new Uint8Array(fs.readFileSync(wasmPath));
    const core = new WasmRv64(wasm, () => {}, undefined, undefined, 64);
    core.init(64);
    // guest RAM is shared (so harts can share it) and sized to memMiB
    expect(core.memory.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(core.memory.buffer.byteLength).toBe(pagesForMem(64) * 65536);
    // a snapshot slice must be a NON-shared, transferable copy
    const snap = core.saveSnapshot();
    expect(snap.ram.buffer).toBeInstanceOf(ArrayBuffer);
    expect(snap.ram.buffer).not.toBeInstanceOf(SharedArrayBuffer);
    expect(snap.ram.length).toBe(64 * 1024 * 1024);
  });

  (hasWasm ? it : it.skip)("an externally-provided shared memory is adopted (SMP path)", () => {
    const wasm = new Uint8Array(fs.readFileSync(wasmPath));
    const shared = makeSharedMemory(64);
    const core = new WasmRv64(wasm, () => {}, undefined, undefined, 64, shared);
    expect(core.memory).toBe(shared); // the orchestrator's memory, not a fresh one
  });
});
