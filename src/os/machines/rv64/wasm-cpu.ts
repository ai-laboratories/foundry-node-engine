/**
 * wasm-cpu — load + drive the AssemblyScript RV64 core (rv64-core.wasm).
 * ======================================================================
 *
 * The clean-room machine compiled to WebAssembly (native `i64`, guest RAM in
 * linear memory) — ~17× faster than the BigInt TS interpreter (≈28 MIPS vs ≈1.6),
 * which boots stock riscv64 Linux + busybox to a shell in ~10 s. Only `consoleOut`
 * crosses back to JS; everything else (CPU + Sv39 MMU + FPU + CSRs + traps + SBI +
 * UART + PLIC) runs in the module. Environment-agnostic: the caller supplies the
 * `.wasm` bytes (Node reads the file, the browser fetches the asset).
 *
 * The TS `boot.ts` (BigInt) stays as the readable reference + the unit-test target;
 * this is the production-speed path.
 */

import { buildDtb } from "./dtb";
import { Slirp } from "./net-slirp";
import { P9Server } from "./p9-server";
import { MemoryVolume } from "../../../memory-volume";
import type { Machine, MachineHost, MachineConfig, VmSnapshot } from "../../os-engine";
export type { VmSnapshot } from "../../os-engine";

const KERNEL_LOAD = 0x80200000n;
const MEDELEG = 0xb1ffn;
const MIDELEG = 0x222n;

// --- M5: shared WASM memory ----------------------------------------------
// The core now imports a SHARED linear memory (a SharedArrayBuffer) so the same
// guest RAM can back several hart threads (SMP). `RAM_BASE` (0x100000) precedes the
// guest DRAM in linear memory; the memory is sized exactly to `memMiB` (no grow —
// the asm `init()` grow becomes a no-op), keeping physical use proportional to RAM.
const WASM_PAGE = 65536;
const RAM_BASE_BYTES = 0x100000;
/** Linear-memory pages needed to hold the control region + `memMiB` of guest RAM. */
export const pagesForMem = (memMiB: number): number => Math.ceil((RAM_BASE_BYTES + memMiB * 1024 * 1024) / WASM_PAGE);
/** Build the shared memory backing a VM's guest RAM (one per VM, shared by its harts). */
export const makeSharedMemory = (memMiB: number): WebAssembly.Memory =>
  new WebAssembly.Memory({ initial: pagesForMem(memMiB), maximum: pagesForMem(memMiB), shared: true });

interface CoreExports {
  memory: WebAssembly.Memory;
  init(memMiB: number): void;
  initHart(hartId: number, memMiB: number): void;
  wakeHart(): void;
  hartStatus(): number;
  hsmStatusOffset(): number;
  setReg(i: number, v: bigint): void;
  getReg(i: number): bigint;
  setPc(v: bigint): void;
  getPc(): bigint;
  setPriv(p: number): void;
  setMedeleg(v: bigint): void;
  setMideleg(v: bigint): void;
  pushRx(b: number): void;
  getMtime(): bigint;
  isHalted(): number;
  ramBaseAddr(): number;
  dramBaseAddr(): bigint;
  run(maxInsns: number, ticks: bigint): number;
  rxFrame(len: number): number;
  rxBufPtr(): number;
  setBlkCapacity(sectors: number): void;
  setNetMac(a: number, b: number, c: number, d: number, e: number, f: number): void;
  setP9Present(v: number): void;
  p9ReqPtr(): number;
  p9RespPtr(): number;
  saveState(): number;
  loadState(): void;
  stateBufPtr(): number;
}


/** A synchronous block backend behind virtio-blk (host SAB channel, or in-memory). */
export interface BlockBackend {
  /** Disk size in 512-byte sectors. */
  sectors: number;
  /** Read `count` sectors at `lba` (returns `count*512` bytes), synchronously. */
  readSectors(lba: number, count: number): Uint8Array;
  /** Write whole sectors at `lba`. */
  writeSectors(lba: number, data: Uint8Array): void;
}

