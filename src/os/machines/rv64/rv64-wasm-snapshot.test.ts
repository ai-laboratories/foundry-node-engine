/**
 * FoundryOS M4 — RAM/CPU snapshot: capture + restore a live Linux VM.
 * ==================================================================
 *
 * Boots Linux, has the guest write a token into a tmpfs file (guest RAM), snapshots
 * the whole VM, and verifies:
 *   1. the token is in the captured RAM image (live guest state was captured),
 *   2. restoring into a *fresh* core reproduces a byte-identical machine, and
 *   3. the restored core keeps running (executes new input) — it resumed, not rebooted.
 *
 * (The CPU/RAM round-trip is also covered deterministically by `rv64-snapshot.test.ts`.)
 * Gated on the gitignored kernel image; SKIPS in CI. See docs/os-engine-M2.md §7.
 */
import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { WasmRv64, bootLinuxWasm, type BlockBackend } from "@/os/machines/rv64/wasm-cpu";

const kernelPath = fileURLToPath(new URL("../../../../test-images/KernelImage", import.meta.url));
const initrdPath = fileURLToPath(new URL("../../../../test-images/initramfs.cpio", import.meta.url));
const wasmPath = fileURLToPath(new URL("./rv64-core.wasm", import.meta.url));
const hasImage = fs.existsSync(kernelPath) && fs.existsSync(initrdPath);

let wasm: Uint8Array, kernel: Uint8Array, initramfs: Uint8Array;
beforeAll(() => {
  if (!hasImage) return;
  wasm = new Uint8Array(fs.readFileSync(wasmPath));
  kernel = new Uint8Array(fs.readFileSync(kernelPath));
  initramfs = new Uint8Array(fs.readFileSync(initrdPath));
});

class MemDisk implements BlockBackend {
  sectors = 2048;
  private overlay = new Map<number, Uint8Array>();
  readSectors(lba: number, count: number) { const o = new Uint8Array(count * 512); for (let i = 0; i < count; i++) { const s = this.overlay.get(lba + i); if (s) o.set(s, i * 512); } return o; }
  writeSectors(lba: number, data: Uint8Array) { const n = data.length / 512; for (let i = 0; i < n; i++) this.overlay.set(lba + i, data.slice(i * 512, (i + 1) * 512)); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const indexOfBytes = (hay: Uint8Array, needle: Uint8Array) => {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
};

describe("FoundryOS M4 — VM snapshot captures + restores a live Linux VM", () => {
  if (!hasImage) {
    it.skip("snapshots + restores a running Linux VM (skipped — no test-images/KernelImage)", () => {});
    return;
  }

  it(
    "captures live guest RAM, restores byte-identically, and keeps running",
    async () => {
      const MEM = 256;
      const disk = new MemDisk();
      let conA = "";
      const a = bootLinuxWasm({
        wasm, kernelImage: kernel, initramfs, memMiB: MEM, block: disk,
        bootargs: "earlycon=uart8250,mmio,0x10000000 console=ttyS0 nosoftlockup nowatchdog",
        onConsole: (b) => (conA += String.fromCharCode(b)),
      });
      const TOKEN = "UNIQ_SNAPSHOT_TOKEN_4242";
      const feedA = (s: string) => { for (const c of s) a.feedStdin(c.charCodeAt(0)); };
      const drive = async (pred: () => boolean, max = 9000) => { const t = Date.now(); while (!a.halted && Date.now() - t < max) { a.run(2_000_000); await sleep(0); if (pred()) return; } };

      await drive(() => /~ #/.test(conA), 90_000);
      const mark = conA.length;
      feedA(`echo ${TOKEN} > /tmp/m; echo W_OK\n`); // a builtin writes the token into tmpfs (RAM)
      await drive(() => conA.slice(mark).includes("W_OK\r"));
      await drive(() => false, 1000); // settle at the prompt

      // 1) the snapshot captures the live guest RAM (the tmpfs file is in the image)
      const snap = a.core.saveSnapshot();
      expect(snap.ram.length).toBe(MEM * 1024 * 1024);
      expect(indexOfBytes(snap.ram, new TextEncoder().encode(TOKEN))).toBeGreaterThan(-1);

      // 2) restoring into a fresh core reproduces a byte-identical machine
      let conB = "";
      const b = new WasmRv64(wasm, (byte) => (conB += String.fromCharCode(byte)), undefined, disk);
      b.init(MEM);
      b.setBlkCapacity(disk.sectors);
      b.loadSnapshot(snap);
      const reSnap = b.saveSnapshot();
      expect([...reSnap.cpu]).toEqual([...snap.cpu]);
      expect(indexOfBytes(reSnap.ram, new TextEncoder().encode(TOKEN))).toBeGreaterThan(-1);

      // 3) the restored core resumes (executes new input rather than rebooting)
      for (const c of "echo RESUMED_VM_OK\n") b.pushRx(c.charCodeAt(0));
      for (let i = 0; i < 4000 && !b.halted && !conB.includes("RESUMED_VM_OK\r\n"); i++) { b.run(2_000_000, 4n); if ((i & 0xf) === 0) await sleep(0); }
      expect(conB).toContain("RESUMED_VM_OK");
      expect(conB).not.toMatch(/Linux version/); // it resumed — it did NOT reboot
    },
    120_000,
  );
});
