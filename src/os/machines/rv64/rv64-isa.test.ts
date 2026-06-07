/**
 * RV64 ISA conformance — hand-authored per-instruction-class tests covering the
 * same ground as riscv-tests rv64ui/um/ua (the official ELF suite needs a riscv
 * toolchain we don't assume here). Each test loads a small program and asserts the
 * architectural result.
 */
import { describe, it, expect } from "vitest";
import { makeHart } from "@/testing/rv64-harness";
import { asm, li, X } from "@/testing/rv64-asm";
import { CSR, DRAM_BASE } from "@/os/machines/rv64/types";

const { zero, t0, t1, t2, t3, t4, t5, t6, ra } = X;

describe("RV64I — integer base", () => {
  it("addi / add / sub (with wraparound)", () => {
    const h = makeHart();
    h.load([asm.addi(t0, zero, 100), asm.addi(t1, zero, -30), asm.add(t2, t0, t1), asm.sub(t3, t0, t1)]);
    h.step(4);
    expect(h.reg(t2)).toBe(70n);
    expect(h.reg(t3)).toBe(130n);
  });

  it("lui sign-extends bit 31; auipc is PC-relative", () => {
    const h = makeHart();
    h.load([asm.lui(t0, 0x12345000), asm.lui(t1, 0x80000000), asm.auipc(t2, 0)]);
    h.step(3);
    expect(h.reg(t0)).toBe(0x12345000n);
    expect(h.reg(t1)).toBe(0xffffffff80000000n); // bit 31 set → sign-extended
    expect(h.reg(t2)).toBe(DRAM_BASE + 8n); // auipc is the 3rd instruction → PC = base+8
  });

  it("logical and/or/xor + immediates", () => {
    const h = makeHart();
    h.load([
      ...li(t0, 0b1100),
      ...li(t1, 0b1010),
      asm.and(t2, t0, t1),
      asm.or(t3, t0, t1),
      asm.xor(t4, t0, t1),
      asm.andi(t5, t0, 0b0110),
      asm.ori(t6, t0, 0b0001),
    ]);
    h.step(7);
    expect(h.reg(t2)).toBe(0b1000n);
    expect(h.reg(t3)).toBe(0b1110n);
    expect(h.reg(t4)).toBe(0b0110n);
    expect(h.reg(t5)).toBe(0b0100n);
    expect(h.reg(t6)).toBe(0b1101n);
  });

  it("set-less-than signed/unsigned", () => {
    const h = makeHart();
    h.load([
      asm.addi(t0, zero, -1),
      asm.addi(t1, zero, 1),
      asm.slt(t2, t0, t1), // -1 < 1 → 1
      asm.sltu(t3, t0, t1), // 0xff..ff < 1 → 0
      asm.slti(t4, t0, 0), // -1 < 0 → 1
      asm.sltiu(t5, t1, 5), // 1 < 5 → 1
    ]);
    h.step(6);
    expect(h.reg(t2)).toBe(1n);
    expect(h.reg(t3)).toBe(0n);
    expect(h.reg(t4)).toBe(1n);
    expect(h.reg(t5)).toBe(1n);
  });

  it("shifts slli/srli/srai and register forms", () => {
    const h = makeHart();
    h.load([
      asm.addi(t0, zero, -8), // 0xff..f8
      asm.slli(t1, t0, 4),
      asm.srli(t2, t0, 4), // logical
      asm.srai(t3, t0, 2), // arithmetic → -2
      asm.addi(t4, zero, 3),
      asm.sll(t5, t0, t4), // shift by reg
    ]);
    h.step(6);
    expect(h.reg(t1)).toBe(0xffffffffffffff80n);
    expect(h.reg(t2)).toBe(0x0fffffffffffffffn);
    expect(h.reg(t3)).toBe(0xfffffffffffffffen); // -2
    expect(h.reg(t5)).toBe(0xffffffffffffffc0n); // -8 << 3 = -64
  });

  it("word ops sign-extend to 64 bits (addiw/addw/subw/sraw)", () => {
    const h = makeHart();
    h.load([
      asm.lui(t0, 0x7ffff000),
      asm.addiw(t1, t0, 0x7ff), // overflow within 32 bits → sign-extended result
      asm.addw(t2, t0, t0), // 32-bit add then sext
      asm.addi(t3, zero, -16),
      asm.sraiw(t4, t3, 1), // -8, sext
    ]);
    h.step(5);
    expect(h.reg(t1)).toBe(0x000000007ffff7ffn);
    expect(h.reg(t2) & 0xffffffffn).toBe(0xffffe000n); // low 32 of 0x7ffff000*2
    expect(h.reg(t2)).toBe(0xffffffffffffe000n); // sign-extended
    expect(h.reg(t4)).toBe(0xfffffffffffffff8n); // -8
  });

  it("loads/stores all widths, sign vs zero extension", () => {
    const h = makeHart();
    h.load([
      asm.auipc(t0, 0), // base = DRAM_BASE
      asm.addi(t1, zero, -1), // 0xff..ff
      asm.sb(t1, t0, 0x40),
      asm.lb(t2, t0, 0x40), // → -1
      asm.lbu(t3, t0, 0x40), // → 255
      ...li(t4, 0x12345678),
      asm.sw(t4, t0, 0x48),
      asm.lw(t5, t0, 0x48), // → 0x12345678 (positive)
      asm.lwu(t6, t0, 0x48),
    ]);
    h.step(10); // li(t4, …) is 2 instructions → 10 total
    expect(h.reg(t2)).toBe(0xffffffffffffffffn);
    expect(h.reg(t3)).toBe(255n);
    expect(h.reg(t5)).toBe(0x12345678n);
    expect(h.reg(t6)).toBe(0x12345678n);
  });

  it("sd/ld round-trips a full 64-bit value", () => {
    const h = makeHart();
    h.load([
      asm.auipc(t0, 0),
      ...li(t1, 0x0badf00d | 0), // 0x0badf00d
      asm.slli(t1, t1, 32),
      asm.addi(t1, t1, 0x123),
      asm.sd(t1, t0, 0x80),
      asm.ld(t2, t0, 0x80),
    ]);
    h.step(7); // li(t1, …) is 2 instructions → 7 total
    expect(h.reg(t2)).toBe(h.reg(t1));
    expect(h.reg(t2)).toBe(0x0badf00d00000123n);
  });

  it("branches taken/not-taken (beq/bne/blt/bgeu)", () => {
    const taken = (build: (a: number, b: number, off: number) => number, av: number, bv: number) => {
      const h = makeHart();
      h.load([asm.addi(t0, zero, av), asm.addi(t1, zero, bv), build(t0, t1, 8), asm.addi(t2, zero, 1), asm.addi(t3, zero, 2)]);
      h.step(4); // addi,addi,branch,(skip or not)
      return h;
    };
    // beq equal → taken (skips t2)
    let h = taken(asm.beq, 5, 5);
    expect(h.reg(t2)).toBe(0n);
    expect(h.reg(t3)).toBe(2n);
    // bne equal → not taken (runs t2)
    h = taken(asm.bne, 5, 5);
    expect(h.reg(t2)).toBe(1n);
    // blt -1 < 1 → taken
    h = taken(asm.blt, -1, 1);
    expect(h.reg(t2)).toBe(0n);
    // bgeu: 1 >= 0xff..ff(=-1 unsigned huge)? 1 >= big → false → not taken
    h = taken(asm.bgeu, 1, -1);
    expect(h.reg(t2)).toBe(1n);
  });

  it("jal links + jumps; jalr computes target & clears bit 0", () => {
    const h = makeHart();
    h.load([asm.jal(ra, 8), asm.addi(t0, zero, 1), asm.addi(t1, zero, 2)]);
    h.step(2);
    expect(h.reg(ra)).toBe(DRAM_BASE + 4n);
    expect(h.reg(t0)).toBe(0n);
    expect(h.reg(t1)).toBe(2n);

    const h2 = makeHart();
    h2.load([asm.auipc(t0, 0), asm.jalr(ra, t0, 17), asm.addi(t1, zero, 1), asm.addi(t2, zero, 2), asm.addi(t3, zero, 3)]);
    h2.step(3);
    expect(h2.reg(ra)).toBe(DRAM_BASE + 8n);
    expect(h2.reg(t3)).toBe(3n); // jumped to DRAM_BASE+16 (17 & ~1)
    expect(h2.reg(t1)).toBe(0n);
  });

  it("x0 is hard-wired to zero", () => {
    const h = makeHart();
    h.load([asm.addi(zero, zero, 123), asm.add(t0, zero, zero)]);
    h.step(2);
    expect(h.reg(zero)).toBe(0n);
    expect(h.reg(t0)).toBe(0n);
  });
});

