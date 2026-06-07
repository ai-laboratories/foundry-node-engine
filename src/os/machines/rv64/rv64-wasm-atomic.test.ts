/**
 * M5b — RV64A atomics on the WASM core (LR/SC + AMO via WASM `atomic.*`).
 * ======================================================================
 *
 * `rv64-isa.test.ts` proves the atomic *semantics* on the TS reference (`cpu.ts`); this
 * runs the actual instructions on the AssemblyScript→WASM core to verify the M5b rewrite
 * (real `atomic.add/and/or/xor/xchg/cmpxchg` on the SHARED memory) returns the original
 * value and updates memory correctly. Single-hart, so results equal the non-atomic path.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { WasmRv64 } from "@/os/machines/rv64/wasm-cpu";
import { asm, assemble, X } from "@/testing/rv64-asm";

const wasmPath = fileURLToPath(new URL("./rv64-core.wasm", import.meta.url));
const hasWasm = fs.existsSync(wasmPath);
const wasm = hasWasm ? new Uint8Array(fs.readFileSync(wasmPath)) : new Uint8Array();

const PROG = 0x80000000n; // program
const DATA = 0x80004000n; // the atomic word

/** Run a tiny atomic program (rs1=a0=DATA, rs2=t0=operand); return {rd=t1, sc=t2, mem}. */
function run(insns: number[], initMem: bigint, size: number, operand: bigint) {
  const core = new WasmRv64(wasm, () => {}, undefined, undefined, 8);
  core.init(8);
  core.setPriv(3); // M-mode: bare access to DRAM (no translation)
  const m = new Uint8Array(8);
  for (let i = 0; i < 8; i++) m[i] = Number((initMem >> BigInt(8 * i)) & 0xffn);
  core.loadBlob(DATA, m.subarray(0, size));
  core.loadBlob(PROG, assemble(insns));
  core.setReg(X.a0, DATA);
  core.setReg(X.t0, operand);
  core.setPc(PROG);
  core.run(insns.length, 4n);
  const out = core.readBlob(DATA, 8);
  let mem = 0n;
  for (let i = 0; i < size; i++) mem |= BigInt(out[i]) << BigInt(8 * i);
  return { t1: BigInt.asUintN(64, core.getReg(X.t1)), t2: BigInt.asUintN(64, core.getReg(X.t2)), mem };
}
const U32 = (n: bigint) => n & 0xffffffffn;

describe.skipIf(!hasWasm)("M5b — RV64A on the WASM core", () => {
  it("amoadd.w / amoadd.d return the old value and add into memory", () => {
    expect(run([asm.amoadd_w(X.t1, X.a0, X.t0)], 5n, 4, 10n)).toMatchObject({ t1: 5n, mem: 15n });
    expect(run([asm.amoadd_d(X.t1, X.a0, X.t0)], 0x100000000n, 8, 7n)).toMatchObject({ t1: 0x100000000n, mem: 0x100000007n });
  });
  it("amoswap.w/.d (atomic.xchg) returns old, stores the operand", () => {
    expect(run([asm.amoswap_w(X.t1, X.a0, X.t0)], 0x1111n, 4, 0x2222n)).toMatchObject({ t1: 0x1111n, mem: 0x2222n });
    expect(run([asm.amoswap_d(X.t1, X.a0, X.t0)], 0xaaaan, 8, 0xbbbbn)).toMatchObject({ t1: 0xaaaan, mem: 0xbbbbn });
  });
  it("amoand.w / amoor.w / amoxor.w", () => {
    expect(run([asm.amoand_w(X.t1, X.a0, X.t0)], 0xf0n, 4, 0x3cn).mem).toBe(0x30n);
    expect(run([asm.amoor_w(X.t1, X.a0, X.t0)], 0xf0n, 4, 0x0cn).mem).toBe(0xfcn);
    expect(run([asm.amoxor_w(X.t1, X.a0, X.t0)], 0xffn, 4, 0x0fn).mem).toBe(0xf0n);
  });
  it("amomin.w (signed) + amomaxu.w (unsigned) use the cmpxchg loop correctly", () => {
    // signed min(5, -3) = -3
    expect(run([asm.amomin_w(X.t1, X.a0, X.t0)], 5n, 4, U32(-3n)).mem).toBe(U32(-3n));
    // unsigned max(5, 0xfffffff0) = 0xfffffff0
    expect(run([asm.amomaxu_w(X.t1, X.a0, X.t0)], 5n, 4, 0xfffffff0n).mem).toBe(0xfffffff0n);
  });
  it("lr.w + sc.w: SC succeeds (rd=0) on an untouched reservation, storing the value", () => {
    const r = run([asm.lr_w(X.t1, X.a0), asm.sc_w(X.t2, X.a0, X.t0)], 0x42n, 4, 0x99n);
    expect(r.t1).toBe(0x42n); // LR returned the old value
    expect(r.t2).toBe(0n); // SC succeeded
    expect(r.mem).toBe(0x99n); // SC stored the operand
  });
  it("sc.w with no preceding lr fails (rd=1, memory unchanged)", () => {
    const r = run([asm.sc_w(X.t2, X.a0, X.t0)], 0x42n, 4, 0x99n);
    expect(r.t2).toBe(1n); // SC failed (no reservation)
    expect(r.mem).toBe(0x42n); // memory unchanged
  });
});
