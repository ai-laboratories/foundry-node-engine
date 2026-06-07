/**
 * boot — bring up a stock riscv64 Linux kernel on the clean-room machine.
 * ======================================================================
 *
 * Implements the RISC-V Linux boot protocol with FoundryOS acting as the M-mode
 * firmware (our own SBI): load the kernel `Image` at 0x8020_0000, the initramfs and
 * a minimal DTB high in RAM, delegate the standard traps/interrupts to S-mode, and
 * enter the kernel in **S-mode** with a0=hartid, a1=DTB — exactly what OpenSBI does
 * for QEMU `virt`, but ours. The SBI `set_timer` drives an S-mode timer interrupt
 * (STIP). No virtio is needed: the rootfs is an initramfs in RAM.
 */

import { DRAM_BASE, PRIV_S } from "./types";
import { Bus } from "./bus";
import { Hart } from "./cpu";
import { Uart16550 } from "./devices/uart";
import { Clint } from "./devices/clint";
import { Plic } from "./devices/plic";
import { TestDevice } from "./devices/testdev";
import { createSbi } from "./sbi";
import { buildDtb } from "./dtb";

const UART_IRQ = 10;
const KERNEL_LOAD = 0x80200000n; // DRAM_BASE + text_offset(0x200000)
// Delegate the standard exceptions to S-mode EXCEPT ecall-from-S/M (→ our SBI) and
// ecall-from-M; delegate the S-mode interrupts. (Matches OpenSBI's intent.)
const MEDELEG = 0xb1ffn; // bits 0..8, 12, 13, 15
const MIDELEG = 0x222n; // SSI(1), STI(5), SEI(9)

export interface LinuxBootOptions {
  kernelImage: Uint8Array;
  initramfs?: Uint8Array;
  memMiB: number;
  bootargs: string;
  onConsole: (byte: number) => void;
  /** Provide a console input byte, or -1 if none (for the UART RX + SBI getchar). */
  getchar?: () => number;
  /** mtime increment per executed instruction (advances guest time). */
  ticksPerInsn?: bigint;
}

export interface LinuxMachine {
  hart: Hart;
  bus: Bus;
  uart: Uart16550;
  /** Run up to `maxInsns` instructions or until halt. Returns progress. */
  run(maxInsns: number): { halted: boolean; haltCode: number; insns: number };
  feedStdin(byte: number): void;
  readonly halted: boolean;
}

export function bootLinux(opts: LinuxBootOptions): LinuxMachine {
  const memBytes = opts.memMiB * 1024 * 1024;
  const memSize = BigInt(memBytes);
  const ticks = opts.ticksPerInsn ?? 1n;

  let halted = false;
  let haltCode = 0;
  const rxQueue: number[] = [];
  const getchar = (): number => (rxQueue.length ? rxQueue.shift()! : opts.getchar ? opts.getchar() : -1);

  const uart = new Uart16550((b) => opts.onConsole(b));
  const clint = new Clint();
  const plic = new Plic();
  const test = new TestDevice((c) => {
    halted = true;
    haltCode = c;
  });
  const bus = new Bus(memBytes, { uart, clint, plic, test });
  const hart = new Hart(bus, clint, plic);

  // Place initramfs + DTB high in RAM (below the top), kernel low.
  const initrd = opts.initramfs ?? new Uint8Array(0);
  const dtbAddr = DRAM_BASE + memSize - 0x100000n; // 1 MiB from the top
  const initrdStart = DRAM_BASE + memSize - 0x4000000n; // 64 MiB from the top
  const initrdEnd = initrdStart + BigInt(initrd.length);

  // Load the kernel image.
  bus.loadBlob(KERNEL_LOAD, opts.kernelImage);
  if (initrd.length) bus.loadBlob(initrdStart, initrd);
  const dtb = buildDtb({ memBase: DRAM_BASE, memSize, bootargs: opts.bootargs, initrdStart, initrdEnd });
  bus.loadBlob(dtbAddr, dtb);

  // Firmware → kernel handoff: S-mode entry, a0=hartid, a1=DTB.
  hart.priv = PRIV_S;
  hart.pc = KERNEL_LOAD;
  hart.setReg(10, 0n);
  hart.setReg(11, dtbAddr);
  hart.medeleg = MEDELEG;
  hart.mideleg = MIDELEG;

  // SBI firmware (intercepts ecall-from-S).
  let sbiTimecmp = (1n << 64n) - 1n;
  let timerArmed = false;
  hart.sbiHandler = createSbi({
    putchar: (b) => opts.onConsole(b),
    getchar,
    setTimer: (t) => {
      sbiTimecmp = t;
      timerArmed = true;
      hart.softStip = false; // set_timer clears the pending S-timer
    },
    sendIpi: () => {
      hart.softSsip = true;
    },
    shutdown: () => {
      halted = true;
    },
    readPhys: (addr, len) => {
      const out = new Uint8Array(len);
      for (let i = 0; i < len; i++) out[i] = Number(bus.load(addr + BigInt(i), 1));
      return out;
    },
    writePhys: (addr, bytes) => {
      for (let i = 0; i < bytes.length; i++) bus.store(addr + BigInt(i), 1, BigInt(bytes[i]));
    },
  });

  return {
    hart,
    bus,
    uart,
    get halted() {
      return halted;
    },
    feedStdin: (b) => rxQueue.push(b & 0xff),
    run(maxInsns: number) {
      let n = 0;
      while (!halted && n < maxInsns) {
        clint.tick(ticks);
        if (timerArmed && clint.time >= sbiTimecmp) hart.softStip = true;
        // Feed any queued console input into the UART RX FIFO.
        if (rxQueue.length) uart.pushRx(rxQueue.shift()!);
        plic.setPending(UART_IRQ, uart.irqPending());
        hart.step();
        n++;
      }
      return { halted, haltCode, insns: n };
    },
  };
}
