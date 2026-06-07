/**
 * M5c.1 — two harts over ONE shared memory keep separate registers/TLB.
 * ====================================================================
 *
 * The crux of M5c (docs/os-engine-M5.md §2.1): instantiating the core twice over one
 * `SharedArrayBuffer` must NOT make the harts share `X`/`F`/TLB (which used to be heap
 * `StaticArray`s at the same address). After M5c.1 they live in per-hart regions keyed
 * by `hartId`, so each instance's registers are private — but the **guest RAM is shared**.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { WasmRv64, makeSharedMemory } from "@/os/machines/rv64/wasm-cpu";

const wasmPath = fileURLToPath(new URL("./rv64-core.wasm", import.meta.url));
const hasWasm = fs.existsSync(wasmPath);
const wasm = hasWasm ? new Uint8Array(fs.readFileSync(wasmPath)) : new Uint8Array();

describe.skipIf(!hasWasm)("M5c.1 — two harts share memory but not registers", () => {
  it("registers are per-hart; guest RAM is shared", () => {
    const shared = makeSharedMemory(8);
    // hart 0 owns the shared init; hart 1 only does per-hart init over the SAME memory
    const h0 = new WasmRv64(wasm, () => {}, undefined, undefined, 8, shared);
    h0.init(8);
    const h1 = new WasmRv64(wasm, () => {}, undefined, undefined, 8, shared);
    h1.initHart(1, 8);

    expect(h0.memory).toBe(h1.memory); // the same SharedArrayBuffer

    // Registers must NOT collide: write the same reg index on each hart with different values.
    for (let i = 1; i < 32; i++) {
      h0.setReg(i, BigInt(0xa0000 + i));
      h1.setReg(i, BigInt(0xb0000 + i));
    }
    for (let i = 1; i < 32; i++) {
      expect(h0.getReg(i)).toBe(BigInt(0xa0000 + i)); // hart 0 kept its values
      expect(h1.getReg(i)).toBe(BigInt(0xb0000 + i)); // hart 1 kept its values
    }

    // Guest RAM IS shared: hart 0 writes, hart 1 reads the same bytes.
    const addr = 0x80002000n;
    h0.loadBlob(addr, new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    expect([...h1.readBlob(addr, 4)]).toEqual([0xde, 0xad, 0xbe, 0xef]);
  });

  it("a third hart gets its own region too", () => {
    const shared = makeSharedMemory(8);
    const h0 = new WasmRv64(wasm, () => {}, undefined, undefined, 8, shared);
    h0.init(8);
    const h2 = new WasmRv64(wasm, () => {}, undefined, undefined, 8, shared);
    h2.initHart(2, 8);
    h0.setReg(7, 0x1111n);
    h2.setReg(7, 0x2222n);
    expect(h0.getReg(7)).toBe(0x1111n);
    expect(h2.getReg(7)).toBe(0x2222n);
  });
});
