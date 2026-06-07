/**
 * os-engine — the backend-agnostic seam for FoundryOS (the OS-in-a-worker engine).
 * ================================================================================
 *
 * FoundryNodeEngine runs Node.js in a worker. **FoundryOS** is the second, parallel
 * runtime category planned in `docs/os-engine-plan.md`: a clean-room WebAssembly
 * machine that boots a real Linux kernel in a Web Worker. This module defines the
 * *types and the backend seam* shared by the host (main thread) and the worker —
 * deliberately free of any concrete CPU/emulator, so the M0 plumbing can be proven
 * end-to-end against a throwaway "stub" backend BEFORE the RV64 core (M1) exists.
 *
 * The seam has three layers:
 *   1. **Machine / MachineHost** — a backend (the stub today, the RV64 CPU later)
 *      runs inside the worker and talks to the outside world ONLY through a
 *      `MachineHost` (block I/O, console, ready/halt/fault). Swapping backends is a
 *      `switch` in `os-worker.ts`; nothing else changes.
 *   2. **Worker wire protocol** — `OsMainToWorker` / `OsWorkerToMain`, mirroring the
 *      engine-worker protocol one runtime-category over.
 *   3. **Public SDK types** — `OsBootOptions` / `OsHandle`, the `FoundryOsEngine`
 *      surface (see `sdk/foundry-os-engine.ts`).
 */

import type { SyncChannelHandle } from "../threading/sync-channel";
import type { EngineWorkerFactory } from "../threading/process-manager";
import type { OsSnapshot, OsSnapshotStore } from "./snapshot";

/** Disk sector size. 512 bytes is the universal virtio-blk / ATA logical sector. */
export const OS_SECTOR_SIZE = 512;

// --- backend seam (runs inside the worker) -------------------------------

/** How a backend (the "machine") reaches the outside world. Every call is the
 *  worker-side facade over a host primitive: block I/O is synchronous (it blocks
 *  on the SAB block-channel, exactly like a real disk), console/ready/halt/fault
 *  post messages to the main thread. */
export interface MachineHost {
  /** Read `count` sectors starting at `lba` — returns `count * OS_SECTOR_SIZE`
   *  bytes. SYNCHRONOUS: blocks the worker on the SAB channel while the main
   *  thread serves the sectors (base image + copy-on-write overlay). */
  readSectors(lba: number, count: number): Uint8Array;
  /** Write whole sectors (data length must be a multiple of OS_SECTOR_SIZE). */
  writeSectors(lba: number, data: Uint8Array): void;
  /** Ask the main side to flush the writable overlay (persistence hint). */
  flushBlocks(): void;
  /** Emit a guest TX Ethernet frame to the main thread (external-net mode). */
  netTx?(frame: Uint8Array): void;
  /** Emit raw console bytes (UART TX) to the host → xterm. */
  writeConsole(bytes: Uint8Array): void;
  /** Signal the machine reached its first console output / login prompt. */
  ready(): void;
  /** The machine halted (power-off / `process.exit`-equivalent) with a code. */
  halt(code: number): void;
  /** Surface an unrecoverable fault instead of dying silently. */
  fault(kind: OsFaultKind, detail: string): void;
  /** The boot configuration this machine was started with. */
  readonly config: MachineConfig;
}

/** Fault categories surfaced to the host's `onError` (the `setJITErrorCallback`
 *  analog from the plan's §10). */
export type OsFaultKind = "cpu-fault" | "core-panic" | "unsupported-insn" | "boot-timeout";

/** What a backend needs to start. Backend-neutral; the stub uses `memMiB`, the
 *  RV64 core (M1+) will additionally consume the kernel/dtb/initrd the host loads
 *  into guest RAM before `boot()`. */
