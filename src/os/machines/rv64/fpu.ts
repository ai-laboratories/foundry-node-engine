/**
 * fpu — RV64 F + D floating point (clean-room, from the public ISA spec).
 * ======================================================================
 *
 * 32 × 64-bit FP registers (single values NaN-boxed in the high 32 bits) + fcsr.
 * Implements the common F/D instruction set used by riscv64 userland: load/store,
 * add/sub/mul/div/sqrt (.s/.d), sign-injection, min/max, compares, int↔fp
 * conversions, classify, fmv, and the fused multiply-add family. IEEE arithmetic
 * is done through JS `Float32Array`/`Float64Array` (round-to-nearest-even);
 * directed rounding modes and exact sticky-flag semantics are simplified (boot +
 * busybox don't depend on them) — noted in docs/os-engine-M2.md.
 */

import { sext, u32, u64, MASK64, sx64 } from "./types";

const scratch = new DataView(new ArrayBuffer(8));
const f32FromBits = (b: number): number => (scratch.setUint32(0, b >>> 0, true), scratch.getFloat32(0, true));
const bitsFromF32 = (x: number): number => (scratch.setFloat32(0, x, true), scratch.getUint32(0, true) >>> 0);
const f64FromBits = (b: bigint): number => (scratch.setBigUint64(0, b & MASK64, true), scratch.getFloat64(0, true));
const bitsFromF64 = (x: number): bigint => (scratch.setFloat64(0, x, true), scratch.getBigUint64(0, true));

const QNAN32 = 0x7fc00000;
const QNAN64 = 0x7ff8000000000000n;

export class Fpu {
  private f = new Array<bigint>(32).fill(0n);
  fflags = 0n;
  frm = 0n;

  reg(i: number): bigint {
    return this.f[i];
  }
  setReg(i: number, bits: bigint): void {
    this.f[i] = bits & MASK64;
  }

  get fcsr(): bigint {
    return (this.frm << 5n) | (this.fflags & 0x1fn);
  }
  setFcsr(v: bigint): void {
    this.fflags = v & 0x1fn;
    this.frm = (v >> 5n) & 0x7n;
  }

  // --- register access with NaN-boxing -----------------------------------
  private rs(i: number): number {
    const v = this.f[i];
    return (v >> 32n) === 0xffffffffn ? f32FromBits(Number(v & 0xffffffffn)) : NaN;
  }
  private ws(i: number, x: number): void {
    this.f[i] = 0xffffffff00000000n | BigInt(bitsFromF32(x));
  }
  private rd(i: number): number {
    return f64FromBits(this.f[i]);
  }
  private wd(i: number, x: number): void {
    this.f[i] = bitsFromF64(x);
  }

  // --- loads/stores (the CPU supplies/receives the raw bits) -------------
  loadF(rd: number, bits: bigint, isDouble: boolean): void {
    if (isDouble) this.f[rd] = bits & MASK64;
    else this.f[rd] = 0xffffffff00000000n | (bits & 0xffffffffn); // NaN-box single
  }
  storeF(rs: number, isDouble: boolean): bigint {
    return isDouble ? this.f[rs] : this.f[rs] & 0xffffffffn;
  }

