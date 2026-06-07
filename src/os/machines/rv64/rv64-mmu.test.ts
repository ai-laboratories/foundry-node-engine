/**
 * Sv39 MMU — page-table walk, superpages, A/D bits, and page faults.
 * Exercises `translateSv39` directly against a Bus holding hand-built page tables.
 */
import { describe, it, expect } from "vitest";
import { makeHart } from "@/testing/rv64-harness";
import { translateSv39 } from "@/os/machines/rv64/mmu";
import { Access, Cause, CpuTrap, DRAM_BASE, PRIV_S } from "@/os/machines/rv64/types";

// PTE flag bits.
const V = 1n, R = 2n, W = 4n, X = 8n, A = 64n, D = 128n;
const leaf = (physBase: bigint, perms: bigint): bigint => ((physBase >> 12n) << 10n) | perms | V;
const ptr = (tablePhys: bigint): bigint => ((tablePhys >> 12n) << 10n) | V; // non-leaf

describe("Sv39 translation", () => {
  it("translates a 1 GiB gigapage (level-2 leaf)", () => {
    const h = makeHart({ memMiB: 2 });
    const root = DRAM_BASE + 0x1000n;
    // vaddr 0x4000_0000 → vpn2 = 1; map the 1 GiB page to physical 0x8000_0000.
    h.bus.store(root + 1n * 8n, 8, leaf(0x80000000n, R | W | X));
    const pa = translateSv39(h.bus, root >> 12n, PRIV_S, 0n, 0x40000123n, Access.Read);
    expect(pa).toBe(0x80000123n);
  });

  it("walks a 2 MiB megapage and sets A on read, D on write", () => {
    const h = makeHart({ memMiB: 2 });
    const root = DRAM_BASE + 0x1000n;
    const lvl1 = DRAM_BASE + 0x2000n;
    // vaddr 0x4020_0000 → vpn2=1, vpn1=1; root→lvl1, lvl1[1] = 2 MiB leaf @ 0x8000_0000.
    h.bus.store(root + 1n * 8n, 8, ptr(lvl1));
    h.bus.store(lvl1 + 1n * 8n, 8, leaf(0x80000000n, R | W));
    const pa = translateSv39(h.bus, root >> 12n, PRIV_S, 0n, 0x40200055n, Access.Read);
    expect(pa).toBe(0x80000055n);
    expect(h.bus.load(lvl1 + 1n * 8n, 8) & A).toBe(A); // A set by the read

    translateSv39(h.bus, root >> 12n, PRIV_S, 0n, 0x40200055n, Access.Write);
    expect(h.bus.load(lvl1 + 1n * 8n, 8) & D).toBe(D); // D set by the write
  });

  it("full 3-level walk of a 4 KiB page", () => {
    const h = makeHart({ memMiB: 2 });
    const root = DRAM_BASE + 0x1000n, lvl1 = DRAM_BASE + 0x2000n, lvl0 = DRAM_BASE + 0x3000n;
    // vaddr 0x4020_1000 → vpn2=1, vpn1=1, vpn0=1; leaf maps 4 KiB @ 0x8004_0000.
    h.bus.store(root + 1n * 8n, 8, ptr(lvl1));
    h.bus.store(lvl1 + 1n * 8n, 8, ptr(lvl0));
    h.bus.store(lvl0 + 1n * 8n, 8, leaf(0x80040000n, R | W | X));
    const pa = translateSv39(h.bus, root >> 12n, PRIV_S, 0n, 0x40201abcn, Access.Exec);
    expect(pa).toBe(0x80040abcn);
  });

  it("faults on an unmapped address with the access-matching page-fault cause", () => {
    const h = makeHart({ memMiB: 2 });
    const root = DRAM_BASE + 0x1000n; // empty root table → nothing mapped
    const expectFault = (acc: Access, cause: number) => {
      try {
        translateSv39(h.bus, root >> 12n, PRIV_S, 0n, 0x40000000n, acc);
        throw new Error("expected a page fault");
      } catch (e) {
        expect(e).toBeInstanceOf(CpuTrap);
        expect((e as CpuTrap).cause).toBe(cause);
      }
    };
    expectFault(Access.Read, Cause.LOAD_PAGE_FAULT);
    expectFault(Access.Write, Cause.STORE_PAGE_FAULT);
    expectFault(Access.Exec, Cause.INSN_PAGE_FAULT);
  });

  it("faults a write to a read-only page (store page fault)", () => {
    const h = makeHart({ memMiB: 2 });
    const root = DRAM_BASE + 0x1000n;
    h.bus.store(root + 1n * 8n, 8, leaf(0x80000000n, R)); // read-only gigapage
    expect(() => translateSv39(h.bus, root >> 12n, PRIV_S, 0n, 0x40000000n, Access.Write)).toThrowError(/cause=15/);
  });
});
