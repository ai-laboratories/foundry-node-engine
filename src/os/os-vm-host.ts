/**
 * os-vm-host — main-thread host for one FoundryOS machine (the worker driver).
 * ============================================================================
 *
 * The OS analog of `process-manager.ts`, scoped to a single VM (M0). It owns the
 * SAB block-channel + its server, spawns the OS worker via an injected factory,
 * and wires the lifecycle:
 *
 *   create block-channel → startBlockServer(device) → spawn worker → post
 *   `__fpInit{blockChannel}` → on `worker-ready` post `start{config}` → fan
 *   `console`/`os-ready`/`fault`/`exit` to listeners.
 *
 * The worker is created by an injected `EngineWorkerFactory` (production:
 * `new Worker(new URL('./os-worker', …))`; tests: an esbuild-bundled inline
 * worker) — so the host carries no build-time concerns, exactly like
 * ProcessManager.
 */

import { createSyncChannel } from "../threading/sync-channel";
import type { EngineWorkerFactory } from "../threading/process-manager";
import type { InlineWorkerHandle } from "../threading/inline-worker";
import { startBlockServer, type BlockBackend } from "./block-channel";
import { ConsoleSink } from "./console-bridge";
import type { MachineConfig, OsFault, OsWorkerToMain, TerminalLike, VmSnapshot } from "./os-engine";

// SMP: one shared WebAssembly.Memory per VM, sized to the control region + `memMiB` of guest
// RAM (matching wasm-cpu's pagesForMem). All harts of the VM run over it. Needs cross-origin
// isolation (COOP/COEP) — already required by FNE's SAB block-channel.
const WASM_PAGE = 65536;
const RAM_BASE_BYTES = 0x100000;
function makeSharedMemory(memMiB: number): WebAssembly.Memory {
  const pages = Math.ceil((RAM_BASE_BYTES + memMiB * 1024 * 1024) / WASM_PAGE);
  return new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
}

export class OsVmHost {
  private worker: InlineWorkerHandle | null = null;
  private secondaries: InlineWorkerHandle[] = []; // SMP: one worker per secondary hart
  private sharedMemory: WebAssembly.Memory | null = null;
  private stopServer: (() => void) | null = null;
  private started = false;
  private _exitCode: number | null = null;
  private readonly sink = new ConsoleSink();
  private readonly enc = new TextEncoder();
  private readonly exitCbs = new Set<(code: number) => void>();
  private readonly readyCbs = new Set<() => void>();
  private readonly faultCbs = new Set<(f: OsFault) => void>();
  private nextReqId = 1;
  private readonly pendingSnap = new Map<number, (s: VmSnapshot) => void>();
  private readonly pendingRestore = new Map<number, () => void>();
  private readonly netTxCbs = new Set<(frame: Uint8Array) => void>();

  constructor(
    private backend: BlockBackend,
    private factory: EngineWorkerFactory,
    private config: MachineConfig,
  ) {}

  /** The machine's halt code, or null while running. */
  get exitCode(): number | null {
    return this._exitCode;
  }

  /** Spawn the worker and start the machine. Idempotent-guarded (one VM per host). */
  start(): void {
    if (this.started) throw new Error("OsVmHost: already started");
    this.started = true;

    const channel = createSyncChannel();
    this.stopServer = startBlockServer(this.backend, channel);

    // SMP: allocate the VM's shared memory up front so every hart's worker runs over it.
    if ((this.config.vcpus ?? 1) >= 2) this.sharedMemory = makeSharedMemory(this.config.memMiB);

    const worker = this.factory();
    this.worker = worker;
    worker.onMessage((raw) => this.onMessage(raw as OsWorkerToMain));
    worker.onError((err) => {
      this.emitFault({ kind: "core-panic", detail: String(err.stack ?? err.message) });
      this.finish(1);
    });
    // Hand the worker its block-channel; it replies "worker-ready", then we start.
    worker.postMessage({ __fpInit: { blockChannel: channel } });
  }

  private onMessage(m: OsWorkerToMain): void {
    switch (m.type) {
      case "worker-ready":
        this.worker?.postMessage({ type: "start", config: this.config, sharedMemory: this.sharedMemory ?? undefined });
        if (this.sharedMemory) this.spawnSecondaries();
        return;
      case "console":
        this.sink.push(m.data);
        return;
      case "os-ready":
        for (const cb of [...this.readyCbs]) cb();
        return;
      case "fault":
        this.emitFault({ kind: m.kind, detail: m.detail });
        return;
      case "exit":
        this.finish(m.code);
        return;
      case "snapshot-response": {
        const res = this.pendingSnap.get(m.id);
        this.pendingSnap.delete(m.id);
        res?.(m.snapshot);
        return;
      }
      case "restore-done": {
        const res = this.pendingRestore.get(m.id);
        this.pendingRestore.delete(m.id);
        res?.();
        return;
      }
      case "net-tx":
        for (const cb of [...this.netTxCbs]) cb(m.frame);
        return;
    }
  }