  // --- the FP-OP opcode (0x53) -------------------------------------------
  // `readX`/`writeX` access the integer registers (for fmv/fcvt/fcmp/fclass).
  op(insn: number, readX: (i: number) => bigint, writeX: (i: number, v: bigint) => void): boolean {
    const rd = (insn >>> 7) & 0x1f;
    const f3 = (insn >>> 12) & 7;
    const rs1 = (insn >>> 15) & 0x1f;
    const rs2 = (insn >>> 20) & 0x1f;
    const f7 = (insn >>> 25) & 0x7f;
    const D = (f7 & 1) === 1; // bit 0 of funct7: 0 = single, 1 = double

    switch (f7) {
      case 0x00:
      case 0x01:
        D ? this.wd(rd, this.rd(rs1) + this.rd(rs2)) : this.ws(rd, Math.fround(this.rs(rs1) + this.rs(rs2)));
        return true;
      case 0x04:
      case 0x05:
        D ? this.wd(rd, this.rd(rs1) - this.rd(rs2)) : this.ws(rd, Math.fround(this.rs(rs1) - this.rs(rs2)));
        return true;
      case 0x08:
      case 0x09:
        D ? this.wd(rd, this.rd(rs1) * this.rd(rs2)) : this.ws(rd, Math.fround(this.rs(rs1) * this.rs(rs2)));
        return true;
      case 0x0c:
      case 0x0d:
        D ? this.wd(rd, this.rd(rs1) / this.rd(rs2)) : this.ws(rd, Math.fround(this.rs(rs1) / this.rs(rs2)));
        return true;
      case 0x2c:
      case 0x2d:
        D ? this.wd(rd, Math.sqrt(this.rd(rs1))) : this.ws(rd, Math.fround(Math.sqrt(this.rs(rs1))));
        return true;
      case 0x10:
      case 0x11:
        this.sgnj(rd, rs1, rs2, f3, D);
        return true;
      case 0x14:
      case 0x15:
        this.minmax(rd, rs1, rs2, f3, D);
        return true;
      case 0x20: // fcvt.s.d
        this.ws(rd, Math.fround(this.rd(rs1)));
        return true;
      case 0x21: // fcvt.d.s
        this.wd(rd, this.rs(rs1));
        return true;
      case 0x50:
      case 0x51:
        this.cmp(rd, rs1, rs2, f3, D, writeX);
        return true;
      case 0x60:
      case 0x61:
        this.cvtToInt(rd, rs1, rs2, D, writeX);
        return true;
      case 0x68:
      case 0x69:
        this.cvtFromInt(rd, rs1, rs2, D, readX);
        return true;
      case 0x70: // fmv.x.w / fclass.s
      case 0x71: // fmv.x.d / fclass.d
        if (f3 === 0) writeX(rd, D ? this.f[rs1] : sext(this.f[rs1] & 0xffffffffn, 32n));
        else writeX(rd, this.fclass(rs1, D));
        return true;
      case 0x78: // fmv.w.x
        this.f[rd] = 0xffffffff00000000n | (readX(rs1) & 0xffffffffn);
        return true;
      case 0x79: // fmv.d.x
        this.f[rd] = readX(rs1) & MASK64;
        return true;
      default:
        return false; // not an FP-OP we implement → illegal
    }
  }

  // --- fused multiply-add (opcodes 0x43/0x47/0x4b/0x4f) ------------------
  fma(insn: number, kind: number): void {
    const rd = (insn >>> 7) & 0x1f;
    const rs1 = (insn >>> 15) & 0x1f;
    const rs2 = (insn >>> 20) & 0x1f;
    const rs3 = (insn >>> 27) & 0x1f;
    const D = ((insn >>> 25) & 1) === 1;
    const a = D ? this.rd(rs1) : this.rs(rs1);
    const b = D ? this.rd(rs2) : this.rs(rs2);
    const c = D ? this.rd(rs3) : this.rs(rs3);
    // kind: 0 fmadd (a*b+c), 1 fmsub (a*b-c), 2 fnmsub (-(a*b)+c), 3 fnmadd (-(a*b)-c)
    let r: number;
    if (kind === 0) r = a * b + c;
    else if (kind === 1) r = a * b - c;
    else if (kind === 2) r = -(a * b) + c;
    else r = -(a * b) - c;
    if (D) this.wd(rd, r);
    else this.ws(rd, Math.fround(r));
  }

  // --- helpers -----------------------------------------------------------
  private sgnj(rd: number, rs1: number, rs2: number, f3: number, D: boolean): void {
    if (D) {
      const a = this.f[rs1];
      const sign = this.f[rs2] & (1n << 63n);
      const s = f3 === 0 ? sign : f3 === 1 ? sign ^ (1n << 63n) : (a ^ this.f[rs2]) & (1n << 63n);
      this.f[rd] = (a & ~(1n << 63n) & MASK64) | s;
    } else {
      const a = this.f[rs1] & 0xffffffffn;
      const b = this.f[rs2] & 0xffffffffn;
      const sign = b & 0x80000000n;
      const s = f3 === 0 ? sign : f3 === 1 ? sign ^ 0x80000000n : (a ^ b) & 0x80000000n;
      this.f[rd] = 0xffffffff00000000n | ((a & 0x7fffffffn) | s);
    }
  }

