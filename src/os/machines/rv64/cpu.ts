/**
 * cpu — a clean-room RV64 hart (RV64GC = IMAFDC), M/S/U modes, Sv39, interpreter.
 * ===============================================================================
 *
 * Authored from the public RISC-V ISA manual (Unprivileged + Privileged). One
 * 64-bit hart with the full M/S/U privilege architecture a Linux kernel needs:
 * the M- and S-mode CSR sets, trap delegation (medeleg/mideleg), SRET/MRET, the
 * Sv39 MMU on every memory access, the F/D FPU, and multi-context interrupt
 * delivery (M external via PLIC ctx0, S external via ctx1, S-timer driven by the
 * firmware/SBI). Compressed instructions are expanded to 32-bit before execute.
 *
 * `bigint` registers give exact 64-bit semantics (a JIT is M5). `ecall` from
 * S-mode is dispatched to an injected SBI handler (our clean-room firmware).
 */

import {
  u64,
  u32,
  sx64,
  sx32,
  sext,
  MASK64,
  CSR,
  Cause,
  Interrupt,
  Access,
  CAUSE_INTERRUPT_BIT,
  MSTATUS_SIE,
  MSTATUS_MIE,
  MSTATUS_SPIE,
  MSTATUS_MPIE,
  MSTATUS_SPP,
  MSTATUS_MPP_MASK,
  MSTATUS_FS_MASK,
  MSTATUS_MPRV,
  MSTATUS_SUM,
  MSTATUS_MXR,
  SSTATUS_MASK,
  MIE_SSIE,
  MIE_STIE,
  MIE_SEIE,
  MIE_MSIE,
  MIE_MTIE,
  MIE_MEIE,
  MIP_SSIP,
  MIP_STIP,
  MIP_SEIP,
  MIP_MSIP,
  MIP_MTIP,
  MIP_MEIP,
  SATP_MODE_SHIFT,
  PRIV_U,
  PRIV_S,
  PRIV_M,
  CpuTrap,
} from "./types";
import type { Bus } from "./bus";
import type { Clint } from "./devices/clint";
import type { Plic } from "./devices/plic";
import { expandCompressed } from "./decode-c";
import { translateSv39 } from "./mmu";
import { Fpu } from "./fpu";

const SIGN_MIN64 = 1n << 63n;
/** SBI handler: services an `ecall` from S-mode (reads a0..a7, sets a0/a1). */
export type SbiHandler = (hart: Hart) => void;

export class Hart {
  private x = new Array<bigint>(32).fill(0n);
  pc = 0n;
  private nextPc = 0n;
  priv = PRIV_M;
  instret = 0n;
  readonly fpu = new Fpu();

  // M-mode CSRs
  mstatus = 0n;
  medeleg = 0n;
  mideleg = 0n;
  mie = 0n;
  mtvec = 0n;
  mscratch = 0n;
  mepc = 0n;
  mcause = 0n;
  mtval = 0n;
  mcounteren = 0n;
  // S-mode CSRs (sstatus/sie/sip are views of mstatus/mie/mip)
  stvec = 0n;
  sscratch = 0n;
  sepc = 0n;
  scause = 0n;
  stval = 0n;
  satp = 0n;
  scounteren = 0n;

  // Firmware-driven supervisor pending bits (set by the SBI/machine).
  softStip = false; // S-timer pending (SBI set_timer fired)
  softSsip = false; // S-software pending
  private reservation: bigint | null = null;
  /** Injected SBI firmware (services ecall-from-S). */
  sbiHandler: SbiHandler | null = null;

  constructor(
    private bus: Bus,
    private clint: Clint,
    private plic: Plic,
  ) {}

  reg(i: number): bigint {
    return i === 0 ? 0n : this.x[i];
  }
  setReg(i: number, v: bigint): void {
    if (i !== 0) this.x[i] = u64(v);
  }
  private markFpDirty(): void {
    this.mstatus |= MSTATUS_FS_MASK; // FS = Dirty
  }

  // --- address translation (Sv39) ----------------------------------------