/** A loaded RV64 WASM core. */
export class WasmRv64 {
  private ex: CoreExports;
  private mem!: Uint8Array;
  /** The VM's SHARED guest memory (a SharedArrayBuffer) — one per VM, shared by its harts. */
  readonly memory: WebAssembly.Memory;
  ramBase = 0;
  dramBase = 0n;
  private memBytes = 0;

  private onNetTx?: (frame: Uint8Array) => void;
  private block?: BlockBackend;
  private p9?: (req: Uint8Array) => Uint8Array;

  constructor(
    wasm: Uint8Array,
    onConsole: (byte: number) => void,
    onNetTx?: (frame: Uint8Array) => void,
    block?: BlockBackend,
    memMiB = 256,
    sharedMemory?: WebAssembly.Memory,
  ) {
    this.onNetTx = onNetTx;
    this.block = block;
    // Create (or adopt, for SMP) the shared memory and import it into the core.
    this.memory = sharedMemory ?? makeSharedMemory(memMiB);
    const inst = new WebAssembly.Instance(new WebAssembly.Module(wasm as unknown as BufferSource), {
      env: {
        memory: this.memory,
        consoleOut: (b: number) => onConsole(b & 0xff),
        // A guest TX Ethernet frame at [ptr, ptr+len) in linear memory → the NAT.
        netOut: (ptr: number, len: number) => {
          if (this.onNetTx && this.mem) this.onNetTx(this.mem.slice(ptr, ptr + len));
        },
        // virtio-blk: copy disk sectors ↔ guest linear memory at `memOff`.
        blkRead: (memOff: number, sector: number, count: number) => {
          if (this.block && this.mem) this.mem.set(this.block.readSectors(sector >>> 0, count), memOff);
        },
        blkWrite: (memOff: number, sector: number, count: number) => {
          if (this.block && this.mem) this.block.writeSectors(sector >>> 0, this.mem.slice(memOff, memOff + count * 512));
        },
        // virtio-9p: the guest's 9P T-message (P9_REQ_BUF) → the JS server → R-message.
        p9Request: (reqLen: number): number => {
          if (!this.p9 || !this.mem) return 0;
          const reqPtr = this.ex.p9ReqPtr();
          const resp = this.p9(this.mem.slice(reqPtr, reqPtr + reqLen));
          this.mem.set(resp, this.ex.p9RespPtr());
          return resp.length;
        },
        // AssemblyScript stub runtime imports — never hit in normal operation.
        abort: (_m: number, _f: number, line: number) => {
          throw new Error(`rv64-core: wasm abort @ line ${line}`);
        },
        seed: () => 0,
      },
    });
    this.ex = inst.exports as unknown as CoreExports;
  }

