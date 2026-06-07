/**
 * rv64/types — constants + 64-bit helpers for the clean-room RV64 core.
 * =====================================================================
 *
 * Authored from the public RISC-V ISA manual (Unprivileged + Privileged) and the
 * QEMU `virt` memory map — no proprietary engine source. Registers, the PC, CSRs
 * and addresses are modelled as `bigint` for exact 64-bit two's-complement
 * semantics (correctness over speed at M1; a JIT is M5).
 */

export const MASK64 = (1n << 64n) - 1n;
export const MASK32 = 0xffffffffn;

/** Truncate to an unsigned 64-bit value. */
export const u64 = (x: bigint): bigint => x & MASK64;
/** Truncate to an unsigned 32-bit value. */
export const u32 = (x: bigint): bigint => x & MASK32;
/** Reinterpret a 64-bit pattern as a signed bigint. */
export const sx64 = (x: bigint): bigint => BigInt.asIntN(64, x);
/** Reinterpret a 32-bit pattern as a signed bigint. */
export const sx32 = (x: bigint): bigint => BigInt.asIntN(32, x);

/** Sign-extend the low `bits` of `val` to a 64-bit unsigned pattern. */
export function sext(val: bigint, bits: bigint): bigint {
  const m = 1n << (bits - 1n);
  return u64(((val & ((1n << bits) - 1n)) ^ m) - m);
}

// --- QEMU `virt` physical memory map (plan §3.1) -------------------------

export const TEST_BASE = 0x100000n; // SiFive test finisher (poweroff/reboot)
export const TEST_SIZE = 0x1000n;
export const CLINT_BASE = 0x2000000n;
export const CLINT_SIZE = 0x10000n;
export const PLIC_BASE = 0xc000000n;
export const PLIC_SIZE = 0x600000n;
export const UART_BASE = 0x10000000n;
export const UART_SIZE = 0x100n;
export const DRAM_BASE = 0x80000000n;

// --- CSR addresses (machine + supervisor) --------------------------------

export const CSR = {
  // supervisor (M2)
  sstatus: 0x100,
  sie: 0x104,
  stvec: 0x105,
  scounteren: 0x106,
  sscratch: 0x140,
  sepc: 0x141,
  scause: 0x142,
  stval: 0x143,
  sip: 0x144,
  satp: 0x180,
  // machine
  mstatus: 0x300,
  misa: 0x301,
  medeleg: 0x302,
  mideleg: 0x303,
  mie: 0x304,
  mtvec: 0x305,
  mcounteren: 0x306,
  mscratch: 0x340,
  mepc: 0x341,
  mcause: 0x342,
  mtval: 0x343,
  mip: 0x344,
  mvendorid: 0xf11,
  marchid: 0xf12,
  mimpid: 0xf13,
  mhartid: 0xf14,
  cycle: 0xc00,
  time: 0xc01,
  instret: 0xc02,
  fflags: 0x001,
  frm: 0x002,
  fcsr: 0x003,
} as const;

// mstatus / sstatus bit positions
export const MSTATUS_SIE = 1n << 1n;
export const MSTATUS_MIE = 1n << 3n;
export const MSTATUS_SPIE = 1n << 5n;
export const MSTATUS_MPIE = 1n << 7n;
export const MSTATUS_SPP = 1n << 8n;
export const MSTATUS_MPP_SHIFT = 11n;
export const MSTATUS_MPP_MASK = 3n << 11n;
export const MSTATUS_FS_MASK = 3n << 13n;
export const MSTATUS_MPRV = 1n << 17n;
export const MSTATUS_SUM = 1n << 18n;
export const MSTATUS_MXR = 1n << 19n;
// The bits of mstatus visible through the sstatus view.
export const SSTATUS_MASK = MSTATUS_SIE | MSTATUS_SPIE | MSTATUS_SPP | MSTATUS_FS_MASK | MSTATUS_SUM | MSTATUS_MXR;

// mie / mip bit positions (machine + supervisor)
export const MIE_SSIE = 1n << 1n;
export const MIE_MSIE = 1n << 3n;
export const MIE_STIE = 1n << 5n;
export const MIE_MTIE = 1n << 7n;
export const MIE_SEIE = 1n << 9n;
export const MIE_MEIE = 1n << 11n;
export const MIP_SSIP = 1n << 1n;
export const MIP_MSIP = 1n << 3n;
export const MIP_STIP = 1n << 5n;
export const MIP_MTIP = 1n << 7n;
export const MIP_SEIP = 1n << 9n;
export const MIP_MEIP = 1n << 11n;

// --- Sv39 virtual memory -------------------------------------------------

export const SATP_MODE_SHIFT = 60n;
export const SATP_MODE_SV39 = 8n;
export const SATP_PPN_MASK = (1n << 44n) - 1n;

export const PTE_V = 1n << 0n;
export const PTE_R = 1n << 1n;
export const PTE_W = 1n << 2n;
export const PTE_X = 1n << 3n;
export const PTE_U = 1n << 4n;
export const PTE_G = 1n << 5n;
export const PTE_A = 1n << 6n;
export const PTE_D = 1n << 7n;
export const PTE_PPN_SHIFT = 10n;
export const PAGE_SHIFT = 12n;
export const PAGE_SIZE = 1n << 12n;

/** Memory-access kind for translation + the matching page-fault cause.
 *  A plain enum (not `const enum`) so esbuild's per-file transpile keeps it. */
export enum Access {
  Read = 0,
  Write = 1,
  Exec = 2,
}

// --- trap causes ---------------------------------------------------------

export const Cause = {
  INSN_MISALIGNED: 0,
  INSN_ACCESS_FAULT: 1,
  ILLEGAL_INSN: 2,
  BREAKPOINT: 3,
  LOAD_MISALIGNED: 4,
  LOAD_ACCESS_FAULT: 5,
  STORE_MISALIGNED: 6,
  STORE_ACCESS_FAULT: 7,
  ECALL_U: 8,
  ECALL_S: 9,
  ECALL_M: 11,
  INSN_PAGE_FAULT: 12,
  LOAD_PAGE_FAULT: 13,
  STORE_PAGE_FAULT: 15,
} as const;

/** Interrupt cause numbers (OR'd with the high "interrupt" bit in mcause). */
export const Interrupt = {
  S_SOFTWARE: 1,
  M_SOFTWARE: 3,
  S_TIMER: 5,
  M_TIMER: 7,
  S_EXTERNAL: 9,
  M_EXTERNAL: 11,
} as const;

export const CAUSE_INTERRUPT_BIT = 1n << 63n;

/** Privilege levels. */
export const PRIV_U = 0;
export const PRIV_S = 1;
export const PRIV_M = 3;

/** A synchronous CPU exception, thrown by execute/memory and caught by the trap
 *  path. `tval` carries the faulting address / instruction per the spec. */
export class CpuTrap extends Error {
  constructor(
    public cause: number,
    public tval: bigint = 0n,
  ) {
    super(`CpuTrap(cause=${cause}, tval=0x${tval.toString(16)})`);
  }
}
