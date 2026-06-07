/**
 * rv64/machine — the FoundryOS "rv64" backend (the real CPU, M1).
 * ===============================================================
 *
 * Wires the clean-room hart + bus + devices into a `Machine` that plugs into the
 * SAME seam the M0 stub used. On `boot()` it loads a flat boot blob from the disk
 * (via the M0 block channel) into DRAM, sets the PC, and runs the hart; UART TX →
 * the host console, the SiFive test-finisher → a clean halt, host keystrokes →
 * UART RX. This is M1's capstone path: a real RV64 program prints over the UART.
 *
 * (The M2 boot protocol — kernel `Image` + DTB + initrd, S-mode entry — replaces
 * the flat-blob loader; everything else here is reused.)
 */

import type { Machine, MachineHost, MachineConfig } from "../../os-engine";
import { OS_SECTOR_SIZE } from "../../os-engine";
import { DRAM_BASE } from "./types";
import { Bus } from "./bus";
import { Hart } from "./cpu";
import { Uart16550 } from "./devices/uart";
import { Clint } from "./devices/clint";
import { Plic } from "./devices/plic";
import { TestDevice } from "./devices/testdev";

const UART_IRQ = 10; // QEMU `virt` UART0 PLIC source
const DEFAULT_MEM_MIB = 64; // M1 bare-metal needs little; M2 sizes up for a kernel
const QUANTUM = 100_000; // instructions per run-loop slice before yielding
const INSN_CAP = 50_000_000; // safety net: a non-halting bare-metal program

export function createRv64Machine(host: MachineHost, config: MachineConfig): Machine {
  const memBytes = (config.memMiB || DEFAULT_MEM_MIB) * 1024 * 1024;

  let halted = false;
  let haltCode = 0;
  let stopped = false;
  let faulted = false;

  const uart = new Uart16550((b) => host.writeConsole(Uint8Array.of(b)));
  const clint = new Clint();
  const plic = new Plic();
  const test = new TestDevice((code) => {
    halted = true;
    haltCode = code;
  });
  const bus = new Bus(memBytes, { uart, clint, plic, test });
  const hart = new Hart(bus, clint, plic);

  async function run(): Promise<void> {
    let count = 0;
    try {
      while (!stopped && !halted) {
        for (let k = 0; k < QUANTUM && !halted && !stopped; k++) {
          plic.setPending(UART_IRQ, uart.irqPending());
          clint.tick(1n);
          hart.step();
          if (++count >= INSN_CAP) {
            faulted = true;
            host.fault("core-panic", "rv64: instruction budget exceeded (program did not halt)");
            host.halt(1);
            return;
          }
        }
        if (halted || stopped) break;
        await new Promise<void>((r) => setTimeout(r, 0)); // yield to the message loop
      }
    } catch (e) {
      faulted = true;
      host.fault("core-panic", String((e as Error)?.stack ?? e));
      host.halt(1);
      return;
    }
    if (halted && !faulted) host.halt(haltCode);
  }

  return {
    boot(): void {
      const loadSectors = config.loadSectors ?? 1;
      const loadAddr = config.loadAddr !== undefined ? BigInt(config.loadAddr) : DRAM_BASE;
      const entry = config.entry !== undefined ? BigInt(config.entry) : loadAddr;
      const blob = host.readSectors(0, loadSectors); // boot blob from the disk
      try {
        bus.loadBlob(loadAddr, blob);
      } catch (e) {
        host.fault("core-panic", String((e as Error)?.message ?? e));
        host.halt(1);
        return;
      }
      hart.pc = entry;
      host.ready();
      void run();
    },

    writeStdin(bytes: Uint8Array): void {
      for (const b of bytes) uart.pushRx(b);
    },

    dispose(): void {
      stopped = true;
    },
  };
}

/** Sectors needed to hold `byteLength` bytes (helper for callers building images). */
export function sectorsFor(byteLength: number): number {
  return Math.max(1, Math.ceil(byteLength / OS_SECTOR_SIZE));
}
