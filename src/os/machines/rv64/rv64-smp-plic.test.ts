/**
 * M5c.4 — PLIC per-hart contexts.
 * ===============================
 *
 * SMP needs a PLIC context per (hart, privilege): QEMU-virt interleaving is
 * `ctx = hart*2 + (S?1:0)`. This drives real PLIC MMIO writes to ctx 1 (hart 0 S-mode)
 * and ctx 3 (hart 1 S-mode) and checks they land in independent per-context registers —
 * i.e. external IRQs can be steered to each hart's own context.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { WasmRv64 } from "@/os/machines/rv64/wasm-cpu";
import { asm, assemble, li, X } from "@/testing/rv64-asm";

const wasmPath = fileURLToPath(new URL("./rv64-core.wasm", import.meta.url));
const hasWasm = fs.existsSync(wasmPath);
const wasm = hasWasm ? new Uint8Array(fs.readFileSync(wasmPath)) : new Uint8Array();

const PLIC = 0xc000000; // PLIC base; ctx threshold @ +0x200000 + ctx*0x1000
const O_PLICTHR = 0xa1100; // shared control block: per-context thresholds (u32[NCTX])

describe.skipIf(!hasWasm)("M5c.4 — PLIC per-hart contexts", () => {
  it("thresholds for different (hart, priv) contexts are independent", () => {
    const core = new WasmRv64(wasm, () => {}, undefined, undefined, 8);
    core.init(8);
    core.setPriv(3); // M-mode, bare → MMIO reaches the PLIC

    // sw 0x11 → ctx 1 threshold (hart 0 S);  sw 0x42 → ctx 3 threshold (hart 1 S)
    const prog = assemble([
      li(X.t0, 0x11), li(X.t1, PLIC + 0x200000 + 1 * 0x1000), asm.sw(X.t0, X.t1, 0),
      li(X.t0, 0x42), li(X.t1, PLIC + 0x200000 + 3 * 0x1000), asm.sw(X.t0, X.t1, 0),
    ]);
    core.loadBlob(0x80000000n, prog);
    core.setPc(0x80000000n);
    core.run(prog.length / 4, 4n);

    const dv = new DataView(core.memory.buffer);
    expect(dv.getUint32(O_PLICTHR + 1 * 4, true)).toBe(0x11); // ctx 1 = hart 0 S
    expect(dv.getUint32(O_PLICTHR + 3 * 4, true)).toBe(0x42); // ctx 3 = hart 1 S
    expect(dv.getUint32(O_PLICTHR + 0 * 4, true)).toBe(0); // ctx 0 = hart 0 M — untouched
    expect(dv.getUint32(O_PLICTHR + 2 * 4, true)).toBe(0); // ctx 2 = hart 1 M — untouched
  });
});
