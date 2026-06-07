/**
 * RV64 devices — UART (16550), CLINT, PLIC, and the SiFive test finisher.
 */
import { describe, it, expect } from "vitest";
import { Uart16550 } from "@/os/machines/rv64/devices/uart";
import { Clint } from "@/os/machines/rv64/devices/clint";
import { Plic } from "@/os/machines/rv64/devices/plic";
import { TestDevice } from "@/os/machines/rv64/devices/testdev";

describe("UART16550", () => {
  it("TX emits bytes; LSR shows THRE; RX is readable via RBR + DR", () => {
    const out: number[] = [];
    const u = new Uart16550((b) => out.push(b));
    u.write(0n, 1, 72n); // THR ← 'H'
    u.write(0n, 1, 105n); // THR ← 'i'
    expect(out).toEqual([72, 105]);
    expect(Number(u.read(5n, 1)) & 0x20).toBe(0x20); // LSR.THRE

    expect(Number(u.read(5n, 1)) & 0x01).toBe(0); // no RX yet
    u.pushRx(65);
    expect(Number(u.read(5n, 1)) & 0x01).toBe(0x01); // LSR.DR
    expect(u.read(0n, 1)).toBe(65n); // RBR pops it
    expect(Number(u.read(5n, 1)) & 0x01).toBe(0); // drained
  });

  it("raises an IRQ for RX only when ERBFI is enabled", () => {
    const u = new Uart16550(() => {});
    u.pushRx(66);
    expect(u.irqPending()).toBe(false); // IER not enabling RX interrupt
    u.write(1n, 1, 0x01n); // IER.ERBFI
    expect(u.irqPending()).toBe(true);
  });
});

describe("CLINT", () => {
  it("mtime advances; timer pending when mtime ≥ mtimecmp", () => {
    const c = new Clint();
    c.write(0x4000n, 8, 100n); // mtimecmp
    expect(c.timerPending()).toBe(false);
    c.tick(100n);
    expect(c.timerPending()).toBe(true);
    expect(c.read(0xbff8n, 8)).toBe(100n); // mtime
  });

  it("msip drives the software interrupt", () => {
    const c = new Clint();
    expect(c.softwarePending()).toBe(false);
    c.write(0n, 4, 1n);
    expect(c.softwarePending()).toBe(true);
  });
});

describe("PLIC", () => {
  it("routes an enabled, above-threshold, pending source; claim/complete cycle", () => {
    const p = new Plic();
    p.write(40n, 4, 2n); // priority[10] = 2
    p.write(0x2000n, 4, BigInt(1 << 10)); // enable source 10
    expect(p.pending(0)).toBe(false); // nothing pending yet
    p.setPending(10, true);
    expect(p.pending(0)).toBe(true);

    expect(p.read(0x200004n, 4)).toBe(10n); // claim → 10, clears pending
    expect(p.pending(0)).toBe(false);
    p.write(0x200004n, 4, 10n); // complete
    p.setPending(10, true); // a fresh assertion fires again
    expect(p.pending(0)).toBe(true);
  });

  it("threshold gates delivery", () => {
    const p = new Plic();
    p.write(40n, 4, 1n); // priority 1
    p.write(0x2000n, 4, BigInt(1 << 10));
    p.write(0x200000n, 4, 5n); // threshold = 5 (> priority)
    p.setPending(10, true);
    expect(p.pending(0)).toBe(false);
  });
});

describe("TestDevice (SiFive finisher)", () => {
  it("0x5555 halts with 0; 0x3333|(code<<16) halts with code", () => {
    let code = -1;
    const t = new TestDevice((c) => (code = c));
    t.write(0n, 4, 0x5555n);
    expect(code).toBe(0);
    t.write(0n, 4, BigInt((7 << 16) | 0x3333));
    expect(code).toBe(7);
  });
});
