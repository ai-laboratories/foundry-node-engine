/**
 * RV64C — compressed instructions. Two independent checks:
 *  (1) cross-check: `expandCompressed(C.x(...))` equals the 32-bit equivalent from
 *      the (separately execution-tested) assembler — encoder vs decoder agree;
 *  (2) execution: run compressed programs through the hart and assert effects.
 */
import { describe, it, expect } from "vitest";
import { expandCompressed } from "@/os/machines/rv64/decode-c";
import { asm, C, X } from "@/testing/rv64-asm";
import { makeHart } from "@/testing/rv64-harness";

const { zero, sp, a0, a1, s0 } = X;

function pack16(insns: number[]): Uint8Array {
  const b = new Uint8Array(insns.length * 2);
  const dv = new DataView(b.buffer);
  insns.forEach((x, i) => dv.setUint16(i * 2, x & 0xffff, true));
  return b;
}

describe("RV64C — decode cross-check vs the 32-bit equivalent", () => {
  it("fixed encodings", () => {
    expect(expandCompressed(0x0001)).toBe(asm.nop() >>> 0); // C.NOP
    expect(expandCompressed(0x9002)).toBe(asm.ebreak() >>> 0); // C.EBREAK
  });

  it("arithmetic / move / shift", () => {
    expect(expandCompressed(C.li(a0, 5))).toBe(asm.addi(a0, zero, 5) >>> 0);
    expect(expandCompressed(C.li(a0, -3))).toBe(asm.addi(a0, zero, -3) >>> 0);
    expect(expandCompressed(C.addi(a0, 1))).toBe(asm.addi(a0, a0, 1) >>> 0);
    expect(expandCompressed(C.slli(a0, 3))).toBe(asm.slli(a0, a0, 3) >>> 0);
    expect(expandCompressed(C.mv(a0, a1))).toBe(asm.add(a0, zero, a1) >>> 0);
    expect(expandCompressed(C.add(a0, a1))).toBe(asm.add(a0, a0, a1) >>> 0);
    expect(expandCompressed(C.jr(a1))).toBe(asm.jalr(zero, a1, 0) >>> 0);
  });

  it("sp-relative loads/stores", () => {
    expect(expandCompressed(C.lwsp(a0, 8))).toBe(asm.lw(a0, sp, 8) >>> 0);
    expect(expandCompressed(C.swsp(a0, 12))).toBe(asm.sw(a0, sp, 12) >>> 0);
    expect(expandCompressed(C.ldsp(a0, 16))).toBe(asm.ld(a0, sp, 16) >>> 0);
    expect(expandCompressed(C.sdsp(a0, 24))).toBe(asm.sd(a0, sp, 24) >>> 0);
  });

  it("control flow (C.J / C.BEQZ / C.BNEZ)", () => {
    for (const off of [4, 8, -4, 16, -16]) expect(expandCompressed(C.j(off))).toBe(asm.jal(zero, off) >>> 0);
    expect(expandCompressed(C.beqz(s0, 8))).toBe(asm.beq(s0, zero, 8) >>> 0);
    expect(expandCompressed(C.bnez(s0, -8))).toBe(asm.bne(s0, zero, -8) >>> 0);
  });
});

describe("RV64C — execution through the hart", () => {
  it("computes ((7+3)<<1) using c.li/c.addi/c.slli", () => {
    const h = makeHart();
    h.loadBytes(pack16([C.li(a0, 7), C.addi(a0, 3), C.slli(a0, 1), C.nop()]));
    h.step(3);
    expect(h.reg(a0)).toBe(20n);
  });

  it("c.mv / c.add", () => {
    const h = makeHart();
    h.loadBytes(pack16([C.li(a0, 5), C.li(a1, 6), C.add(a0, a1), C.nop()]));
    h.step(3);
    expect(h.reg(a0)).toBe(11n);
  });

  it("c.j skips an instruction (control flow)", () => {
    const h = makeHart();
    // @0 c.li a0,1 ; @2 c.j(+4 → @6) ; @4 c.li a0,2 (skipped) ; @6 c.li a0,3
    h.loadBytes(pack16([C.li(a0, 1), C.j(4), C.li(a0, 2), C.li(a0, 3)]));
    h.step(3);
    expect(h.reg(a0)).toBe(3n);
  });
});
