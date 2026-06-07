/**
 * Privilege architecture — trap delegation to S-mode, SRET, the sstatus view.
 */
import { describe, it, expect } from "vitest";
import { makeHart } from "@/testing/rv64-harness";
import { asm, X } from "@/testing/rv64-asm";
import { CSR, DRAM_BASE, PRIV_S, PRIV_U, Cause } from "@/os/machines/rv64/types";

const { zero, t0 } = X;
const SHANDLER = DRAM_BASE + 0x300n;

describe("trap delegation (medeleg → S-mode)", () => {
  it("ecall-from-U is delegated to S: scause/sepc/stvec/priv", () => {
    const h = makeHart();
    h.hart.stvec = SHANDLER;
    h.hart.medeleg = 1n << 8n; // delegate ecall-from-U (cause 8)
    h.hart.mstatus = 0n;
    h.load([asm.ecall()]);
    h.hart.priv = PRIV_U; // run the ecall in U-mode
    h.step(1);
    expect(h.hart.scause).toBe(BigInt(Cause.ECALL_U)); // 8, taken in S (no interrupt bit)
    expect(h.hart.sepc).toBe(DRAM_BASE); // the ecall's PC
    expect(h.hart.pc).toBe(SHANDLER); // jumped to S handler
    expect(h.hart.priv).toBe(PRIV_S); // now in S-mode
  });

  it("a NON-delegated exception still traps to M-mode", () => {
    const h = makeHart();
    h.hart.mtvec = DRAM_BASE + 0x400n;
    h.hart.medeleg = 0n; // nothing delegated
    h.load([asm.ecall()]);
    h.hart.priv = PRIV_U;
    h.step(1);
    expect(h.hart.mcause).toBe(BigInt(Cause.ECALL_U));
    expect(h.hart.pc).toBe(DRAM_BASE + 0x400n);
    expect(h.hart.priv).toBe(3); // M
  });
});

describe("SRET", () => {
  it("returns to sepc and drops to the SPP privilege, restoring SIE from SPIE", () => {
    const h = makeHart();
    h.hart.priv = PRIV_S;
    h.hart.sepc = DRAM_BASE + 0x80n;
    h.hart.mstatus = (1n << 5n) | 0n; // SPIE=1, SPP=0 (→ return to U)
    h.load([0x10200073]); // SRET (raw encoding)
    h.step(1);
    expect(h.hart.pc).toBe(DRAM_BASE + 0x80n);
    expect(h.hart.priv).toBe(PRIV_U); // SPP=0 → U
    expect(h.hart.mstatus & 2n).toBe(2n); // SIE restored from SPIE
  });

  it("SPP=1 returns to S-mode", () => {
    const h = makeHart();
    h.hart.priv = PRIV_S;
    h.hart.sepc = DRAM_BASE + 0x40n;
    h.hart.mstatus = (1n << 8n) | (1n << 5n); // SPP=1, SPIE=1
    h.load([0x10200073]);
    h.step(1);
    expect(h.hart.priv).toBe(PRIV_S);
  });
});

describe("sstatus is a masked view of mstatus", () => {
  it("exposes SIE/SUM but hides MIE", () => {
    const h = makeHart();
    h.hart.mstatus = (1n << 1n) | (1n << 3n) | (1n << 18n); // SIE | MIE | SUM
    h.load([asm.csrrs(t0, CSR.sstatus, zero)]);
    h.step(1);
    expect(h.reg(t0) & 2n).toBe(2n); // SIE visible
    expect(h.reg(t0) & (1n << 18n)).toBe(1n << 18n); // SUM visible
    expect(h.reg(t0) & 8n).toBe(0n); // MIE (bit 3) NOT in the sstatus view
  });
});
