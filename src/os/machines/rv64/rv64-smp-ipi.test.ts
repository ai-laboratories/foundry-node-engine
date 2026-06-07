/**
 * M5c.3 — IPIs (CLINT/SBI) + one shared mtime clock across harts.
 * ==============================================================
 *
 * Deterministic (no threads): `sbi_send_ipi` sets the TARGET hart's shared pending word;
 * a running hart consumes its own at the chunk boundary (→ software interrupt). And `mtime`
 * is one shared clock — published per chunk to `MTIME_ADDR` and adopted by every hart, so
 * they agree on time (the prerequisite for SMP timekeeping).
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { WasmRv64, makeSharedMemory } from "@/os/machines/rv64/wasm-cpu";

const wasmPath = fileURLToPath(new URL("./rv64-core.wasm", import.meta.url));
const hasWasm = fs.existsSync(wasmPath);
const wasm = hasWasm ? new Uint8Array(fs.readFileSync(wasmPath)) : new Uint8Array();

const ECALL = new Uint8Array([0x73, 0x00, 0x00, 0x00]);
const JAL_SELF = new Uint8Array([0x6f, 0x00, 0x00, 0x00]); // jal x0, 0 — spin in place
const IPI_BASE = 0xf8200, MTIME_ADDR = 0xf8100;
const mk = () => new WasmRv64(wasm, () => {}, undefined, undefined, 8, undefined);
const sbi = (h: WasmRv64, eid: bigint, fid: bigint, a0: bigint, a1: bigint, a2: bigint, at: bigint) => {
  h.setPriv(1);
  h.setReg(17, eid); h.setReg(16, fid); h.setReg(10, a0); h.setReg(11, a1); h.setReg(12, a2);
  h.loadBlob(at, ECALL); h.setPc(at); h.run(1, 4n);
};

describe.skipIf(!hasWasm)("M5c.3 — IPIs + shared mtime", () => {
  it("sbi_send_ipi sets the target hart's pending bit; a running hart consumes it", () => {
    const shared = makeSharedMemory(8);
    const mem = new Uint8Array(shared.buffer);
    const h0 = new WasmRv64(wasm, () => {}, undefined, undefined, 8, shared);
    h0.init(8);
    const h1 = new WasmRv64(wasm, () => {}, undefined, undefined, 8, shared);
    h1.initHart(1, 8);
    const IPI1 = IPI_BASE + 1 * 4; // hart 1's word

    // hart 0 → sbi_send_ipi(hart_mask = 1<<1, base = 0)
    sbi(h0, 0x735049n, 0n, 0b10n, 0n, 0n, 0x80000000n);
    expect(mem[IPI1]).toBe(1); // hart 1's IPI is pending

    // start hart 1, then run it → it consumes its own IPI at the chunk boundary
    sbi(h0, 0x48534dn, 0n, 1n, 0x80001000n, 0n, 0x80000010n); // hart_start(1, 0x80001000, 0)
    h1.wakeHart();
    h1.loadBlob(0x80001000n, JAL_SELF);
    h1.run(5, 4n);
    expect(mem[IPI1]).toBe(0); // consumed
  });

  it("mtime is one shared clock — published per chunk, adopted by other harts", () => {
    const shared = makeSharedMemory(8);
    const dv = new DataView(shared.buffer);
    const h0 = new WasmRv64(wasm, () => {}, undefined, undefined, 8, shared);
    h0.init(8);
    h0.setPriv(1);
    h0.loadBlob(0x80000000n, JAL_SELF);
    h0.setPc(0x80000000n);
    h0.run(100, 4n); // 100 insns × 4 ticks
    expect(dv.getBigUint64(MTIME_ADDR, true)).toBe(400n); // hart 0 published the clock

    // hart 1 adopts that clock and advances the SAME word (not restarting from 0)
    const h1 = new WasmRv64(wasm, () => {}, undefined, undefined, 8, shared);
    h1.initHart(1, 8);
    sbi(h0, 0x48534dn, 0n, 1n, 0x80002000n, 0n, 0x80000010n); // hart_start (also advances mtime a little)
    h1.wakeHart();
    h1.loadBlob(0x80002000n, JAL_SELF);
    h1.run(10, 4n);
    expect(dv.getBigUint64(MTIME_ADDR, true)).toBeGreaterThan(400n); // built on hart 0's value → adopted
  });
});