  private minmax(rd: number, rs1: number, rs2: number, f3: number, D: boolean): void {
    const a = D ? this.rd(rs1) : this.rs(rs1);
    const b = D ? this.rd(rs2) : this.rs(rs2);
    // f3 0 = min, 1 = max. NaN handling: if one is NaN, return the other.
    let r: number;
    if (Number.isNaN(a) && Number.isNaN(b)) r = D ? f64FromBits(QNAN64) : f32FromBits(QNAN32);
    else if (Number.isNaN(a)) r = b;
    else if (Number.isNaN(b)) r = a;
    else r = f3 === 0 ? Math.min(a, b) : Math.max(a, b);
    D ? this.wd(rd, r) : this.ws(rd, r);
  }

  private cmp(rd: number, rs1: number, rs2: number, f3: number, D: boolean, writeX: (i: number, v: bigint) => void): void {
    const a = D ? this.rd(rs1) : this.rs(rs1);
    const b = D ? this.rd(rs2) : this.rs(rs2);
    // f3: 0 = fle, 1 = flt, 2 = feq
    const res = f3 === 0 ? a <= b : f3 === 1 ? a < b : a === b;
    writeX(rd, res ? 1n : 0n);
  }

  private cvtToInt(rd: number, rs1: number, rs2: number, D: boolean, writeX: (i: number, v: bigint) => void): void {
    const x = D ? this.rd(rs1) : this.rs(rs1);
    // rs2: 0 = w (i32), 1 = wu (u32), 2 = l (i64), 3 = lu (u64). Truncate toward zero.
    const t = Math.trunc(x);
    let v: bigint;
    if (rs2 === 0) v = sext(u32(BigInt(clampI32(t))), 32n);
    else if (rs2 === 1) v = sext(u32(BigInt(clampU32(t))), 32n);
    else if (rs2 === 2) v = u64(BigInt(clampI64(t)));
    else v = u64(BigInt(clampU64(t)));
    writeX(rd, v);
  }

  private cvtFromInt(rd: number, rs1: number, rs2: number, D: boolean, readX: (i: number) => bigint): void {
    const xv = readX(rs1);
    // rs2: 0 = w, 1 = wu, 2 = l, 3 = lu
    let num: number;
    if (rs2 === 0) num = Number(sx64(sext(xv & 0xffffffffn, 32n)));
    else if (rs2 === 1) num = Number(xv & 0xffffffffn);
    else if (rs2 === 2) num = Number(sx64(xv));
    else num = Number(xv);
    if (D) this.wd(rd, num);
    else this.ws(rd, Math.fround(num));
  }

  private fclass(rs1: number, D: boolean): bigint {
    const x = D ? this.rd(rs1) : this.rs(rs1);
    const bits = D ? this.f[rs1] : this.f[rs1] & 0xffffffffn;
    const signBit = D ? (bits >> 63n) & 1n : (bits >> 31n) & 1n;
    const neg = signBit === 1n;
    if (Number.isNaN(x)) {
      // bit 8 = signaling NaN, bit 9 = quiet NaN. We treat all as quiet.
      return 1n << 9n;
    }
    if (x === 0) return neg ? 1n << 3n : 1n << 4n; // ±0
    if (!Number.isFinite(x)) return neg ? 1n << 0n : 1n << 7n; // ±inf
    // normal (we don't distinguish subnormal precisely)
    return neg ? 1n << 1n : 1n << 6n;
  }
}

const clampI32 = (t: number): number => (Number.isNaN(t) ? 0x7fffffff : Math.max(-2147483648, Math.min(2147483647, t)));
const clampU32 = (t: number): number => (Number.isNaN(t) || t < 0 ? (Number.isNaN(t) ? 0xffffffff : 0) : Math.min(4294967295, t));
const clampI64 = (t: number): bigint => {
  if (Number.isNaN(t)) return (1n << 63n) - 1n;
  if (t >= 9223372036854775807) return (1n << 63n) - 1n;
  if (t <= -9223372036854775808) return -(1n << 63n);
  return BigInt(Math.trunc(t));
};
const clampU64 = (t: number): bigint => {
  if (Number.isNaN(t) || t < 0) return Number.isNaN(t) ? (1n << 64n) - 1n : 0n;
  if (t >= 18446744073709551615) return (1n << 64n) - 1n;
  return BigInt(Math.trunc(t));
};
