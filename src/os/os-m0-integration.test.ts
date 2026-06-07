/**
 * FoundryOS M0 — the end-to-end "glue proven" gate.
 * =================================================
 *
 * Boots the FoundryOS **stub backend** (the throwaway oracle) in a REAL worker via
 * `FoundryOsEngine.boot`, driving the full M0 data path:
 *   host → worker → SAB block-channel → BlockDevice (base + COW overlay) → console,
 * plus console input (stdin), the ready signal, a clean halt, overlay persistence
 * across a reboot, and fault surfacing.
 *
 * A green run means the integration is correct BEFORE the clean-room RV64 CPU
 * exists — so the real machine (M1) drops into the same seam unchanged. Mirrors the
 * engine-worker test pattern: esbuild-bundle the worker entry → run it inline.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { FoundryOsEngine } from "@/sdk/foundry-os-engine";
import { MemoryOsSnapshotStore } from "@/os/snapshot";
import { OS_SECTOR_SIZE } from "@/os/os-engine";
import { createInlineWorker } from "@/threading/inline-worker";
import type { EngineWorkerFactory } from "@/threading/process-manager";
import { waitFor } from "@/testing/wait-for";

let osWorkerSrc = "";
beforeAll(() => {
  const entry = fileURLToPath(new URL("./os-worker.ts", import.meta.url));
  osWorkerSrc = buildSync({
    entryPoints: [entry],
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "es2022",
    write: false,
  }).outputFiles[0].text;
});

const factory = (): EngineWorkerFactory => () => createInlineWorker(osWorkerSrc);

// An 8-sector base image; sector 0 byte0 = 42, the counter sector (7) starts at 0.
function baseImage(): Uint8Array {
  const buf = new Uint8Array(8 * OS_SECTOR_SIZE);
  buf[0] = 42;
  return buf;
}

// Accumulate console output as a string (streaming decoder for multibyte safety).
function collector(): { text: () => string; onChunk: (c: Uint8Array) => void } {
  const dec = new TextDecoder();
  let acc = "";
  return { text: () => acc, onChunk: (c) => (acc += dec.decode(c, { stream: true })) };
}

describe("FoundryOS M0 — glue proven against the stub oracle", () => {
  it("boots, reads/writes the disk over SAB, streams console, echoes stdin, halts", async () => {
    const out = collector();
    let readyFired = false;
    let exitCode: number | null = null;

    const os = await FoundryOsEngine.boot({
      backend: "stub",
      memMiB: 64,
      devices: [{ type: "block", name: "root", base: baseImage() }],
      osWorkerFactory: factory(),
    });
    os.onStdout(out.onChunk);
    os.onReady(() => (readyFired = true));
    os.onExit((code) => (exitCode = code));

    // Boot output proves: base read (sec0), COW write+read-back (counter), and
    // multi-sector read sizing — all over the synchronous block channel.
    await waitFor(() => out.text().includes("login: "), { message: `no login prompt; got:\n${out.text()}` });
    expect(out.text()).toContain("sec0=42");
    expect(out.text()).toContain("counter=0");
    expect(out.text()).toContain("counter-now=1");
    expect(out.text()).toContain("read16=8192");
    expect(readyFired).toBe(true);

    // stdin → console echo (UART RX path).
    os.writeStdin("hello\n");
    await waitFor(() => out.text().includes("echo:hello"));

    // Clean halt via stdin.
    os.writeStdin("halt\n");
    await waitFor(() => exitCode !== null);
    expect(exitCode).toBe(0);
    expect(os.exitCode).toBe(0);
  });

  it("persists the COW overlay across a reboot (same persistKey)", async () => {
    const store = new MemoryOsSnapshotStore();
    const key = "proj";

    // Boot 1: counter starts at 0, becomes 1; snapshot persists the overlay.
    const out1 = collector();
    const os1 = await FoundryOsEngine.boot({
      backend: "stub",
      devices: [{ type: "block", name: "root", base: baseImage() }],
      persistKey: key,
      snapshotStore: store,
      osWorkerFactory: factory(),
    });
    os1.onStdout(out1.onChunk);
    await waitFor(() => out1.text().includes("counter-now=1"));
    await os1.snapshot(); // persist overlay (sector 7 = 1)
    os1.kill();

    // Boot 2 with the same key/store: the overlay is restored, so the counter
    // is already 1 (proves persistence, not a fresh base read).
    const out2 = collector();
    const os2 = await FoundryOsEngine.boot({
      backend: "stub",
      devices: [{ type: "block", name: "root", base: baseImage() }],
      persistKey: key,
      snapshotStore: store,
      osWorkerFactory: factory(),
    });
    os2.onStdout(out2.onChunk);
    await waitFor(() => out2.text().includes("counter-now="));
    expect(out2.text()).toContain("counter=1");
    expect(out2.text()).toContain("counter-now=2");
    os2.kill();
  });

  it("surfaces a fault (and exits) for an unknown backend", async () => {
    let fault: { kind: string; detail: string } | null = null;
    let exitCode: number | null = null;

    const os = await FoundryOsEngine.boot({
      backend: "does-not-exist",
      devices: [{ type: "block", name: "root", base: new Uint8Array(OS_SECTOR_SIZE) }],
      osWorkerFactory: factory(),
    });
    os.onError((f) => (fault = f));
    os.onExit((code) => (exitCode = code));

    await waitFor(() => fault !== null, { message: "no fault surfaced for unknown backend" });
    expect(fault!.kind).toBe("core-panic");
    expect(fault!.detail).toMatch(/unknown backend/);
    await waitFor(() => exitCode !== null);
    expect(exitCode).toBe(1);
  });
});