export interface MachineConfig {
  /** Which backend to instantiate: "stub" (M0 oracle) or "rv64" (M1+). */
  backend: string;
  /** Guest RAM size in MiB. */
  memMiB: number;
  /** Kernel command line (forwarded to the guest; unused by the stub). */
  cmdline: string;
  /** rv64/M1 flat-blob boot: sectors to read from the disk as the boot image. */
  loadSectors?: number;
  /** rv64/M1: physical address to load the boot blob at (default DRAM base). */
  loadAddr?: number;
  /** rv64/M1: initial PC (default = loadAddr). */
  entry?: number;
  // --- rv64-wasm kernel boot (M3): bytes loaded directly into WASM linear memory ---
  /** The `rv64-core.wasm` bytes (the AssemblyScript core). */
  wasm?: Uint8Array;
  /** The stock kernel `Image` bytes. */
  kernelImage?: Uint8Array;
  /** The initramfs (cpio) bytes — the rootfs in RAM. */
  initramfs?: Uint8Array;
  /** Kernel bootargs (defaults to an earlycon-on-UART console). */
  bootArgs?: string;
  /**
   * Guest networking: `true`/omitted = an in-worker slirp NAT; `false` = no network;
   * `"external"` = forward frames to the main thread (for a shared `VirtualRouter`).
   */
  net?: boolean | "external";
  /** Same-origin CORS proxy for the NAT's HTTP egress (`${netProxy}${encURL}`). */
  netProxy?: string;
  /** The guest's virtio-net MAC (6 bytes); distinct per VM on a shared router. */
  mac?: number[];
  /** virtio-blk persistent disk capacity in 512-byte sectors (0 = no disk). */
  diskSectors?: number;
  /** virtio-9p host share: files seeded into an in-guest MemoryVolume (mount tag "fnevol"). */
  shareFiles?: Record<string, string>;
  /** SMP (M5c): number of harts/CPUs. Default 1. With ≥2, the DTB declares N cpus and the
   *  host spawns one worker per hart over a shared memory (the kernel brings the secondaries
   *  up via SBI HSM; each parks on `Atomics.wait` until started). */
  vcpus?: number;
  /** SMP: the shared `WebAssembly.Memory` all harts of this VM run over (set by the host). */
  sharedMemory?: WebAssembly.Memory;
}

/** A backend instance, living in the worker. `boot()` runs the init sequence and
 *  returns once the machine yields to the message loop (so stdin can be pumped);
 *  the machine signals completion asynchronously via `host.halt`. */
export interface Machine {
  /** Run the boot sequence. Returns when the machine is idle (awaiting input). */
  boot(): void;
  /** Feed console input (UART RX) — may produce output and/or halt. */
  writeStdin(bytes: Uint8Array): void;
  /** Release any backend resources (called on halt / kill). */
  dispose?(): void;
  /** Capture the full VM state (CPU + devices + RAM) for resume-not-reboot (M4). */
  snapshotVm?(): VmSnapshot;
  /** Restore a VM snapshot into this machine. */
  restoreVm?(snap: VmSnapshot): void;
  /** Deliver an inbound Ethernet frame to the guest (external-net mode). */
  pushNetFrame?(frame: Uint8Array): void;
}

/** A full VM snapshot: serialized CPU/device state + the guest-RAM image. */
export interface VmSnapshot {
  cpu: Uint8Array;
  ram: Uint8Array;
}

/** Builds a backend over a host. Selected by name inside the worker. */
export type MachineFactory = (host: MachineHost, config: MachineConfig) => Machine;

// --- worker wire protocol ------------------------------------------------

/** First message to a fresh OS worker (`{ __fpInit }`): the SAB block-channel it
 *  serves synchronous disk reads/writes over. */
export interface OsWorkerInit {
  blockChannel: SyncChannelHandle;
}

/** main → worker. */
export type OsMainToWorker =
  | { type: "start"; config: MachineConfig; sharedMemory?: WebAssembly.Memory } // boot hart 0 (SMP: over a shared memory)
  | { type: "start-secondary"; config: MachineConfig; sharedMemory: WebAssembly.Memory; hartId: number } // SMP secondary hart
  | { type: "stdin"; data: Uint8Array }
  | { type: "snapshot-request"; id: number } // capture a VM snapshot
  | { type: "restore"; id: number; snapshot: VmSnapshot } // restore one
  | { type: "net-rx"; frame: Uint8Array }; // inbound Ethernet frame (external-net)

