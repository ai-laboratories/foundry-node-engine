/**
 * sbi — clean-room minimal SBI firmware (RISC-V SBI spec v1.0).
 * ============================================================
 *
 * FoundryOS provides its own SBI instead of bundling OpenSBI (plan decision #9):
 * the emulator intercepts `ecall` from S-mode (the kernel's SBI calls) and services
 * the extensions a stock riscv64 Linux uses to boot — Base, TIME (set_timer), IPI,
 * RFENCE (no-op on a single hart), HSM (single-hart trivial), SRST (shutdown), and
 * the legacy console/timer/shutdown calls. Args are in a0..a5, EID in a7, FID in a6;
 * the call returns (error, value) in (a0, a1).
 */

import type { Hart, SbiHandler } from "./cpu";

export interface SbiContext {
  /** Emit a console byte (SBI/earlycon path). */
  putchar(byte: number): void;
  /** Read a console byte, or -1 if none. */
  getchar(): number;
  /** Program the next S-mode timer interrupt (absolute mtime value). */
  setTimer(stime: bigint): void;
  /** Raise an S-mode software interrupt (IPI to the one hart). */
  sendIpi(): void;
  /** Power off the machine. */
  shutdown(code: number): void;
  /** Read `len` bytes of guest physical memory (DBCN console_write). */
  readPhys(addr: bigint, len: number): Uint8Array;
  /** Write bytes to guest physical memory (DBCN console_read). */
  writePhys(addr: bigint, bytes: Uint8Array): void;
}

// Extension IDs (ASCII-packed for the modern extensions).
const EID_LEGACY_SET_TIMER = 0x00n;
const EID_LEGACY_PUTCHAR = 0x01n;
const EID_LEGACY_GETCHAR = 0x02n;
const EID_LEGACY_SHUTDOWN = 0x08n;
const EID_BASE = 0x10n;
const EID_TIME = 0x54494d45n; // "TIME"
const EID_IPI = 0x735049n; // "sPI"
const EID_RFENCE = 0x52464e43n; // "RFNC"
const EID_HSM = 0x48534dn; // "HSM"
const EID_SRST = 0x53525354n; // "SRST"
const EID_DBCN = 0x4442434en; // "DBCN" — debug console (earlycon=sbi on 6.x)

const SBI_SUCCESS = 0n;
const SBI_ERR_NOT_SUPPORTED = (-2n) & 0xffffffffffffffffn;

const SUPPORTED = new Set([EID_BASE, EID_TIME, EID_IPI, EID_RFENCE, EID_HSM, EID_SRST, EID_DBCN, EID_LEGACY_SET_TIMER, EID_LEGACY_PUTCHAR, EID_LEGACY_GETCHAR, EID_LEGACY_SHUTDOWN]);

export function createSbi(ctx: SbiContext): SbiHandler {
  return (hart: Hart): void => {
    const eid = hart.reg(17); // a7
    const fid = hart.reg(16); // a6
    const a0 = hart.reg(10);
    let err = SBI_SUCCESS;
    let val = 0n;

    if (eid === EID_LEGACY_PUTCHAR) {
      ctx.putchar(Number(a0 & 0xffn));
    } else if (eid === EID_LEGACY_GETCHAR) {
      err = BigInt(ctx.getchar()) & 0xffffffffffffffffn;
    } else if (eid === EID_LEGACY_SET_TIMER) {
      ctx.setTimer(a0);
    } else if (eid === EID_LEGACY_SHUTDOWN) {
      ctx.shutdown(0);
    } else if (eid === EID_TIME) {
      ctx.setTimer(a0); // FID 0 = set_timer
    } else if (eid === EID_IPI) {
      ctx.sendIpi(); // FID 0 = send_ipi
    } else if (eid === EID_RFENCE) {
      /* remote fences — single hart, nothing to do */
    } else if (eid === EID_SRST) {
      ctx.shutdown(0);
    } else if (eid === EID_HSM) {
      if (fid === 2n) val = 0n; // hart_get_status → STARTED
      // hart_start/stop of the only hart: nothing to do, report success
    } else if (eid === EID_DBCN) {
      const a1 = hart.reg(11);
      const a2 = hart.reg(12);
      if (fid === 0n) {
        // console_write(num=a0, base_lo=a1, base_hi=a2)
        const bytes = ctx.readPhys((a2 << 32n) | (a1 & 0xffffffffn), Number(a0 & 0xffffffffn));
        for (const b of bytes) ctx.putchar(b);
        val = a0;
      } else if (fid === 1n) {
        // console_read(num=a0, base_lo=a1, base_hi=a2)
        const out: number[] = [];
        for (let i = 0; i < Number(a0); i++) {
          const c = ctx.getchar();
          if (c < 0) break;
          out.push(c);
        }
        ctx.writePhys((a2 << 32n) | (a1 & 0xffffffffn), Uint8Array.from(out));
        val = BigInt(out.length);
      } else if (fid === 2n) {
        ctx.putchar(Number(a0 & 0xffn)); // console_write_byte
      }
    } else if (eid === EID_BASE) {
      switch (fid) {
        case 0n:
          val = 0x01000000n; // get_spec_version → v1.0
          break;
        case 3n:
          val = SUPPORTED.has(a0) ? 1n : 0n; // probe_extension
          break;
        default:
          val = 0n; // impl id/version/mvendorid/marchid/mimpid
      }
    } else {
      err = SBI_ERR_NOT_SUPPORTED;
    }

    hart.setReg(10, err);
    hart.setReg(11, val);
  };
}
