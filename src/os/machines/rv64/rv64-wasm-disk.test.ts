/**
 * FoundryOS M3 — a virtio-blk PERSISTENT DISK through the worker (rv64-wasm).
 * ==========================================================================
 *
 * Boots Linux with a blank `/dev/vda`, has the guest write a token + `sync`, then
 * asserts (host-side, deterministic) that the write reached the COW overlay and
 * persisted to the store — and that a second boot restores it. The host-side
 * overlay check sidesteps the (slow, readahead-bound) guest read.
 *
 * Gated on the gitignored kernel image; SKIPS in CI. See docs/os-engine-M2.md §7.
 */
import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { FoundryOsEngine } from "@/sdk/foundry-os-engine";
import { MemoryOsSnapshotStore } from "@/os/snapshot";
import { createInlineWorker } from "@/threading/inline-worker";
import { waitFor } from "@/testing/wait-for";

const kernelPath = fileURLToPath(new URL("../../../../test-images/KernelImage", import.meta.url));
const initrdPath = fileURLToPath(new URL("../../../../test-images/initramfs.cpio", import.meta.url));
const wasmPath = fileURLToPath(new URL("./rv64-core.wasm", import.meta.url));
const hasImage = fs.existsSync(kernelPath) && fs.existsSync(initrdPath);

let osWorkerSrc = "";
beforeAll(() => {
  if (!hasImage) return;
  const entry = fileURLToPath(new URL("../../os-worker.ts", import.meta.url));
  osWorkerSrc = buildSync({ entryPoints: [entry], bundle: true, format: "cjs", platform: "node", target: "es2022", write: false }).outputFiles[0].text;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TOKEN = "DISK_PERSIST_M3_OK";

describe("FoundryOS M3 — virtio-blk persistent disk survives a reboot", () => {
  if (!hasImage) {
    it.skip("persists a disk write across reboots (skipped — no test-images/KernelImage)", () => {});
    return;
  }

  it(
    "guest writes to /dev/vda reach the overlay, persist, and restore on reboot",
    async () => {
      const wasm = new Uint8Array(fs.readFileSync(wasmPath));
      const kernel = new Uint8Array(fs.readFileSync(kernelPath));
      const initramfs = new Uint8Array(fs.readFileSync(initrdPath));
      const store = new MemoryOsSnapshotStore();
      const bootOpts = {
        backend: "rv64-wasm" as const,
        memMiB: 256,
        coreWasm: wasm,
        kernelImage: kernel,
        initramfs,
        diskMiB: 16,
        net: false,
        persistKey: "m3-disk-test",
        snapshotStore: store,
        bootArgs: "earlycon=uart8250,mmio,0x10000000 console=ttyS0 nosoftlockup nowatchdog",
        osWorkerFactory: () => createInlineWorker(osWorkerSrc),
      };

      // --- boot 1: write a token to the disk, sync, persist ---
      const os1 = await FoundryOsEngine.boot(bootOpts);
      let con = "";
      const dec = new TextDecoder();
      os1.onStdout((c) => (con += dec.decode(c, { stream: true })));
      await waitFor(() => /~ #/.test(con), { timeout: 90_000, interval: 200, message: "no shell (boot 1)" });

      const cap = con.length;
      os1.writeStdin(`echo ${TOKEN} | dd of=/dev/vda bs=512 count=1 conv=notrunc 2>/dev/null; sync; echo WROTE\n`);
      await waitFor(() => con.slice(cap).includes("WROTE"), { timeout: 30_000, interval: 300, message: "write didn't complete" });
      await sleep(4000); // let the page-cache writeback reach the device overlay

      const snap = await os1.snapshot(); // captures + persists the overlay
      os1.kill();

      // host-side assertion: the token is in the persisted overlay (sector 0)
      const overlay = snap.devices["disk"];
      expect(overlay.sectors.length).toBeGreaterThan(0);
      const sec0 = overlay.sectors.find(([idx]) => idx === 0);
      expect(sec0).toBeDefined();
      const bytes = Buffer.from(sec0![1], "base64");
      expect(new TextDecoder().decode(bytes.subarray(0, TOKEN.length))).toBe(TOKEN);
      expect(await store.get("m3-disk-test")).toBeTruthy();

      // --- boot 2: a fresh machine restores the overlay from the store ---
      const os2 = await FoundryOsEngine.boot(bootOpts);
      let con2 = "";
      os2.onStdout((c) => (con2 += dec.decode(c, { stream: true })));
      await waitFor(() => /~ #/.test(con2), { timeout: 90_000, interval: 200, message: "no shell (boot 2)" });

      const snap2 = await os2.snapshot(); // the restored overlay
      os2.kill();
      const restored = snap2.devices["disk"];
      const r0 = restored.sectors.find(([idx]) => idx === 0);
      expect(r0).toBeDefined();
      expect(new TextDecoder().decode(Buffer.from(r0![1], "base64").subarray(0, TOKEN.length))).toBe(TOKEN);
    },
    180_000,
  );
});