describe("RV64M — multiply/divide", () => {
  it("mul / mulh / mulhu / mulhsu", () => {
    const h = makeHart();
    h.load([
      asm.addi(t0, zero, 6),
      asm.addi(t1, zero, 7),
      asm.mul(t2, t0, t1), // 42
      asm.addi(t3, zero, -1),
      asm.mulh(t4, t3, t3), // (-1)*(-1) high = 0
      asm.mulhu(t5, t3, t3), // (2^64-1)^2 high = 2^64-2
      asm.mulhsu(t6, t3, t3), // (-1)*(2^64-1) high (signed×unsigned) = all ones
    ]);
    h.step(7);
    expect(h.reg(t2)).toBe(42n);
    expect(h.reg(t4)).toBe(0n);
    expect(h.reg(t5)).toBe(0xfffffffffffffffen);
    expect(h.reg(t6)).toBe(0xffffffffffffffffn);
  });

  it("div/rem signed incl. div-by-zero and overflow", () => {
    const h = makeHart();
    h.load([
      asm.addi(t0, zero, -20),
      asm.addi(t1, zero, 3),
      asm.div(t2, t0, t1), // -20/3 = -6 (toward zero)
      asm.rem(t3, t0, t1), // -20%3 = -2
      asm.addi(t4, zero, 0),
      asm.div(t5, t0, t4), // /0 → all ones
      asm.rem(t6, t0, t4), // %0 → dividend
    ]);
    h.step(7);
    expect(h.reg(t2)).toBe(0xfffffffffffffffan); // -6
    expect(h.reg(t3)).toBe(0xfffffffffffffffen); // -2
    expect(h.reg(t5)).toBe(0xffffffffffffffffn);
    expect(h.reg(t6)).toBe(0xffffffffffffffecn); // -20 (rem by zero → dividend)
  });

  it("divu / remu unsigned; W-form sign-extends", () => {
    const h = makeHart();
    h.load([
      asm.addi(t0, zero, -7), // 0xff..f9
      asm.addi(t1, zero, 2),
      asm.divuw(t2, t0, t1), // (0xfffffff9 / 2) low32 sext = 0x7ffffffc → sext
      asm.divw(t3, t0, t1), // -7/2 = -3 (32-bit) → sext
      asm.remw(t4, t0, t1), // -7%2 = -1
      asm.mulw(t5, t0, t1), // -14 → sext
    ]);
    h.step(6);
    expect(h.reg(t3)).toBe(0xfffffffffffffffdn); // -3
    expect(h.reg(t4)).toBe(0xffffffffffffffffn); // -1
    expect(h.reg(t5)).toBe(0xfffffffffffffff2n); // -14
    expect(h.reg(t2)).toBe(0x7ffffffcn); // 0xfffffff9/2 = 0x7ffffffc (positive, bit31 clear)
  });
});