/** worker → main. */
export type OsWorkerToMain =
  | { type: "worker-ready" } // realm up, awaiting `start`
  | { type: "os-ready" } // machine reached first console / login
  | { type: "console"; data: Uint8Array } // UART TX bytes
  | { type: "exit"; code: number }
  | { type: "fault"; kind: OsFaultKind; detail: string }
  | { type: "snapshot-response"; id: number; snapshot: VmSnapshot }
  | { type: "restore-done"; id: number }
  | { type: "net-tx"; frame: Uint8Array }; // guest TX Ethernet frame (external-net)

// --- public SDK types ----------------------------------------------------

/** A declarative block device (CheerpX-inspired `devices` shape). One of `base`
 *  (in-memory image, e.g. tests) or `url` (byte-range-served image) supplies the
 *  immutable base; every device gets an automatic copy-on-write overlay. */
export interface OsBlockDeviceSpec {
  type: "block";
  name: string;
  /** Byte-range-served base image URL. */
  url?: string;
  /** In-memory base image (tests / small images). */
  base?: Uint8Array;
  /** Base image byte length (required with `url`; inferred from `base`). */
  size?: number;
}

/** A declarative mount-table entry (consumed by the guest at M1+; carried now so
 *  the API shape is stable). */
export interface OsMountSpec {
  type: "ext4" | "ext2" | "squashfs" | "9p" | "devtmpfs";
  dev: string;
  path: string;
}

/** A terminal-like sink/source (xterm satisfies this) for `bindTerminal`. */
export interface TerminalLike {
  write(data: string | Uint8Array): void;
  onData(cb: (data: string) => void): void;
}

/** A surfaced fault (the `onError` payload). */
export interface OsFault {
  kind: OsFaultKind;
  detail: string;
}

/** `FoundryOsEngine.boot()` options. At M0 the only working `backend` is "stub";
 *  kernel/dtb/initrd are accepted now (forward-looking) but used from M1. */