  private effPriv(forData: boolean): number {
    if (forData && (this.mstatus & MSTATUS_MPRV) !== 0n) return Number((this.mstatus & MSTATUS_MPP_MASK) >> 11n);
    return this.priv;
  }
  // Tiny software TLB: key (vpage, access, priv, SUM, MXR) → page-base phys. Sound
  // because the only things that change a mapping — SFENCE.VMA and satp writes —
  // flush it, and A/D bits are sticky once the first (uncached) walk sets them.
  // Critical for speed: avoids a 3-level page walk on every fetch/load/store.
  private tlb = new Map<bigint, bigint>();
  flushTlb(): void {
    this.tlb.clear();
  }
  private translate(vaddr: bigint, access: Access): bigint {
    const ep = this.effPriv(access !== Access.Exec);
    if (ep === PRIV_M) return vaddr; // M-mode: physical (PMP not modelled)
    if (((this.satp >> SATP_MODE_SHIFT) & 0xfn) === 0n) return vaddr; // Bare
    const sum = (this.mstatus & MSTATUS_SUM) !== 0n ? 1n : 0n;
    const mxr = (this.mstatus & MSTATUS_MXR) !== 0n ? 1n : 0n;
    const key = ((vaddr >> 12n) << 6n) | (BigInt(access) << 4n) | (BigInt(ep) << 2n) | (sum << 1n) | mxr;
    const hit = this.tlb.get(key);
    if (hit !== undefined) return hit | (vaddr & 0xfffn);
    const phys = translateSv39(this.bus, this.satp & ((1n << 44n) - 1n), ep, this.mstatus, vaddr, access);
    this.tlb.set(key, phys & ~0xfffn);
    return phys;
  }

  // Page-aware memory access (splits a page-crossing access into bytes).
  private memLoad(vaddr: bigint, size: number): bigint {
    if (this.fitsPage(vaddr, size)) return this.bus.load(this.translate(vaddr, Access.Read), size);
    let v = 0n;
    for (let i = 0; i < size; i++) v |= this.bus.load(this.translate(vaddr + BigInt(i), Access.Read), 1) << BigInt(8 * i);
    return v;
  }
  private memStore(vaddr: bigint, size: number, value: bigint): void {
    if (this.fitsPage(vaddr, size)) return this.bus.store(this.translate(vaddr, Access.Write), size, value);
    for (let i = 0; i < size; i++) this.bus.store(this.translate(vaddr + BigInt(i), Access.Write), 1, (value >> BigInt(8 * i)) & 0xffn);
  }
  private fitsPage(vaddr: bigint, size: number): boolean {
    return (vaddr & 0xfffn) + BigInt(size) <= 0x1000n;
  }

  // --- CSRs --------------------------------------------------------------

  private computeMip(): bigint {
    let mip = 0n;
    if (this.clint.timerPending()) mip |= MIP_MTIP;
    if (this.clint.softwarePending()) mip |= MIP_MSIP;
    if (this.plic.pending(0)) mip |= MIP_MEIP;
    if (this.plic.pending(1)) mip |= MIP_SEIP;
    if (this.softStip) mip |= MIP_STIP;
    if (this.softSsip) mip |= MIP_SSIP;
    return mip;
  }

  private csrRead(addr: number): bigint {
    switch (addr) {
      // supervisor
      case CSR.sstatus:
        return this.mstatus & SSTATUS_MASK;
      case CSR.sie:
        return this.mie & (MIE_SSIE | MIE_STIE | MIE_SEIE);
      case CSR.stvec:
        return this.stvec;
      case CSR.sscratch:
        return this.sscratch;
      case CSR.sepc:
        return this.sepc;
      case CSR.scause:
        return this.scause;
      case CSR.stval:
        return this.stval;
      case CSR.sip:
        return this.computeMip() & (MIP_SSIP | MIP_STIP | MIP_SEIP);
      case CSR.satp:
        return this.satp;
      case CSR.scounteren:
        return this.scounteren;
      // machine
      case CSR.mstatus:
        return this.mstatus;
      case CSR.misa:
        return (2n << 62n) | (1n << 0n) | (1n << 2n) | (1n << 3n) | (1n << 5n) | (1n << 8n) | (1n << 12n); // RV64 ACDFIM
      case CSR.medeleg:
        return this.medeleg;
      case CSR.mideleg:
        return this.mideleg;
      case CSR.mie:
        return this.mie;
      case CSR.mtvec:
        return this.mtvec;
      case CSR.mscratch:
        return this.mscratch;
      case CSR.mepc:
        return this.mepc;
      case CSR.mcause:
        return this.mcause;
      case CSR.mtval:
        return this.mtval;
      case CSR.mip:
        return this.computeMip();
      case CSR.mcounteren:
        return this.mcounteren;
      case CSR.mhartid:
      case CSR.mvendorid:
      case CSR.marchid:
      case CSR.mimpid:
        return 0n;
      case CSR.cycle:
      case CSR.instret:
        return this.instret;
      case CSR.time:
        return this.clint.time;
      // FPU
      case CSR.fflags:
        return this.fpu.fflags;
      case CSR.frm:
        return this.fpu.frm;
      case CSR.fcsr:
        return this.fpu.fcsr;
      default:
        throw new CpuTrap(Cause.ILLEGAL_INSN);
    }
  }