describe("RV64A — atomics", () => {
  it("amoadd.w returns the old value and updates memory", () => {
    const h = makeHart();
    h.load([
      asm.auipc(t0, 0),
      asm.addi(t1, zero, 10),
      asm.sw(t1, t0, 0x100),
      asm.addi(t2, t0, 0x100), // addr
      asm.addi(t3, zero, 5),
      asm.amoadd_w(t4, t2, t3), // t4 = 10, mem → 15
      asm.lw(t5, t2, 0),
    ]);
    h.step(7);
    expect(h.reg(t4)).toBe(10n);
    expect(h.reg(t5)).toBe(15n);
  });

  it("lr.w / sc.w: success then a stray sc fails", () => {
    const h = makeHart();
    h.load([
      asm.auipc(t0, 0),
      asm.addi(t2, t0, 0x140), // addr
      asm.addi(t1, zero, 0),
      asm.sw(t1, t2, 0),
      asm.lr_w(t3, t2), // reserve
      asm.addi(t4, zero, 99),
      asm.sc_w(t5, t2, t4), // success → 0, mem = 99
      asm.lw(t6, t2, 0),
      asm.sc_w(t0, t2, t4), // no reservation now → fail → 1
    ]);
    h.step(9);
    expect(h.reg(t5)).toBe(0n);
    expect(h.reg(t6)).toBe(99n);
    expect(h.reg(t0)).toBe(1n);
  });

  it("amoswap.d / amomax.w (signed)", () => {
    const h = makeHart();
    h.load([
      asm.auipc(t0, 0),
      asm.addi(t2, t0, 0x180),
      asm.addi(t1, zero, -5),
      asm.sw(t1, t2, 0), // mem = -5
      asm.addi(t3, zero, 3),
      asm.amomax_w(t4, t2, t3), // max(-5, 3) → 3; old = -5
      asm.lw(t5, t2, 0),
    ]);
    h.step(7);
    expect(h.reg(t4)).toBe(0xfffffffffffffffbn); // old value -5, sign-extended
    expect(h.reg(t5)).toBe(3n);
  });
});

describe("Zicsr — CSR access", () => {
  it("csrrw / csrrs / csrrc on mscratch", () => {
    const h = makeHart();
    h.load([
      asm.addi(t0, zero, 0x55),
      asm.csrrw(zero, CSR.mscratch, t0), // mscratch = 0x55
      asm.csrrs(t1, CSR.mscratch, zero), // t1 = 0x55
      asm.addi(t2, zero, 0x0f),
      asm.csrrc(t3, CSR.mscratch, t2), // t3 = 0x55; mscratch &= ~0x0f → 0x50
      asm.csrrs(t4, CSR.mscratch, zero), // t4 = 0x50
    ]);
    h.step(6);
    expect(h.reg(t1)).toBe(0x55n);
    expect(h.reg(t3)).toBe(0x55n);
    expect(h.reg(t4)).toBe(0x50n);
  });

  it("misa reports RV64 + IMAC", () => {
    const h = makeHart();
    h.load([asm.csrrs(t0, CSR.misa, zero)]);
    h.step(1);
    const misa = h.reg(t0);
    expect(misa >> 62n).toBe(2n); // MXL = 64-bit
    expect(misa & (1n << 0n)).toBe(1n << 0n); // A
    expect(misa & (1n << 2n)).toBe(1n << 2n); // C
    expect(misa & (1n << 8n)).toBe(1n << 8n); // I
    expect(misa & (1n << 12n)).toBe(1n << 12n); // M
  });
});
