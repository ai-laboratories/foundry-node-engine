/**
 * FoundryOS M1 — the "HELLO over UART" gate.
 * ==========================================
 *
 * The capstone for M1: a real RV64 bare-metal program, loaded from the disk into
 * guest RAM by the `rv64` backend, executes on the clean-room CPU and prints
 * "HELLO\n" to the UART → the host console → (would-be) xterm, then halts via the
 * SiFive test finisher. Run end-to-end through `FoundryOsEngine.boot` in a REAL
 * worker — so it also exercises the M0 plumbing (block channel, console, lifecycle)
 * driving the M1 core. This is our own version of CheerpOS's "raw binary printed to
 * the terminal" proof — but ours.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { FoundryOsEngine } from "@/sdk/foundry-os-engine";
import { createInlineWorker } from "@/threading/inline-worker";
import type { EngineWorkerFactory } from "@/threading/process-manager";
import { waitFor } from "@/testing/wait-for";
import { asm, assemble, X } from "@/testing/rv64-asm";

const { zero, t0, t1, t2, t3 } = X;

let osWorkerSrc = "";
beforeAll(() => {
  const entry = fileURLToPath(new URL("../../os-worker.ts", import.meta.url));
  osWorkerSrc = buildSync({ entryPoints: [entry], bundle: true, format: "cjs", platform: "node", target: "es2022", write: false }).outputFiles[0].text;
});
const factory = (): EngineWorkerFactory => () => createInlineWorker(osWorkerSrc);

// A bare-metal RV64 program: write "HELLO\n" to the UART THR (0x1000_0000), then
// store 0x5555 to the SiFive test finisher (0x10_0000) to halt(0).
function helloProgram(): Uint8Array {
  const msg = "HELLO\n";
  const writes: Array<number | number[]> = [];
  for (const ch of msg) writes.push(asm.addi(t1, zero, ch.charCodeAt(0)), asm.sb(t1, t0, 0));
  return assemble([
    asm.lui(t0, 0x10000000), // t0 = UART base
    ...writes,
    asm.lui(t2, 0x00100000), // t2 = test-finisher base
    asm.lui(t3, 0x00005000), // t3 = 0x5000
    asm.addi(t3, t3, 0x555), // t3 = 0x5555 (pass)
    asm.sw(t3, t2, 0), // halt(0)
  ]);
}

function collector() {
  const dec = new TextDecoder();
  let acc = "";
  return { text: () => acc, onChunk: (c: Uint8Array) => (acc += dec.decode(c, { stream: true })) };
}

describe("FoundryOS M1 — clean-room RV64 boots and prints over the UART", () => {
  it("prints HELLO and halts(0) through the real worker", async () => {
    const prog = helloProgram();
    const out = collector();
    let exitCode: number | null = null;
    let fault: { kind: string; detail: string } | null = null;

    const os = await FoundryOsEngine.boot({
      backend: "rv64",
      memMiB: 8,
      devices: [{ type: "block", name: "root", base: prog }],
      loadSectors: Math.ceil(prog.length / 512),
      osWorkerFactory: factory(),
    });
    os.onStdout(out.onChunk);
    os.onError((f) => (fault = f));
    os.onExit((code) => (exitCode = code));

    await waitFor(() => out.text().includes("HELLO"), { message: `no HELLO; got ${JSON.stringify(out.text())}` });
    expect(out.text()).toBe("HELLO\n");

    await waitFor(() => exitCode !== null, { message: "program did not halt" });
    expect(exitCode).toBe(0);
    expect(fault).toBeNull();
  });
});