  private csrWrite(addr: number, value: bigint): void {
    const v = u64(value);
    switch (addr) {
      case CSR.sstatus:
        this.mstatus = (this.mstatus & ~SSTATUS_MASK) | (v & SSTATUS_MASK);
        return;
      case CSR.sie: {
        const m = MIE_SSIE | MIE_STIE | MIE_SEIE;
        this.mie = (this.mie & ~m) | (v & m);
        return;
      }
      case CSR.stvec:
        this.stvec = v;
        return;
      case CSR.sscratch:
        this.sscratch = v;
        return;
      case CSR.sepc:
        this.sepc = v & ~1n & MASK64;
        return;
      case CSR.scause:
        this.scause = v;
        return;
      case CSR.stval:
        this.stval = v;
        return;
      case CSR.sip:
        this.softSsip = (v & MIP_SSIP) !== 0n; // only SSIP is writable here
        return;
      case CSR.satp: {
        // satp.MODE is WARL: accept only Bare(0) and Sv39(8) — the modes we
        // implement. The kernel probes Sv57/Sv48 by writing them and reading back;
        // ignoring an unsupported-mode write makes it fall back to Sv39.
        const mode = (v >> SATP_MODE_SHIFT) & 0xfn;
        if (mode === 0n || mode === 8n) {
          this.satp = v;
          this.flushTlb();
        }
        return;
      }
      case CSR.scounteren:
        this.scounteren = v;
        return;
      case CSR.mstatus:
        this.mstatus = v;
        return;
      case CSR.medeleg:
        this.medeleg = v;
        return;
      case CSR.mideleg:
        this.mideleg = v;
        return;
      case CSR.mie:
        this.mie = v & (MIE_SSIE | MIE_MSIE | MIE_STIE | MIE_MTIE | MIE_SEIE | MIE_MEIE);
        return;
      case CSR.mtvec:
        this.mtvec = v;
        return;
      case CSR.mscratch:
        this.mscratch = v;
        return;
      case CSR.mepc:
        this.mepc = v & ~1n & MASK64;
        return;
      case CSR.mcause:
        this.mcause = v;
        return;
      case CSR.mtval:
        this.mtval = v;
        return;
      case CSR.mip:
        this.softSsip = (v & MIP_SSIP) !== 0n;
        return;
      case CSR.mcounteren:
        this.mcounteren = v;
        return;
      case CSR.fflags:
        this.fpu.fflags = v & 0x1fn;
        this.markFpDirty();
        return;
      case CSR.frm:
        this.fpu.frm = v & 0x7n;
        this.markFpDirty();
        return;
      case CSR.fcsr:
        this.fpu.setFcsr(v);
        this.markFpDirty();
        return;
      case CSR.misa:
      case CSR.mhartid:
      case CSR.cycle:
      case CSR.time:
      case CSR.instret:
        return; // read-only / WARL no-op
      default:
        throw new CpuTrap(Cause.ILLEGAL_INSN);
    }
  }

  // --- traps + interrupts (with delegation) ------------------------------