export interface OsBootOptions {
  /** Backend to run: "stub" (default, M0 oracle) or "rv64" (M1+). */
  backend?: string;
  /** Uncompressed kernel `Image` URL (M1+). */
  kernelUrl?: string;
  /** Prebuilt device-tree blob URL (M1+). */
  dtbUrl?: string;
  /** initramfs URL (M1+). */
  initrdUrl?: string;
  /** Declarative disks. The first device is the root disk at M0. */
  devices?: OsBlockDeviceSpec[];
  /** Declarative mount table (M1+). */
  mounts?: OsMountSpec[];
  /** Guest RAM in MiB (default 256). */
  memMiB?: number;
  /** SMP: number of vCPUs/harts (default 1). ≥2 boots the guest as an N-CPU SMP machine,
   *  one Web Worker per hart over a shared memory (true parallelism). */
  vcpus?: number;
  /** Kernel command line. */
  cmdline?: string;
  /** IndexedDB overlay namespace; omit for an ephemeral disk. */
  persistKey?: string;
  /** Where overlays persist (required for `persistKey` to do anything). */
  snapshotStore?: OsSnapshotStore;
  /** Override the `rv64-core.wasm` location (M1+). */
  coreWasmUrl?: string;
  // --- rv64-wasm kernel boot (M3): pass bytes directly (or via the *Url fields) ---
  /** The `rv64-core.wasm` bytes (else fetched from `coreWasmUrl`). */
  coreWasm?: Uint8Array;
  /** The stock kernel `Image` bytes (else fetched from `kernelUrl`). */
  kernelImage?: Uint8Array;
  /** The initramfs (cpio) bytes (else fetched from `initrdUrl`). */
  initramfs?: Uint8Array;
  /** Kernel bootargs for the `rv64-wasm` boot. */
  bootArgs?: string;
  /** Guest networking: `true`/omitted = in-worker NAT, `false` = off, `"external"` =
   *  forward frames to the main thread (wire `onNetTx`/`pushNetFrame` to a router). */
  net?: boolean | "external";
  /** Same-origin CORS proxy for the NAT's HTTP egress (`${netProxy}${encURL}`). */
  netProxy?: string;
  /** The guest's virtio-net MAC (6 bytes). For `net:"external"` with several VMs on
   *  one switch, give each a distinct MAC (auto-assigned if omitted). */
  mac?: number[];
  /**
   * A blank virtio-blk **persistent disk** of this many MiB (M3). The guest sees
   * `/dev/vda`; writes go to a COW overlay persisted to IndexedDB under `persistKey`
   * and restored on the next boot. Omit for a diskless (initramfs-only) boot.
   */
  diskMiB?: number;
  /**
   * virtio-9p **host share** (M4): files mounted into the guest from an in-VM
   * `MemoryVolume`. In the guest: `mount -t 9p -o trans=virtio,version=9p2000.L
   * fnevol /mnt`. Bidirectional — the guest's writes update the volume.
   */
  shareFiles?: Record<string, string>;
  /** rv64/M1 flat-blob boot: sectors to read from the disk as the boot image. */
  loadSectors?: number;
  /** rv64/M1: physical address to load the boot blob at (default DRAM base). */
  loadAddr?: number;
  /** rv64/M1: initial PC (default = loadAddr). */
  entry?: number;
  /** Creates the OS worker (bundler `new Worker(new URL('./os-worker', …))` in
   *  production; an esbuild-bundled inline worker in tests). REQUIRED, mirroring
   *  FNE's `engineWorkerFactory`. */
  osWorkerFactory: EngineWorkerFactory;
  /** Transport for byte-range base-image fetches (defaults to global `fetch`). */
  fetchImpl?: typeof fetch;
}

/** The running-OS handle returned by `FoundryOsEngine.boot()`. */
export interface OsHandle {
  /** Feed console input (UART RX). */
  writeStdin(data: Uint8Array | string): void;
  /** Subscribe to console output (UART TX). Returns an unsubscribe fn. */
  onStdout(cb: (chunk: Uint8Array) => void): () => void;
  /** Fires once the machine reaches its first console output / login. */
  onReady(cb: () => void): void;
  /** Fires when the machine halts, with the exit code. */
  onExit(cb: (code: number) => void): void;
  /** Surface CPU faults / panics / unsupported-insn / boot-timeout. */
  onError(cb: (fault: OsFault) => void): () => void;
  /** Convenience xterm binding (the `setConsole` analog); raw `onStdout` /
   *  `writeStdin` remain for full control (the `setCustomConsole` analog). */
  bindTerminal(term: TerminalLike): () => void;
  /** Capture the current writable overlay (and persist it if `persistKey` set). */
  snapshot(): Promise<OsSnapshot>;
  /** Load a previously-captured overlay into the live device. */
  restore(snap: OsSnapshot): Promise<void>;
  /** Discard the overlay (revert the disk to its immutable base). */
  reset(): Promise<void>;
  /** Capture the whole VM (CPU + devices + RAM) for resume-not-reboot (M4). */
  snapshotVm(): Promise<VmSnapshot>;
  /** Restore a VM snapshot (from `snapshotVm`) into the running machine. */
  restoreVm(snap: VmSnapshot): Promise<void>;
  /** External-net (`net:"external"`): a guest TX Ethernet frame → wire to a router. */
  onNetTx(cb: (frame: Uint8Array) => void): () => void;
  /** External-net: deliver an inbound Ethernet frame to the guest (from a router). */
  pushNetFrame(frame: Uint8Array): void;
  /** Terminate the worker (flushes the overlay to `snapshotStore` if set). */
  kill(): void;
  /** The halt code, or null while still running. */
  readonly exitCode: number | null;
}