  /** Report the disk capacity (sectors) to the virtio-blk device. Call after init(). */
  setBlkCapacity(sectors: number): void {
    this.ex.setBlkCapacity(sectors);
  }
  /** Set the guest's virtio-net MAC (6 bytes) — distinct per VM on a shared router. */
  setNetMac(mac: number[]): void {
    this.ex.setNetMac(mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  }

  /** Wire the 9P server behind virtio-9p (a host filesystem share). Call after init(). */
  setP9Handler(handle: (req: Uint8Array) => Uint8Array): void {
    this.p9 = handle;
    this.ex.setP9Present(1);
  }

  /** Deliver an inbound Ethernet frame to the guest (the NAT → guest RX). */
  pushNetFrame(frame: Uint8Array): boolean {
    this.mem.set(frame, this.ex.rxBufPtr());
    return this.ex.rxFrame(frame.length) !== 0;
  }

  /** Allocate `memMiB` of guest RAM (grows the wasm memory) and reset the hart. */
  /** Per-hart init for a SECONDARY hart (M5c) — adopts the shared memory, sets `hartId` +
   *  its register/TLB bases, resets them. Does NOT re-init the shared state. */
  initHart(hartId: number, memMiB: number): void {
    this.ex.initHart(hartId, memMiB);
    this.mem = new Uint8Array(this.memory.buffer);
    this.ramBase = this.ex.ramBaseAddr();
    this.dramBase = this.ex.dramBaseAddr();
    this.memBytes = memMiB * 1024 * 1024;
  }
  /** SBI HSM (M5c.2): this hart's status (0=STARTED, 1=STOPPED, 2=START_PENDING) + the byte
   *  offset of its status word (for the worker's `Atomics.wait`); `wakeHart()` begins
   *  executing at the SBI-supplied entry after the worker is notified. */
  hartStatus(): number {
    return this.ex.hartStatus();
  }
  hsmStatusOffset(): number {
    return this.ex.hsmStatusOffset();
  }
  wakeHart(): void {
    this.ex.wakeHart();
  }
  init(memMiB: number): void {
    this.ex.init(memMiB);
    this.mem = new Uint8Array(this.memory.buffer); // the VM's shared guest RAM
    this.ramBase = this.ex.ramBaseAddr();
    this.dramBase = this.ex.dramBaseAddr();
    this.memBytes = memMiB * 1024 * 1024;
  }

  /** Capture the full VM state (CPU/devices + guest RAM) — a resume-not-reboot image. */
  saveSnapshot(): VmSnapshot {
    const len = this.ex.saveState();
    const sp = this.ex.stateBufPtr();
    return {
      cpu: this.mem.slice(sp, sp + len),
      ram: this.mem.slice(this.ramBase, this.ramBase + this.memBytes),
    };
  }

  /** Restore a VM snapshot into this (freshly `init()`-ed, same memMiB) core. */
  loadSnapshot(snap: VmSnapshot): void {
    this.mem.set(snap.ram, this.ramBase);
    this.mem.set(snap.cpu, this.ex.stateBufPtr());
    this.ex.loadState();
  }

  /** Copy a blob to a guest physical address (kernel / DTB / initramfs). */
  loadBlob(physAddr: bigint, data: Uint8Array): void {
    this.mem.set(data, this.ramBase + Number(physAddr - this.dramBase));
  }

  /** Read `len` bytes of guest memory at a physical address. */
  readBlob(physAddr: bigint, len: number): Uint8Array {
    const off = this.ramBase + Number(physAddr - this.dramBase);
    return this.mem.slice(off, off + len);
  }

  setReg(i: number, v: bigint): void {
    this.ex.setReg(i, v);
  }
  getReg(i: number): bigint {
    return this.ex.getReg(i);
  }
  setPc(v: bigint): void {
    this.ex.setPc(v);
  }
  getPc(): bigint {
    return BigInt.asUintN(64, this.ex.getPc());
  }
  setPriv(p: number): void {
    this.ex.setPriv(p);
  }
  pushRx(b: number): void {
    this.ex.pushRx(b & 0xff);
  }
  /** Run up to `maxInsns` (or until halt). Returns 1 if halted, else 0. */
  run(maxInsns: number, ticks: bigint): number {
    return this.ex.run(maxInsns, ticks);
  }
  get halted(): boolean {
    return this.ex.isHalted() !== 0;
  }
  get mtime(): bigint {
    return this.ex.getMtime();
  }

  /** Set up the RISC-V Linux boot handoff: S-mode entry, a0=hartid, a1=DTB. */
  setupBoot(dtbAddr: bigint): void {
    this.setPc(KERNEL_LOAD);
    this.setReg(10, 0n);
    this.setReg(11, dtbAddr);
    this.setPriv(1);
    this.ex.setMedeleg(MEDELEG);
    this.ex.setMideleg(MIDELEG);
  }
}

export interface WasmBootOptions {
  /** The rv64-core.wasm bytes. */
  wasm: Uint8Array;
  kernelImage: Uint8Array;
  initramfs?: Uint8Array;
  memMiB?: number;
  bootargs?: string;
  onConsole: (byte: number) => void;
  ticksPerInsn?: bigint;
  /** A guest TX Ethernet frame → the NAT (M4 networking). */
  onNetTx?: (frame: Uint8Array) => void;
  /** The guest's virtio-net MAC (6 bytes); default 52:54:00:12:34:56. Give each VM
   *  on a shared router a distinct one (L2 forwarding keys on the MAC). */
  mac?: number[];
  /** A persistent disk behind virtio-blk (M3); omit for a diskless boot. */
  block?: BlockBackend;
  /** An FNE MemoryVolume to share into the guest over virtio-9p (M4); mount tag "fnevol". */
  share?: MemoryVolume;
  /** SMP (M5c): number of harts. Default 1. The DTB declares N cpus; secondary harts are
   *  started by the kernel via SBI HSM and run on their own `WasmRv64` over `sharedMemory`. */
  vcpus?: number;
  /** A pre-created shared memory to boot hart 0 into (so secondary harts can share it). */
  sharedMemory?: WebAssembly.Memory;
}

export interface WasmLinuxMachine {
  core: WasmRv64;
  run(maxInsns: number): { halted: boolean; insns: number };
  feedStdin(byte: number): void;
  /** Deliver an inbound Ethernet frame to the guest (NAT → guest RX). */
  pushNetFrame(frame: Uint8Array): boolean;
  readonly halted: boolean;
}

/**
 * Boot a stock riscv64 Linux kernel on the WASM core: load the kernel Image at
 * 0x8020_0000, the initramfs + a minimal DTB high in RAM, and enter the kernel in
 * S-mode. Returns a stepping handle. (Same protocol as the TS `bootLinux`, ~17×
 * faster.)
 */
export function bootLinuxWasm(opts: WasmBootOptions): WasmLinuxMachine {
  const memMiB = opts.memMiB ?? 256;
  const ticks = opts.ticksPerInsn ?? 4n;
  const core = new WasmRv64(opts.wasm, opts.onConsole, opts.onNetTx, opts.block, memMiB, opts.sharedMemory);
  core.init(memMiB);
  if (opts.mac) core.setNetMac(opts.mac);
  if (opts.block) core.setBlkCapacity(opts.block.sectors);
  if (opts.share) {
    const p9 = new P9Server(opts.share);
    core.setP9Handler((req) => p9.handle(req));
  }

  const memSize = BigInt(memMiB) * 1024n * 1024n;
  const initrd = opts.initramfs ?? new Uint8Array(0);
  const dtbAddr = core.dramBase + memSize - 0x100000n;
  const initrdStart = core.dramBase + memSize - 0x4000000n;
  const initrdEnd = initrdStart + BigInt(initrd.length);

  core.loadBlob(KERNEL_LOAD, opts.kernelImage);
  if (initrd.length) core.loadBlob(initrdStart, initrd);
  core.loadBlob(
    dtbAddr,
    buildDtb({
      memBase: core.dramBase,
      memSize,
      bootargs: opts.bootargs ?? "earlycon=uart8250,mmio,0x10000000 console=ttyS0",
      initrdStart,
      initrdEnd,
      hasBlock: !!opts.block,
      hasP9: !!opts.share,
      nCpus: opts.vcpus ?? 1,
    }),
  );
  core.setupBoot(dtbAddr);

  return {
    core,
    get halted() {
      return core.halted;
    },
    feedStdin: (b) => core.pushRx(b),
    pushNetFrame: (f) => core.pushNetFrame(f),
    run(maxInsns: number) {
      const r = core.run(maxInsns, ticks);
      return { halted: r === 1, insns: maxInsns };
    },
  };
}

/**
 * The `rv64-wasm` worker backend: adapts the WASM Linux boot to the FoundryOS
 * `Machine` seam so the OS runs inside the FNE worker (M0 plumbing) with its
 * console bridged to the host (→ `ConsoleSink` → `onStdout` / `bindTerminal`/xterm).
 * The kernel/initramfs/wasm bytes arrive in the `MachineConfig` (posted from the
 * main thread). The disk block-channel is unused here — the rootfs is an initramfs.
 */
export function createWasmMachine(host: MachineHost, config: MachineConfig): Machine {
  let m: WasmLinuxMachine | null = null;
  let stopped = false;
  let readyFired = false;
  let conBuf: number[] = []; // batch console bytes → one writeConsole per run-chunk
  const QUANTUM = 2_000_000;

  function flushConsole(): void {
    if (conBuf.length) {
      host.writeConsole(Uint8Array.from(conBuf));
      conBuf = [];
    }
  }
  async function loop(): Promise<void> {
    while (m && !stopped) {
      const r = m.run(QUANTUM);
      flushConsole();
      if (r.halted) {
        host.halt(0);
        return;
      }
      await new Promise<void>((res) => setTimeout(res, 0)); // yield to the message loop
    }
  }

  return {
    boot(): void {
      if (!config.wasm || !config.kernelImage) {
        host.fault("core-panic", "rv64-wasm: missing wasm/kernel bytes in config");
        host.halt(1);
        return;
      }
      try {
        // Networking: in-worker slirp NAT (default), off (`false`), or `"external"`
        // (forward frames to the main thread for a shared VirtualRouter).
        const external = config.net === "external";
        const slirp =
          config.net === false || external
            ? null
            : new Slirp({ send: (f) => m?.pushNetFrame(f), corsProxy: config.netProxy });
        const onNetTx = external ? (f: Uint8Array) => host.netTx?.(f) : slirp ? (f: Uint8Array) => slirp.input(f) : undefined;
        // virtio-blk persistent disk: synchronous sector I/O over the host's SAB
        // block channel → main-thread BlockDevice (COW overlay → IndexedDB).
        const block: BlockBackend | undefined =
          config.diskSectors && config.diskSectors > 0
            ? {
                sectors: config.diskSectors,
                readSectors: (lba, count) => host.readSectors(lba, count),
                writeSectors: (lba, data) => host.writeSectors(lba, data),
              }
            : undefined;
        // virtio-9p host share: an in-worker MemoryVolume seeded from `shareFiles`,
        // mountable in the guest at tag "fnevol".
        let share: MemoryVolume | undefined;
        if (config.shareFiles) {
          share = new MemoryVolume();
          for (const [path, content] of Object.entries(config.shareFiles)) {
            const slash = path.lastIndexOf("/");
            if (slash > 0) share.mkdirSync(path.slice(0, slash), { recursive: true });
            share.writeFileSync(path, content);
          }
        }
        m = bootLinuxWasm({
          wasm: config.wasm,
          kernelImage: config.kernelImage,
          initramfs: config.initramfs,
          memMiB: config.memMiB,
          bootargs: config.bootArgs ?? config.cmdline,
          mac: config.mac,
          block,
          share,
          onConsole: (b) => {
            if (!readyFired) {
              readyFired = true;
              host.ready();
            }
            conBuf.push(b); // flushed per run-chunk in loop()
          },
          onNetTx,
          vcpus: config.vcpus, // SMP: DTB declares N cpus (secondaries run in their own workers)
          sharedMemory: config.sharedMemory, // SMP: all harts of this VM share this memory
        });
      } catch (e) {
        host.fault("core-panic", String((e as Error)?.stack ?? e));
        host.halt(1);
        return;
      }
      void loop();
    },
    writeStdin(bytes: Uint8Array): void {
      if (m) for (const b of bytes) m.feedStdin(b);
    },
    pushNetFrame(frame: Uint8Array): void {
      m?.pushNetFrame(frame);
    },
    snapshotVm(): VmSnapshot {
      if (!m) throw new Error("rv64-wasm: snapshot before boot");
      return m.core.saveSnapshot();
    },
    restoreVm(snap: VmSnapshot): void {
      if (!m) throw new Error("rv64-wasm: restore before boot");
      m.core.loadSnapshot(snap);
    },
    dispose(): void {
      stopped = true;
    },
  };
}
