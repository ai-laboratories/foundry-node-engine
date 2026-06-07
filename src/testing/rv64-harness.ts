/**
 * rv64-harness — build a hart+bus+devices for direct ISA tests (TEST-ONLY).
 * Loads a program at DRAM_BASE, captures UART output, and exposes step helpers.
 */
import { Bus } from "../os/machines/rv64/bus";
import { Hart } from "../os/machines/rv64/cpu";
import { Uart16550 } from "../os/machines/rv64/devices/uart";
import { Clint } from "../os/machines/rv64/devices/clint";
import { Plic } from "../os/machines/rv64/devices/plic";
import { TestDevice } from "../os/machines/rv64/devices/testdev";
import { DRAM_BASE } from "../os/machines/rv64/types";
import { assemble } from "./rv64-asm";

const UART_IRQ = 10;

export function makeHart(opts: { memMiB?: number } = {}) {
  const out: number[] = [];
  let halted = false;
  let haltCode = 0;
  const uart = new Uart16550((b) => out.push(b));
  const clint = new Clint();
  const plic = new Plic();
  const test = new TestDevice((c) => {
    halted = true;
    haltCode = c;
  });
  const bus = new Bus((opts.memMiB ?? 1) * 1024 * 1024, { uart, clint, plic, test });
  const hart = new Hart(bus, clint, plic);
  hart.pc = DRAM_BASE;

  return {
    hart,
    bus,
    uart,
    clint,
    plic,
    DRAM_BASE,
    load(words: Array<number | number[]>): void {
      bus.loadBlob(DRAM_BASE, assemble(words));
      hart.pc = DRAM_BASE;
    },
    loadBytes(b: Uint8Array): void {
      bus.loadBlob(DRAM_BASE, b);
      hart.pc = DRAM_BASE;
    },
    /** Step `n` instructions (no clock tick — for pure ISA tests). */
    step(n = 1): void {
      for (let i = 0; i < n; i++) hart.step();
    },
    /** Step `n` instructions WITH clock tick + PLIC poll (interrupt tests). */
    tickStep(n = 1): void {
      for (let i = 0; i < n; i++) {
        plic.setPending(UART_IRQ, uart.irqPending());
        clint.tick(1n);
        hart.step();
      }
    },
    runUntilHalt(max = 200_000): { halted: boolean; haltCode: number; steps: number } {
      let i = 0;
      while (!halted && i < max) {
        plic.setPending(UART_IRQ, uart.irqPending());
        clint.tick(1n);
        hart.step();
        i++;
      }
      return { halted, haltCode, steps: i };
    },
    reg(i: number): bigint {
      return hart.reg(i);
    },
    get output(): number[] {
      return out;
    },
    get outputText(): string {
      return new TextDecoder().decode(Uint8Array.from(out));
    },
    get halted(): boolean {
      return halted;
    },
    get haltCode(): number {
      return haltCode;
    },
  };
}
