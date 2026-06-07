/**
 * FoundryOS M3 — boot stock Linux via the FoundryOsEngine WORKER path (rv64-wasm).
 * ================================================================================
 *
 * Proves the OS runs *inside the FNE worker* (M0 plumbing): `FoundryOsEngine.boot`
 * → `OsVmHost` → `os-worker` → `createWasmMachine` → the WASM core boots a stock
 * riscv64 Linux + BusyBox to a shell, with the console bridged through `onStdout`
 * (the same stream `bindTerminal` feeds to xterm).
 *
 * Gated on the (gitignored, 22 MB) stock kernel image being present in
 * `test-images/`: it RUNS locally when you've downloaded the image, and SKIPS in CI
 * (and anywhere the image is absent) so the default suite stays fast + self-contained.
 * Reproduce the image: see docs/os-engine-M2.md §7.
 */
import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { FoundryOsEngine } from "@/sdk/foundry-os-engine";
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

describe("FoundryOS M3 — stock Linux boots through the FoundryOsEngine worker (rv64-wasm)", () => {
  if (!hasImage) {
    it.skip("boots to a BusyBox shell (skipped — no test-images/KernelImage; see docs/os-engine-M2.md §7)", () => {});
    return;
  }

  it(
    "boots to a BusyBox shell, console bridged through onStdout",
    async () => {
      const wasm = new Uint8Array(fs.readFileSync(wasmPath));
      const kernel = new Uint8Array(fs.readFileSync(kernelPath));
      const initramfs = new Uint8Array(fs.readFileSync(initrdPath));
      let con = "";
      let ready = false;
      const dec = new TextDecoder();

      const os = await FoundryOsEngine.boot({
        backend: "rv64-wasm",
        memMiB: 256,
        coreWasm: wasm,
        kernelImage: kernel,
        initramfs,
        bootArgs: "earlycon=uart8250,mmio,0x10000000 console=ttyS0 nosoftlockup nowatchdog",
        osWorkerFactory: () => createInlineWorker(osWorkerSrc),
      });
      os.onReady(() => (ready = true));
      os.onStdout((c) => (con += dec.decode(c, { stream: true })));

      await waitFor(() => /~ #/.test(con), { timeout: 90_000, interval: 200, message: `no shell prompt; tail:\n${con.slice(-400)}` });
      expect(ready).toBe(true);
      expect(con).toContain("Run /init as init process");
      expect(con).toMatch(/Linux RISC-V 64/);

      // Networking (M4): virtio-net + the slirp NAT give the guest a DHCP lease.
      const mark = con.length;
      os.writeStdin("ifconfig eth0\n");
      await waitFor(() => /10\.0\.2\.15/.test(con.slice(mark)), { timeout: 20_000, interval: 200, message: `no DHCP IP; tail:\n${con.slice(-400)}` });
      expect(con.slice(mark)).toMatch(/inet addr:10\.0\.2\.15/);
      os.kill();
    },
    100_000,
  );
});
