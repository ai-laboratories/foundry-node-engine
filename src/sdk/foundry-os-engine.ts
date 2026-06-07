/**
 * FoundryOsEngine — the public facade for the OS-in-a-worker engine.
 * ==================================================================
 *
 * Parallel to `FoundryNodeEngine`, this boots a FoundryOS machine (the M0 "stub"
 * backend today; the clean-room RV64 Linux VM from M1) in a Web Worker and returns
 * an `OsHandle`. It composes the M0 glue: a `BlockDevice` (immutable base + COW
 * overlay), the SAB block-channel + `OsVmHost`, the console fan-out, and overlay
 * persistence via an `OsSnapshotStore`.
 *
 *   const os = await FoundryOsEngine.boot({
 *     devices: [{ type: "block", name: "root", url: "/img/root.img", size }],
 *     persistKey: "my-project",
 *     osWorkerFactory: () => new Worker(new URL("foundry-node-engine/os-worker", import.meta.url)),
 *   });
 *   os.bindTerminal(xterm);
 *
 * Must run in a cross-origin-isolated context (SharedArrayBuffer) — the same
 * requirement as `FoundryNodeEngine.boot()`.
 */

import { BlockDevice, deviceFromSpec } from "../os/block-device";
import { resolveFetch } from "../helpers/fetch";
import { OsVmHost } from "../os/os-vm-host";
import { makeSnapshot, deserializeOverlay, type OsSnapshot, type OsSnapshotStore } from "../os/snapshot";
import type { MachineConfig, OsBootOptions, OsFault, OsHandle, TerminalLike, VmSnapshot } from "../os/os-engine";

const DEFAULT_MEM_MIB = 256;
const DEFAULT_CMDLINE = "console=ttyS0 root=/dev/vda rw";

// Auto-assign a unique locally-administered MAC per external-net VM (L2 forwarding on
// a shared VirtualRouter needs distinct MACs); explicit `opts.mac` overrides this.
let nextExtMac = 1;
const autoMac = (): number[] => {
  const n = nextExtMac++;
  return [0x52, 0x54, 0x00, 0x00, (n >> 8) & 0xff, n & 0xff];
};

export class FoundryOsEngine {
  /** Boot a FoundryOS machine in a worker and return its handle. */
  static async boot(opts: OsBootOptions): Promise<OsHandle> {
    if (!opts.osWorkerFactory) {
      throw new Error("FoundryOsEngine.boot: `osWorkerFactory` is required (creates the OS worker)");
    }
    const spec =
      opts.devices?.[0] ??
      (opts.diskMiB
        ? { type: "block" as const, name: "disk", size: Math.floor(opts.diskMiB * 1024 * 1024) }
        : { type: "block" as const, name: "root", base: new Uint8Array(0) });
    const device = deviceFromSpec(spec, opts.fetchImpl);

    // Restore a persisted overlay before the machine reads the disk.
    const store = opts.snapshotStore;
    const persistKey = opts.persistKey;
    if (persistKey && store) {
      const snap = await store.get(persistKey);
      if (snap) applySnapshot(snap, device);
    }

    const config: MachineConfig = {
      backend: opts.backend ?? "stub",
      memMiB: opts.memMiB ?? DEFAULT_MEM_MIB,
      cmdline: opts.cmdline ?? DEFAULT_CMDLINE,
      loadSectors: opts.loadSectors,
      loadAddr: opts.loadAddr,
      entry: opts.entry,
    };

    // rv64-wasm: resolve the wasm/kernel/initramfs bytes (raw or fetched) and pass
    // them to the worker, which boots a real Linux kernel on the WASM core.
    if (config.backend === "rv64-wasm") {
      config.wasm = await resolveBytes(opts.coreWasm, opts.coreWasmUrl, opts.fetchImpl);
      config.kernelImage = await resolveBytes(opts.kernelImage, opts.kernelUrl, opts.fetchImpl);
      config.initramfs = await resolveBytes(opts.initramfs, opts.initrdUrl, opts.fetchImpl);
      config.bootArgs = opts.bootArgs;
      config.net = opts.net;
      config.netProxy = opts.netProxy;
      config.mac = opts.mac ?? (opts.net === "external" ? autoMac() : undefined);
      config.diskSectors = device.sectorCount; // virtio-blk capacity (0 = diskless)
      config.shareFiles = opts.shareFiles; // virtio-9p host share
      config.vcpus = opts.vcpus; // SMP: ≥2 spawns one worker per hart over a shared memory
      if (!config.wasm) throw new Error("FoundryOsEngine: rv64-wasm needs `coreWasm` or `coreWasmUrl`");
      if (!config.kernelImage) throw new Error("FoundryOsEngine: rv64-wasm needs `kernelImage` or `kernelUrl`");
    }

    const host = new OsVmHost(device, opts.osWorkerFactory, config);
    const handle = new FoundryOsHandle(host, device, store, persistKey);
    host.start();
    return handle;
  }
}

