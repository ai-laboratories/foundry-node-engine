/**
 * M5c.2 — SBI HSM: hart 0 starts a secondary hart; the secondary parks until then.
 * ==============================================================================
 *
 * Deterministic (no threads yet): drives hart 0 through a real `SBI hart_start` ecall and
 * checks the shared HSM block flips the secondary to START_PENDING; then `wakeHart()` (what
 * the parked worker calls after `Atomics.wait`) makes it begin executing at the SBI entry.
 * STARTED=0, STOPPED=1, START_PENDING=2.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { WasmRv64, makeSharedMemory } from "@/os/machines/rv64/wasm-cpu";

const wasmPath = fileURLToPath(new URL("./rv64-core.wasm", import.meta.url));
const hasWasm = fs.existsSync(wasmPath);
const wasm = hasWasm ? new Uint8Array(fs.readFileSync(wasmPath)) : new Uint8Array();

const ECALL = new Uint8Array([0x73, 0x00, 0x00, 0x00]); // ecall (0x00000073)
const ADDI_A0_0x42 = new Uint8Array([0x13, 0x05, 0x20, 0x04]); // addi a0, x0, 0x42

describe.skipIf(!hasWasm)("M5c.2 — SBI HSM hart_start", () => {
  it("a secondary hart parks (STOPPED), is started by hart 0, then runs at the SBI entry", () => {
    const shared = makeSharedMemory(8);
    const h0 = new WasmRv64(wasm, () => {}, undefined, undefined, 8, shared);
    h0.init(8); // hart 0 → STARTED
    const h1 = new WasmRv64(wasm, () => {}, undefined, undefined, 8, shared);
    h1.initHart(1, 8); // hart 1 → STOPPED (parked)

    expect(h1.hartStatus()).toBe(1); // STOPPED

    // A STOPPED hart does not execute: pc stays put even when run() is pumped.
    h1.setPc(0x80004000n);
    h1.run(100, 4n);
    expect(h1.getPc()).toBe(0x80004000n);

    // hart 0 issues SBI hart_start(hartid=1, start=0x80002000, opaque=0x1234) via an ecall.
    const START = 0x80002000n, OPAQUE = 0x1234n;
    h0.setPriv(1); // S-mode (so ecall is taken by the SBI, not trapped)
    h0.setReg(17, 0x48534dn); // a7 = HSM EID
    h0.setReg(16, 0n); // a6 = hart_start FID
    h0.setReg(10, 1n); // a0 = target hartid
    h0.setReg(11, START); // a1 = start_addr
    h0.setReg(12, OPAQUE); // a2 = opaque
    h0.loadBlob(0x80000000n, ECALL);
    h0.setPc(0x80000000n);
    h0.run(1, 4n); // execute the ecall → handleSbi → hart_start(1)

    expect(h1.hartStatus()).toBe(2); // START_PENDING — hart 0 flipped it

    // The parked worker would now wake from Atomics.wait and call wakeHart():
    h1.wakeHart();
    expect(h1.getPc()).toBe(START); // begins at the SBI entry
    expect(h1.getReg(10)).toBe(1n); // a0 = its hartid
    expect(h1.getReg(11)).toBe(OPAQUE); // a1 = opaque
    expect(h1.hartStatus()).toBe(0); // STARTED

    // And it now actually executes (was STOPPED before).
    h1.loadBlob(START, ADDI_A0_0x42);
    h1.run(1, 4n);
    expect(h1.getReg(10)).toBe(0x42n); // hart 1 ran the instruction at the SBI entry
  });

  it("hart_get_status reports the secondary's state", () => {
    const shared = makeSharedMemory(8);
    const h0 = new WasmRv64(wasm, () => {}, undefined, undefined, 8, shared);
    h0.init(8);
    const h1 = new WasmRv64(wasm, () => {}, undefined, undefined, 8, shared);
    h1.initHart(1, 8);
    // hart 0 calls hart_get_status(1) → a0 result should be 1 (STOPPED)
    h0.setPriv(1);
    h0.setReg(17, 0x48534dn); // HSM
    h0.setReg(16, 2n); // hart_get_status FID
    h0.setReg(10, 1n); // hartid
    h0.loadBlob(0x80000000n, ECALL);
    h0.setPc(0x80000000n);
    h0.run(1, 4n);
    expect(h0.getReg(11)).toBe(1n); // SBI value (a1) = STOPPED
  });
});