  private trap(cause: number, tval: bigint, isInterrupt: boolean): void {
    const deleg = isInterrupt ? this.mideleg : this.medeleg;
    const toS = this.priv <= PRIV_S && ((deleg >> BigInt(cause)) & 1n) === 1n;
    if (toS) {
      this.sepc = this.pc;
      this.scause = (isInterrupt ? CAUSE_INTERRUPT_BIT : 0n) | BigInt(cause);
      this.stval = tval;
      const sie = (this.mstatus & MSTATUS_SIE) !== 0n ? 1n : 0n;
      this.mstatus = (this.mstatus & ~MSTATUS_SPIE) | (sie << 5n);
      this.mstatus = this.mstatus & ~MSTATUS_SIE;
      this.mstatus = (this.mstatus & ~MSTATUS_SPP) | (BigInt(this.priv === PRIV_S ? 1 : 0) << 8n);
      const base = this.stvec & ~3n;
      this.pc = isInterrupt && (this.stvec & 3n) === 1n ? u64(base + 4n * BigInt(cause)) : base;
      this.priv = PRIV_S;
    } else {
      this.mepc = this.pc;
      this.mcause = (isInterrupt ? CAUSE_INTERRUPT_BIT : 0n) | BigInt(cause);
      this.mtval = tval;
      const mie = (this.mstatus & MSTATUS_MIE) !== 0n ? 1n : 0n;
      this.mstatus = (this.mstatus & ~MSTATUS_MPIE) | (mie << 7n);
      this.mstatus = this.mstatus & ~MSTATUS_MIE;
      this.mstatus = (this.mstatus & ~MSTATUS_MPP_MASK) | (BigInt(this.priv) << 11n);
      const base = this.mtvec & ~3n;
      this.pc = isInterrupt && (this.mtvec & 3n) === 1n ? u64(base + 4n * BigInt(cause)) : base;
      this.priv = PRIV_M;
    }
  }

  private mret(): void {
    const mpie = (this.mstatus & MSTATUS_MPIE) !== 0n ? 1n : 0n;
    this.mstatus = (this.mstatus & ~MSTATUS_MIE) | (mpie << 3n);
    this.mstatus = this.mstatus | MSTATUS_MPIE;
    this.priv = Number((this.mstatus & MSTATUS_MPP_MASK) >> 11n);
    this.mstatus = this.mstatus & ~MSTATUS_MPP_MASK;
    this.nextPc = this.mepc;
  }
  private sret(): void {
    const spie = (this.mstatus & MSTATUS_SPIE) !== 0n ? 1n : 0n;
    this.mstatus = (this.mstatus & ~MSTATUS_SIE) | (spie << 1n);
    this.mstatus = this.mstatus | MSTATUS_SPIE;
    this.priv = (this.mstatus & MSTATUS_SPP) !== 0n ? PRIV_S : PRIV_U;
    this.mstatus = this.mstatus & ~MSTATUS_SPP;
    this.nextPc = this.sepc;
  }

  // Deliver the highest-priority pending+enabled interrupt to the right priv.
  private takeInterrupt(): boolean {
    const pending = this.computeMip() & this.mie;
    if (pending === 0n) return false;
    const mGlobally = this.priv < PRIV_M || (this.mstatus & MSTATUS_MIE) !== 0n;
    const sGlobally = this.priv < PRIV_S || (this.mstatus & MSTATUS_SIE) !== 0n;
    // Priority order: MEI, MSI, MTI, SEI, SSI, STI.
    const order: Array<[bigint, number]> = [
      [MIP_MEIP, Interrupt.M_EXTERNAL],
      [MIP_MSIP, Interrupt.M_SOFTWARE],
      [MIP_MTIP, Interrupt.M_TIMER],
      [MIP_SEIP, Interrupt.S_EXTERNAL],
      [MIP_SSIP, Interrupt.S_SOFTWARE],
      [MIP_STIP, Interrupt.S_TIMER],
    ];
    for (const [bit, cause] of order) {
      if ((pending & bit) === 0n) continue;
      const delegated = ((this.mideleg >> BigInt(cause)) & 1n) === 1n;
      if (delegated) {
        if (this.priv <= PRIV_S && sGlobally) {
          this.trap(cause, 0n, true);
          return true;
        }
      } else if (mGlobally) {
        this.trap(cause, 0n, true);
        return true;
      }
    }
    return false;
  }

  // --- step --------------------------------------------------------------

  step(): void {
    if (this.takeInterrupt()) return;
    const pc = this.pc;
    try {
      if ((pc & 1n) !== 0n) throw new CpuTrap(Cause.INSN_MISALIGNED, pc);
      const lo = this.bus.fetch16(this.translate(pc, Access.Exec));
      let insn: number;
      let len: bigint;
      if ((lo & 3) === 3) {
        const hi = this.bus.fetch16(this.translate(pc + 2n, Access.Exec));
        insn = ((lo | (hi << 16)) >>> 0) as number;
        len = 4n;
      } else {
        insn = expandCompressed(lo) >>> 0;
        len = 2n;
      }
      this.nextPc = u64(pc + len);
      this.execute(insn);
      this.pc = this.nextPc;
      this.instret++;
    } catch (e) {
      if (e instanceof CpuTrap) this.trap(e.cause, e.tval, false);
      else throw e;
    }
  }

