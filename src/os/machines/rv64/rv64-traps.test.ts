/**
 * RV64 traps + M-mode interrupts — synchronous exceptions (ecall/ebreak/illegal/
 * access-fault), mret, and CLINT timer / PLIC external interrupt delivery.
 */
import { describe, it, expect } from "vitest";
import { makeHart } from "@/testing/rv64-harness";
import { asm, li, X } from "@/testing/rv64-asm";
import { CSR, DRAM_BASE, Cause, Interrupt, CAUSE_INTERRUPT_BIT } from "@/os/machines/rv64/types";

const { zero, t0, t1 } = X;
const HANDLER = DRAM_BASE + 0x200n;

// Set mtvec = HANDLER, then run `body`, returning the hart for inspection. The
// handler address is built PC-relative (auipc) — `lui` would sign-extend bit 31 of
// a 0x8000_0000-based address (correct RV64 behaviour, wrong for this setup).
function withHandler(body: Array<number | number[]>) {
  const h = makeHart();
  h.load([asm.auipc(t0, 0), asm.addi(t0, t0, Number(HANDLER - DRAM_BASE)), asm.csrrw(zero, CSR.mtvec, t0), ...body]);
  return h;
}
const SETUP = 3; // instructions before `body`

describe("RV64 synchronous traps", () => {
  it("ecall from M traps with cause 11, saves mepc, jumps to mtvec", () => {
    const h = withHandler([asm.ecall()]);
    h.step(SETUP + 1);
    expect(h.hart.mcause).toBe(BigInt(Cause.ECALL_M));
    expect(h.hart.mepc).toBe(DRAM_BASE + BigInt(SETUP * 4)); // the ecall's PC
    expect(h.hart.pc).toBe(HANDLER);
  });

  it("ebreak traps with cause 3", () => {
    const h = withHandler([asm.ebreak()]);
    h.step(SETUP + 1);
    expect(h.hart.mcause).toBe(BigInt(Cause.BREAKPOINT));
    expect(h.hart.pc).toBe(HANDLER);
  });

  it("illegal instruction traps with cause 2 and mtval = the instruction", () => {
    const h = withHandler([0x0000007f]); // opcode 0x7f — undefined
    h.step(SETUP + 1);
    expect(h.hart.mcause).toBe(BigInt(Cause.ILLEGAL_INSN));
    expect(h.hart.mtval).toBe(0x7fn);
  });

  it("load access fault: unmapped address → cause 5, mtval = address", () => {
    const h = withHandler([...li(t1, 0x40000000), asm.lw(t0, t1, 0)]);
    h.step(SETUP + 2 + 1); // li (could be 1-2 insns) + lw — step generously
    expect(h.hart.mcause).toBe(BigInt(Cause.LOAD_ACCESS_FAULT));
    expect(h.hart.mtval).toBe(0x40000000n);
  });

  it("mret restores PC from mepc and MIE from MPIE", () => {
    const h = makeHart();
    h.load([
      asm.auipc(t0, 0), // t0 = DRAM_BASE
      asm.addi(t0, t0, 0x80), // t0 = DRAM_BASE+0x80
      asm.csrrw(zero, CSR.mepc, t0), // mepc = DRAM_BASE+0x80
      asm.addi(t1, zero, 0x80), // MPIE bit (bit 7)
      asm.csrrw(zero, CSR.mstatus, t1),
      asm.mret(),
    ]);
    h.step(6);
    expect(h.hart.pc).toBe(DRAM_BASE + 0x80n);
    expect(h.hart.mstatus & 8n).toBe(8n); // MIE set from MPIE
  });
});

describe("RV64 M-mode interrupts", () => {
  it("CLINT timer interrupt fires when mtime ≥ mtimecmp and is enabled", () => {
    const h = makeHart();
    h.load([asm.nop(), asm.nop()]);
    h.hart.mtvec = HANDLER;
    h.hart.mstatus = 8n; // MIE
    h.hart.mie = 1n << 7n; // MTIE
    h.clint.write(0x4000n, 8, 1n); // mtimecmp = 1
    h.clint.tick(5n); // mtime = 5 ≥ 1
    h.hart.step(); // should take the timer interrupt instead of executing nop
    expect(h.hart.mcause).toBe(CAUSE_INTERRUPT_BIT | BigInt(Interrupt.M_TIMER));
    expect(h.hart.pc).toBe(HANDLER);
    expect(h.hart.mepc).toBe(DRAM_BASE); // the not-yet-executed instruction
  });

  it("PLIC external interrupt: pending+enabled+priority>threshold → claim returns the source", () => {
    const h = makeHart();
    h.load([asm.nop()]);
    h.hart.mtvec = HANDLER;
    h.hart.mstatus = 8n; // MIE
    h.hart.mie = 1n << 11n; // MEIE
    h.plic.write(40n, 4, 1n); // priority[source 10] = 1
    h.plic.write(0x2000n, 4, BigInt(1 << 10)); // enable source 10 for context 0
    h.plic.setPending(10, true);
    h.hart.step();
    expect(h.hart.mcause).toBe(CAUSE_INTERRUPT_BIT | BigInt(Interrupt.M_EXTERNAL));
    expect(h.plic.read(0x200004n, 4)).toBe(10n); // claim → source 10
    expect(h.plic.pending(0)).toBe(false); // claimed → no longer pending
  });

  it("interrupts are masked when mstatus.MIE is clear", () => {
    const h = makeHart();
    h.load([asm.addi(t0, zero, 7)]);
    h.hart.mtvec = HANDLER;
    h.hart.mstatus = 0n; // MIE clear
    h.hart.mie = 1n << 7n;
    h.clint.write(0x4000n, 8, 1n);
    h.clint.tick(5n);
    h.hart.step(); // no interrupt → executes the addi
    expect(h.hart.pc).toBe(DRAM_BASE + 4n);
    expect(h.reg(t0)).toBe(7n);
  });
});
