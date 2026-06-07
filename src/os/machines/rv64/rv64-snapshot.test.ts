/**
 * VM snapshot (M4) — the CPU/device + RAM state image round-trips through
 * save/restore into a fresh core. Deterministic; no kernel. The full
 * "resume a running Linux VM" path is the guarded `rv64-wasm-snapshot.test.ts`.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { WasmRv64 } from "@/os/machines/rv64/wasm-cpu";

const wasm = new Uint8Array(fs.readFileSync(fileURLToPath(new URL("./rv64-core.wasm", import.meta.url))));
const DRAM = 0x80000000n;

describe("VM snapshot (CPU + RAM)", () => {
  it("round-trips registers, pc, and guest RAM into a fresh core", () => {
    const a = new WasmRv64(wasm, () => {});
    a.init(8);
    a.setReg(5, 0xdeadbeefn);
    a.setReg(10, 0x123456789abcdefn);
    a.setPc(0x80201234n);
    const marker = new TextEncoder().encode("SNAPSHOT_MARKER_42");
    a.loadBlob(DRAM + 0x1000n, marker);

    const snap = a.saveSnapshot();
    expect(snap.cpu.length).toBeGreaterThan(64 * 8); // X[32]+F[32]+CSRs+devices
    expect(snap.ram.length).toBe(8 * 1024 * 1024);

    // a fresh core starts blank, then resumes exactly
    const b = new WasmRv64(wasm, () => {});
    b.init(8);
    expect(b.getReg(5)).toBe(0n);
    b.loadSnapshot(snap);
    expect(b.getReg(5)).toBe(0xdeadbeefn);
    expect(b.getReg(10)).toBe(0x123456789abcdefn);
    expect(b.getPc()).toBe(0x80201234n);
    expect(new TextDecoder().decode(b.readBlob(DRAM + 0x1000n, marker.length))).toBe("SNAPSHOT_MARKER_42");

    // the restored core re-snapshots to an identical CPU image (state is complete)
    expect([...b.saveSnapshot().cpu]).toEqual([...snap.cpu]);
  });
});