  // --- decode + execute --------------------------------------------------

  private execute(insn: number): void {
    const opcode = insn & 0x7f;
    const rd = (insn >>> 7) & 0x1f;
    const f3 = (insn >>> 12) & 0x7;
    const rs1 = (insn >>> 15) & 0x1f;
    const rs2 = (insn >>> 20) & 0x1f;
    const f7 = (insn >>> 25) & 0x7f;

    switch (opcode) {
      case 0x37:
        this.setReg(rd, this.uImm(insn));
        return;
      case 0x17:
        this.setReg(rd, u64(this.pc + this.uImm(insn)));
        return;
      case 0x6f:
        this.setReg(rd, this.nextPc);
        this.nextPc = u64(this.pc + this.jImm(insn));
        return;
      case 0x67: {
        if (f3 !== 0) throw new CpuTrap(Cause.ILLEGAL_INSN);
        const target = u64((this.reg(rs1) + this.iImm(insn)) & ~1n);
        this.setReg(rd, this.nextPc);
        this.nextPc = target;
        return;
      }
      case 0x63:
        this.branch(insn, f3, rs1, rs2);
        return;
      case 0x03:
        this.load(insn, f3, rd, rs1);
        return;
      case 0x23:
        this.store(insn, f3, rs1, rs2);
        return;
      case 0x13:
        this.opImm(insn, f3, rd, rs1);
        return;
      case 0x1b:
        this.opImm32(insn, f3, rd, rs1);
        return;
      case 0x33:
        this.op(f3, f7, rd, rs1, rs2);
        return;
      case 0x3b:
        this.op32(f3, f7, rd, rs1, rs2);
        return;
      case 0x0f:
        return; // FENCE / FENCE.I
      case 0x73:
        this.system(insn, f3, rd, rs1);
        return;
      case 0x2f:
        this.amo(insn, f3, f7, rd, rs1, rs2);
        return;
      // --- floating point ---
      case 0x07: {
        // FLW (f3=2) / FLD (f3=3)
        const addr = u64(this.reg(rs1) + this.iImm(insn));
        const dbl = f3 === 3;
        this.fpu.loadF(rd, this.memLoad(addr, dbl ? 8 : 4), dbl);
        this.markFpDirty();
        return;
      }
      case 0x27: {
        const addr = u64(this.reg(rs1) + this.sImm(insn));
        const dbl = f3 === 3;
        this.memStore(addr, dbl ? 8 : 4, this.fpu.storeF(rs2, dbl));
        return;
      }
      case 0x53:
        if (!this.fpu.op(insn, (i) => this.reg(i), (i, v) => this.setReg(i, v))) throw new CpuTrap(Cause.ILLEGAL_INSN, BigInt(insn));
        this.markFpDirty();
        return;
      case 0x43:
        this.fpu.fma(insn, 0);
        this.markFpDirty();
        return;
      case 0x47:
        this.fpu.fma(insn, 1);
        this.markFpDirty();
        return;
      case 0x4b:
        this.fpu.fma(insn, 2);
        this.markFpDirty();
        return;
      case 0x4f:
        this.fpu.fma(insn, 3);
        this.markFpDirty();
        return;
      default:
        throw new CpuTrap(Cause.ILLEGAL_INSN, BigInt(insn));
    }
  }

  // --- immediates --------------------------------------------------------
  private iImm(insn: number): bigint {
    return sext(BigInt(insn >>> 20), 12n);
  }
  private sImm(insn: number): bigint {
    return sext(BigInt((((insn >>> 25) & 0x7f) << 5) | ((insn >>> 7) & 0x1f)), 12n);
  }
  private bImm(insn: number): bigint {
    const imm = (((insn >>> 31) & 1) << 12) | (((insn >>> 7) & 1) << 11) | (((insn >>> 25) & 0x3f) << 5) | (((insn >>> 8) & 0xf) << 1);
    return sext(BigInt(imm >>> 0), 13n);
  }
  private uImm(insn: number): bigint {
    return sext(BigInt((insn & 0xfffff000) >>> 0), 32n);
  }
  private jImm(insn: number): bigint {
    const imm = (((insn >>> 31) & 1) << 20) | (((insn >>> 12) & 0xff) << 12) | (((insn >>> 20) & 1) << 11) | (((insn >>> 21) & 0x3ff) << 1);
    return sext(BigInt(imm >>> 0), 21n);
  }