/** Resolve a blob from raw bytes or a URL (for the rv64-wasm kernel boot). */
async function resolveBytes(raw: Uint8Array | undefined, url: string | undefined, fetchImpl?: typeof fetch): Promise<Uint8Array | undefined> {
  if (raw) return raw;
  if (!url) return undefined;
  const f = resolveFetch(fetchImpl);
  const res = await f(url);
  if (!res.ok) throw new Error(`FoundryOsEngine: fetch ${res.status} for ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Load a snapshot's overlay for this device (by name) into the live device. */
function applySnapshot(snap: OsSnapshot, device: BlockDevice): void {
  const overlay = snap.devices[device.name];
  if (overlay) device.loadOverlay(deserializeOverlay(overlay));
}

/** Concrete `OsHandle` over an `OsVmHost` + its `BlockDevice`. */
class FoundryOsHandle implements OsHandle {
  constructor(
    private host: OsVmHost,
    private device: BlockDevice,
    private store: OsSnapshotStore | undefined,
    private persistKey: string | undefined,
  ) {}

  get exitCode(): number | null {
    return this.host.exitCode;
  }

  writeStdin(data: Uint8Array | string): void {
    this.host.writeStdin(data);
  }
  onStdout(cb: (chunk: Uint8Array) => void): () => void {
    return this.host.onStdout(cb);
  }
  onReady(cb: () => void): void {
    this.host.onReady(cb);
  }
  onExit(cb: (code: number) => void): void {
    this.host.onExit(cb);
  }
  onError(cb: (fault: OsFault) => void): () => void {
    return this.host.onError(cb);
  }
  bindTerminal(term: TerminalLike): () => void {
    return this.host.bindTerminal(term);
  }

  /** Capture the current overlay; persist it when `persistKey` + a store are set. */
  async snapshot(): Promise<OsSnapshot> {
    const snap = makeSnapshot(this.device.name, this.device.overlayEntries());
    if (this.persistKey && this.store) await this.store.put(this.persistKey, snap);
    this.device.clearDirty();
    return snap;
  }

  async restore(snap: OsSnapshot): Promise<void> {
    applySnapshot(snap, this.device);
  }

  async reset(): Promise<void> {
    this.device.reset();
    if (this.persistKey && this.store) await this.store.delete(this.persistKey);
  }

  /** Capture the whole VM (CPU + devices + RAM) — resume-not-reboot (M4). */
  snapshotVm(): Promise<VmSnapshot> {
    return this.host.snapshotVm();
  }
  /** Restore a VM snapshot into the running machine. */
  restoreVm(snap: VmSnapshot): Promise<void> {
    return this.host.restoreVm(snap);
  }
  /** External-net: subscribe to the guest's TX Ethernet frames (wire to a router). */
  onNetTx(cb: (frame: Uint8Array) => void): () => void {
    return this.host.onNetTx(cb);
  }
  /** External-net: deliver an inbound Ethernet frame to the guest. */
  pushNetFrame(frame: Uint8Array): void {
    this.host.pushNetFrame(frame);
  }

  /** Terminate the worker. Best-effort persists the overlay first (close-tab). */
  kill(): void {
    if (this.persistKey && this.store && this.device.isDirty) {
      void this.store.put(this.persistKey, makeSnapshot(this.device.name, this.device.overlayEntries()));
    }
    this.host.kill();
  }
}
