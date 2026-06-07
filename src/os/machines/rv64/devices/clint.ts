/**
 * clint — Core-Local Interruptor (single hart): `msip`, `mtimecmp`, `mtime`.
 * Authored from the public SiFive CLINT layout. `mtime` is advanced by the CPU
 * run loop (`tick`); the CPU polls `timerPending`/`softwarePending`.
 */

import type { MmioDevice } from "../bus";

const MSIP = 0x0n; // software interrupt pending (hart 0), 4 bytes
const MTIMECMP = 0x4000n; // 8 bytes (hart 0)
const MTIME = 0xbff8n; // 8 bytes

export class Clint implements MmioDevice {
  private mtime = 0n;
  private mtimecmp = 0xffffffffffffffffn; // disabled until set
  private msip = 0n;

  /** Advance the guest clock (called per run-loop quantum). */
  tick(delta: bigint): void {
    this.mtime = (this.mtime + delta) & 0xffffffffffffffffn;
  }
  get time(): bigint {
    return this.mtime;
  }

  timerPending(): boolean {
    return this.mtime >= this.mtimecmp;
  }
  softwarePending(): boolean {
    return (this.msip & 1n) !== 0n;
  }

  read(offset: bigint, size: number): bigint {
    if (offset === MSIP) return this.msip & 0xffffffffn;
    if (offset === MTIMECMP) return size === 4 ? this.mtimecmp & 0xffffffffn : this.mtimecmp;
    if (offset === MTIMECMP + 4n) return (this.mtimecmp >> 32n) & 0xffffffffn;
    if (offset === MTIME) return size === 4 ? this.mtime & 0xffffffffn : this.mtime;
    if (offset === MTIME + 4n) return (this.mtime >> 32n) & 0xffffffffn;
    return 0n;
  }

  write(offset: bigint, size: number, value: bigint): void {
    const v = value & (size === 4 ? 0xffffffffn : 0xffffffffffffffffn);
    if (offset === MSIP) {
      this.msip = v & 1n;
    } else if (offset === MTIMECMP) {
      this.mtimecmp = size === 4 ? (this.mtimecmp & ~0xffffffffn & 0xffffffffffffffffn) | v : v;
    } else if (offset === MTIMECMP + 4n) {
      this.mtimecmp = (this.mtimecmp & 0xffffffffn) | (v << 32n);
    } else if (offset === MTIME) {
      this.mtime = size === 4 ? (this.mtime & ~0xffffffffn & 0xffffffffffffffffn) | v : v;
    } else if (offset === MTIME + 4n) {
      this.mtime = (this.mtime & 0xffffffffn) | (v << 32n);
    }
  }
}