  // --- branches / memory -------------------------------------------------
  private branch(insn: number, f3: number, rs1: number, rs2: number): void {
    const a = this.reg(rs1);
    const b = this.reg(rs2);
    let take = false;
    switch (f3) {
      case 0: take = a === b; break;
      case 1: take = a !== b; break;
      case 4: take = sx64(a) < sx64(b); break;
      case 5: take = sx64(a) >= sx64(b); break;
      case 6: take = a < b; break;
      case 7: take = a >= b; break;
      default: throw new CpuTrap(Cause.ILLEGAL_INSN);
    }
    if (take) this.nextPc = u64(this.pc + this.bImm(insn));
  }

  private load(insn: number, f3: number, rd: number, rs1: number): void {
    const addr = u64(this.reg(rs1) + this.iImm(insn));
    switch (f3) {
      case 0: this.setReg(rd, sext(this.memLoad(addr, 1), 8n)); return;
      case 1: this.setReg(rd, sext(this.memLoad(addr, 2), 16n)); return;
      case 2: this.setReg(rd, sext(this.memLoad(addr, 4), 32n)); return;
      case 3: this.setReg(rd, this.memLoad(addr, 8)); return;
      case 4: this.setReg(rd, this.memLoad(addr, 1)); return;
      case 5: this.setReg(rd, this.memLoad(addr, 2)); return;
      case 6: this.setReg(rd, this.memLoad(addr, 4)); return;
      default: throw new CpuTrap(Cause.ILLEGAL_INSN);
    }
  }

  private store(insn: number, f3: number, rs1: number, rs2: number): void {
    const addr = u64(this.reg(rs1) + this.sImm(insn));
    const val = this.reg(rs2);
    switch (f3) {
      case 0: this.memStore(addr, 1, val); return;
      case 1: this.memStore(addr, 2, val); return;
      case 2: this.memStore(addr, 4, val); return;
      case 3: this.memStore(addr, 8, val); return;
      default: throw new CpuTrap(Cause.ILLEGAL_INSN);
    }
  }

  private opImm(insn: number, f3: number, rd: number, rs1: number): void {
    const a = this.reg(rs1);
    const imm = this.iImm(insn);
    switch (f3) {
      case 0: this.setReg(rd, u64(a + imm)); return;
      case 2: this.setReg(rd, sx64(a) < sx64(imm) ? 1n : 0n); return;
      case 3: this.setReg(rd, a < u64(imm) ? 1n : 0n); return;
      case 4: this.setReg(rd, a ^ u64(imm)); return;
      case 6: this.setReg(rd, a | u64(imm)); return;
      case 7: this.setReg(rd, a & u64(imm)); return;
      case 1: this.setReg(rd, u64(a << BigInt((insn >>> 20) & 0x3f))); return;
      case 5: {
        const shamt = BigInt((insn >>> 20) & 0x3f);
        if ((insn >>> 30) & 1) this.setReg(rd, u64(sx64(a) >> shamt));
        else this.setReg(rd, a >> shamt);
        return;
      }
      default: throw new CpuTrap(Cause.ILLEGAL_INSN);
    }
  }

  private opImm32(insn: number, f3: number, rd: number, rs1: number): void {
    const a = this.reg(rs1);
    switch (f3) {
      case 0: this.setReg(rd, sext(u32(a + this.iImm(insn)), 32n)); return;
      case 1: this.setReg(rd, sext(u32(a << BigInt((insn >>> 20) & 0x1f)), 32n)); return;
      case 5: {
        const shamt = BigInt((insn >>> 20) & 0x1f);
        if ((insn >>> 30) & 1) this.setReg(rd, sext(u64(sx32(u32(a)) >> shamt) & 0xffffffffn, 32n));
        else this.setReg(rd, sext(u32(a) >> shamt, 32n));
        return;
      }
      default: throw new CpuTrap(Cause.ILLEGAL_INSN);
    }
  }

