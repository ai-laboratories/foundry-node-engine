/**
 * F/D FPU — arithmetic, conversions, compares, sign-inject, fmv, NaN-boxing.
 * Exercises the `Fpu` class directly with hand-built FP-OP instruction words.
 */
import { describe, it, expect } from "vitest";
import { Fpu } from "@/os/machines/rv64/fpu";

const dv = new DataView(new ArrayBuffer(8));
const f64bits = (x: number): bigint => (dv.setFloat64(0, x, true), dv.getBigUint64(0, true));
const toF64 = (b: bigint): number => (dv.setBigUint64(0, b, true), dv.getFloat64(0, true));
// FP-OP (opcode 0x53) word.
const fp = (f7: number, rd: number, f3: number, rs1: number, rs2: number): number =>
  (0x53 | (rd << 7) | (f3 << 12) | (rs1 << 15) | (rs2 << 20) | (f7 << 25)) >>> 0;

function harness() {
  const xout = new Map<number, bigint>();
  const fpu = new Fpu();
  return { fpu, xout, readX: (_i: number): bigint => 0n, writeX: (i: number, v: bigint): void => void xout.set(i, v) };
}

describe("RV64D arithmetic", () => {
  it("fadd.d / fsub.d / fmul.d / fdiv.d / fsqrt.d", () => {
    const { fpu, readX, writeX } = harness();
    fpu.setReg(1, f64bits(2.5));
    fpu.setReg(2, f64bits(4.0));
    fpu.op(fp(0x01, 3, 0, 1, 2), readX, writeX); // fadd.d
    expect(toF64(fpu.reg(3))).toBe(6.5);
    fpu.op(fp(0x05, 3, 0, 2, 1), readX, writeX); // fsub.d 4-2.5
    expect(toF64(fpu.reg(3))).toBe(1.5);
    fpu.op(fp(0x09, 3, 0, 1, 2), readX, writeX); // fmul.d
    expect(toF64(fpu.reg(3))).toBe(10.0);
    fpu.op(fp(0x0d, 3, 0, 2, 1), readX, writeX); // fdiv.d 4/2.5
    expect(toF64(fpu.reg(3))).toBe(1.6);
    fpu.setReg(4, f64bits(9.0));
    fpu.op(fp(0x2d, 5, 0, 4, 0), readX, writeX); // fsqrt.d
    expect(toF64(fpu.reg(5))).toBe(3.0);
  });
});

describe("RV64D compares + conversions", () => {
  it("feq/flt/fle write the integer result", () => {
    const { fpu, xout, readX, writeX } = harness();
    fpu.setReg(1, f64bits(2.5));
    fpu.setReg(2, f64bits(2.5));
    fpu.setReg(3, f64bits(9.0));
    fpu.op(fp(0x51, 10, 2, 1, 2), readX, writeX); // feq.d 2.5==2.5 → 1
    expect(xout.get(10)).toBe(1n);
    fpu.op(fp(0x51, 11, 1, 1, 3), readX, writeX); // flt.d 2.5<9 → 1
    expect(xout.get(11)).toBe(1n);
    fpu.op(fp(0x51, 12, 0, 3, 1), readX, writeX); // fle.d 9<=2.5 → 0
    expect(xout.get(12)).toBe(0n);
  });

  it("fcvt.w.d truncates toward zero and sign-extends", () => {
    const { fpu, xout, readX, writeX } = harness();
    fpu.setReg(1, f64bits(3.7));
    fpu.op(fp(0x61, 10, 0, 1, 0), readX, writeX); // fcvt.w.d (rs2=0 → w)
    expect(xout.get(10)).toBe(3n);
    fpu.setReg(2, f64bits(-3.7));
    fpu.op(fp(0x61, 11, 0, 2, 0), readX, writeX);
    expect(xout.get(11)).toBe(0xfffffffffffffffdn); // -3, sign-extended
  });

  it("fcvt.d.w converts a signed int to double", () => {
    const xout = new Map<number, bigint>();
    const fpu = new Fpu();
    fpu.op(fp(0x69, 1, 0, 5, 0), (i) => (i === 5 ? 0xfffffffffffffffan : 0n), (i, v) => void xout.set(i, v)); // fcvt.d.w of -6
    expect(toF64(fpu.reg(1))).toBe(-6.0);
  });
});

describe("sign-inject / fmv / NaN-boxing", () => {
  it("fsgnjn.d flips the sign", () => {
    const { fpu, readX, writeX } = harness();
    fpu.setReg(1, f64bits(3.0));
    fpu.setReg(2, f64bits(1.0)); // positive → fsgnjn negates → -3
    fpu.op(fp(0x11, 3, 1, 1, 2), readX, writeX); // fsgnjn.d
    expect(toF64(fpu.reg(3))).toBe(-3.0);
  });

  it("fmv.x.d returns the raw bit pattern", () => {
    const { fpu, xout, readX, writeX } = harness();
    fpu.setReg(1, f64bits(2.5));
    fpu.op(fp(0x71, 9, 0, 1, 0), readX, writeX); // fmv.x.d (f3=0)
    expect(xout.get(9)).toBe(f64bits(2.5));
  });

  it("single-precision loads are NaN-boxed in the high 32 bits", () => {
    const fpu = new Fpu();
    fpu.loadF(10, 0x40490fdbn, false); // ~3.14159 f32 bits, single
    expect(fpu.reg(10) >> 32n).toBe(0xffffffffn);
    expect(fpu.storeF(10, false)).toBe(0x40490fdbn); // store back the single bits
  });
});