  // --- external networking (net:"external" → a shared VirtualRouter) ------

  /** Subscribe to the guest's TX Ethernet frames. */
  onNetTx(cb: (frame: Uint8Array) => void): () => void {
    this.netTxCbs.add(cb);
    return () => this.netTxCbs.delete(cb);
  }
  /** Deliver an inbound Ethernet frame to the guest. */
  pushNetFrame(frame: Uint8Array): void {
    this.worker?.postMessage({ type: "net-rx", frame });
  }

  // --- VM snapshot (M4) --------------------------------------------------

  /** Capture the whole VM (CPU + devices + RAM) for resume-not-reboot. */
  snapshotVm(): Promise<VmSnapshot> {
    if (this._exitCode !== null) return Promise.reject(new Error("OsVmHost: machine has exited"));
    const id = this.nextReqId++;
    return new Promise<VmSnapshot>((resolve) => {
      this.pendingSnap.set(id, resolve);
      this.worker?.postMessage({ type: "snapshot-request", id });
    });
  }

  /** Restore a VM snapshot into the running machine. */
  restoreVm(snapshot: VmSnapshot): Promise<void> {
    if (this._exitCode !== null) return Promise.reject(new Error("OsVmHost: machine has exited"));
    const id = this.nextReqId++;
    return new Promise<void>((resolve) => {
      this.pendingRestore.set(id, resolve);
      this.worker?.postMessage({ type: "restore", id, snapshot });
    });
  }

  // --- input -------------------------------------------------------------

  writeStdin(data: Uint8Array | string): void {
    if (this._exitCode !== null) return;
    const bytes = typeof data === "string" ? this.enc.encode(data) : data;
    this.worker?.postMessage({ type: "stdin", data: bytes });
  }

  // --- output / events ---------------------------------------------------

  onStdout(cb: (chunk: Uint8Array) => void): () => void {
    return this.sink.onData(cb);
  }
  onReady(cb: () => void): void {
    this.readyCbs.add(cb);
  }
  onExit(cb: (code: number) => void): void {
    // If already exited, fire on the next tick so the caller can't miss it.
    if (this._exitCode !== null) {
      const code = this._exitCode;
      queueMicrotask(() => cb(code));
      return;
    }
    this.exitCbs.add(cb);
  }
  onError(cb: (f: OsFault) => void): () => void {
    this.faultCbs.add(cb);
    return () => this.faultCbs.delete(cb);
  }
  bindTerminal(term: TerminalLike): () => void {
    return this.sink.bind(term, (bytes) => this.writeStdin(bytes));
  }

  private emitFault(f: OsFault): void {
    for (const cb of [...this.faultCbs]) cb(f);
  }

  // --- teardown ----------------------------------------------------------

  /** SMP: spawn one worker per secondary hart (1..vcpus-1) over the VM's shared memory. Each
   *  parks until the kernel HSM-starts it; their console/faults route through the same sink. */
  private spawnSecondaries(): void {
    const vcpus = this.config.vcpus ?? 1;
    for (let h = 1; h < vcpus; h++) {
      const sw = this.factory();
      sw.onMessage((raw) => this.onMessage(raw as OsWorkerToMain));
      sw.onError((err) => this.emitFault({ kind: "core-panic", detail: `secondary hart ${h}: ${String(err.stack ?? err.message)}` }));
      sw.postMessage({ type: "start-secondary", config: this.config, sharedMemory: this.sharedMemory!, hartId: h });
      this.secondaries.push(sw);
    }
  }

  /** Terminate the worker + stop the block server. Safe to call repeatedly. */
  kill(): void {
    this.finish(this._exitCode ?? 137); // 128 + SIGKILL, like a real killed process
  }

  private finish(code: number): void {
    if (this._exitCode !== null) return;
    this._exitCode = code;
    this.stopServer?.();
    this.stopServer = null;
    void this.worker?.terminate();
    this.worker = null;
    for (const sw of this.secondaries) void sw.terminate(); // SMP: stop the secondary harts
    this.secondaries = [];
    const cbs = [...this.exitCbs];
    this.exitCbs.clear();
    for (const cb of cbs) cb(code);
  }
}