  private op(f3: number, f7: number, rd: number, rs1: number, rs2: number): void {
    const a = this.reg(rs1);
    const b = this.reg(rs2);
    if (f7 === 0x01) return this.mulDiv(f3, rd, a, b);
    switch (f3) {
      case 0: this.setReg(rd, f7 === 0x20 ? u64(a - b) : u64(a + b)); return;
      case 1: this.setReg(rd, u64(a << (b & 0x3fn))); return;
      case 2: this.setReg(rd, sx64(a) < sx64(b) ? 1n : 0n); return;
      case 3: this.setReg(rd, a < b ? 1n : 0n); return;
      case 4: this.setReg(rd, a ^ b); return;
      case 5: this.setReg(rd, f7 === 0x20 ? u64(sx64(a) >> (b & 0x3fn)) : a >> (b & 0x3fn)); return;
      case 6: this.setReg(rd, a | b); return;
      case 7: this.setReg(rd, a & b); return;
      default: throw new CpuTrap(Cause.ILLEGAL_INSN);
    }
  }

  private op32(f3: number, f7: number, rd: number, rs1: number, rs2: number): void {
    const a = this.reg(rs1);
    const b = this.reg(rs2);
    if (f7 === 0x01) return this.mulDiv32(f3, rd, a, b);
    switch (f3) {
      case 0: this.setReg(rd, sext(u32(f7 === 0x20 ? a - b : a + b), 32n)); return;
      case 1: this.setReg(rd, sext(u32(a << (b & 0x1fn)), 32n)); return;
      case 5:
        if (f7 === 0x20) this.setReg(rd, sext(u64(sx32(u32(a)) >> (b & 0x1fn)) & 0xffffffffn, 32n));
        else this.setReg(rd, sext(u32(a) >> (b & 0x1fn), 32n));
        return;
      default: throw new CpuTrap(Cause.ILLEGAL_INSN);
    }
  }

  private mulDiv(f3: number, rd: number, a: bigint, b: bigint): void {
    switch (f3) {
      case 0: this.setReg(rd, u64(a * b)); return;
      case 1: this.setReg(rd, u64((sx64(a) * sx64(b)) >> 64n)); return;
      case 2: this.setReg(rd, u64((sx64(a) * b) >> 64n)); return;
      case 3: this.setReg(rd, u64((a * b) >> 64n)); return;
      case 4:
        if (b === 0n) return this.setReg(rd, MASK64);
        if (sx64(a) === -SIGN_MIN64 && sx64(b) === -1n) return this.setReg(rd, a);
        this.setReg(rd, u64(sx64(a) / sx64(b)));
        return;
      case 5: this.setReg(rd, b === 0n ? MASK64 : u64(a / b)); return;
      case 6:
        if (b === 0n) return this.setReg(rd, a);
        if (sx64(a) === -SIGN_MIN64 && sx64(b) === -1n) return this.setReg(rd, 0n);
        this.setReg(rd, u64(sx64(a) % sx64(b)));
        return;
      case 7: this.setReg(rd, b === 0n ? a : u64(a % b)); return;
      default: throw new CpuTrap(Cause.ILLEGAL_INSN);
    }
  }

  private mulDiv32(f3: number, rd: number, a: bigint, b: bigint): void {
    const a32 = u32(a);
    const b32 = u32(b);
    switch (f3) {
      case 0: this.setReg(rd, sext(u32(a32 * b32), 32n)); return;
      case 4: {
        if (b32 === 0n) return this.setReg(rd, MASK64);
        const sa = sx32(a32);
        const sb = sx32(b32);
        if (sa === -(1n << 31n) && sb === -1n) return this.setReg(rd, sext(a32, 32n));
        this.setReg(rd, sext(u32(sa / sb), 32n));
        return;
      }
      case 5: this.setReg(rd, b32 === 0n ? MASK64 : sext(u32(a32 / b32), 32n)); return;
      case 6: {
        if (b32 === 0n) return this.setReg(rd, sext(a32, 32n));
        const sa = sx32(a32);
        const sb = sx32(b32);
        if (sa === -(1n << 31n) && sb === -1n) return this.setReg(rd, 0n);
        this.setReg(rd, sext(u32(sa % sb), 32n));
        return;
      }
      case 7: this.setReg(rd, b32 === 0n ? sext(a32, 32n) : sext(u32(a32 % b32), 32n)); return;
      default: throw new CpuTrap(Cause.ILLEGAL_INSN);
    }
  }

