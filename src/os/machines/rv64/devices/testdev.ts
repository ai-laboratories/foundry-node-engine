/**
 * testdev — the SiFive "test finisher" (QEMU `virt` @ 0x100000). Writing 0x5555
 * powers the machine off (pass); 0x3333 | (code<<16) is a failure exit. This is
 * the standard riscv-tests / QEMU halt mechanism — our bare-metal programs use it
 * to signal a clean halt.
 */

import type { MmioDevice } from "../bus";

const FINISHER_PASS = 0x5555;
const FINISHER_FAIL = 0x3333;
const FINISHER_RESET = 0x7777;

export class TestDevice implements MmioDevice {
  constructor(private onHalt: (code: number) => void) {}

  read(_offset: bigint, _size: number): bigint {
    return 0n;
  }

  write(offset: bigint, _size: number, value: bigint): void {
    if (offset !== 0n) return;
    const v = Number(value & 0xffffffffn) >>> 0;
    const code = v & 0xffff;
    if (code === FINISHER_PASS) this.onHalt(0);
    else if (code === FINISHER_FAIL) this.onHalt((v >>> 16) || 1);
    else if (code === FINISHER_RESET) this.onHalt(0);
  }
}