  private amo(insn: number, f3: number, f7: number, rd: number, rs1: number, rs2: number): void {
    const funct5 = f7 >> 2;
    const size = f3 === 3 ? 8 : f3 === 2 ? 4 : 0;
    if (size === 0) throw new CpuTrap(Cause.ILLEGAL_INSN);
    const addr = this.reg(rs1);
    const ext = (val: bigint): bigint => (size === 4 ? sext(val, 32n) : val);

    if (funct5 === 0x02) {
      const v = this.memLoad(addr, size);
      this.reservation = addr;
      this.setReg(rd, ext(v));
      return;
    }
    if (funct5 === 0x03) {
      if (this.reservation === addr) {
        this.memStore(addr, size, this.reg(rs2));
        this.setReg(rd, 0n);
      } else this.setReg(rd, 1n);
      this.reservation = null;
      return;
    }
    const orig = this.memLoad(addr, size);
    const src = size === 4 ? u32(this.reg(rs2)) : this.reg(rs2);
    let next: bigint;
    switch (funct5) {
      case 0x01: next = src; break;
      case 0x00: next = u64(orig + src); break;
      case 0x04: next = orig ^ src; break;
      case 0x0c: next = orig & src; break;
      case 0x08: next = orig | src; break;
      case 0x10: next = (size === 4 ? sx32(orig) : sx64(orig)) < (size === 4 ? sx32(src) : sx64(src)) ? orig : src; break;
      case 0x14: next = (size === 4 ? sx32(orig) : sx64(orig)) > (size === 4 ? sx32(src) : sx64(src)) ? orig : src; break;
      case 0x18: next = orig < src ? orig : src; break;
      case 0x1c: next = orig > src ? orig : src; break;
      default: throw new CpuTrap(Cause.ILLEGAL_INSN);
    }
    this.memStore(addr, size, next);
    this.setReg(rd, ext(orig));
  }

  private system(insn: number, f3: number, rd: number, rs1: number): void {
    if (f3 === 0) {
      const imm = (insn >>> 20) & 0xfff;
      switch (imm) {
        case 0x000: // ECALL
          if (this.priv === PRIV_S && this.sbiHandler) return this.sbiHandler(this); // SBI: returns to S (pc already +len)
          throw new CpuTrap(this.priv === PRIV_M ? Cause.ECALL_M : this.priv === PRIV_S ? Cause.ECALL_S : Cause.ECALL_U);
        case 0x001:
          throw new CpuTrap(Cause.BREAKPOINT);
        case 0x102:
          this.sret();
          return;
        case 0x302:
          this.mret();
          return;
        case 0x105:
          return; // WFI → nop
        default:
          if (((insn >>> 25) & 0x7f) === 0x09) {
            this.flushTlb(); // SFENCE.VMA
            return;
          }
          throw new CpuTrap(Cause.ILLEGAL_INSN);
      }
    }
    const csr = (insn >>> 20) & 0xfff;
    const uimm = BigInt(rs1);
    switch (f3) {
      case 1: { const t = rd !== 0 ? this.csrRead(csr) : 0n; this.csrWrite(csr, this.reg(rs1)); this.setReg(rd, t); return; }
      case 2: { const t = this.csrRead(csr); if (rs1 !== 0) this.csrWrite(csr, t | this.reg(rs1)); this.setReg(rd, t); return; }
      case 3: { const t = this.csrRead(csr); if (rs1 !== 0) this.csrWrite(csr, t & ~this.reg(rs1)); this.setReg(rd, t); return; }
      case 5: { const t = rd !== 0 ? this.csrRead(csr) : 0n; this.csrWrite(csr, uimm); this.setReg(rd, t); return; }
      case 6: { const t = this.csrRead(csr); if (rs1 !== 0) this.csrWrite(csr, t | uimm); this.setReg(rd, t); return; }
      case 7: { const t = this.csrRead(csr); if (rs1 !== 0) this.csrWrite(csr, t & ~uimm); this.setReg(rd, t); return; }
      default: throw new CpuTrap(Cause.ILLEGAL_INSN);
    }
  }
}
