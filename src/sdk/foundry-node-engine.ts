/**
 * sdk/foundry-node-engine — the public `FoundryNodeEngine.boot()` SDK.
 * ====================================================
 *
 * The single entry the Studio Workbench (and the vibecode-studio preview)
 * boots against. It composes the subsystems built across P1–P13 into one
 * façade: a `MemoryVolume` seeded with the workspace files, a `ScriptEngine`
 * over it, the `RequestProxy` for live preview, a snapshot persistence layer,
 * and shell-backed terminals.
 *
 *   FoundryNodeEngine.boot({ files, workdir, env, … })
 *     → fp.fs.*                       read/write the VFS
 *     → fp.spawn('node', ['x.js'])    run a process (real worker, shared VFS)
 *     → fp.install(['express'])       in-browser npm install
 *     → fp.request(port, { path })    hit the previewed server
 *     → fp.snapshot() / fp.restore()  the CR9 portable format
 *     → fp.save(key) / fp.load(key)   persist via IndexedDB+LRU
 *     → fp.createTerminal()           an xterm-bindable session
 *   events: 'output' | 'error' | 'server-ready' | 'exit'
 *
 * LOUD SAB GUARD (CR4/CR7): the runtime's synchronous cross-thread machinery
 * (VFS bridge, TS transform, execSync tier-2, napi threads) needs
 * `SharedArrayBuffer` — which the browser only grants a cross-origin-isolated
 * document. `boot()` checks `canUseSyncChannel()` and throws a clear, actionable
 * error if isolation is missing, rather than failing deep inside a worker. There
 * is no degraded no-SAB path (the one true path is SAB; see CLEAN-ROOM-LOG CR4).
 */

import { deflate } from "pako";
import { EventEmitter } from "../polyfills/events";
import { MemoryVolume, type VolumeSnapshot } from "../memory-volume";
import { ScriptEngine } from "../script-engine";
import { createFs, type FoundryFs } from "../polyfills/fs";
import { RequestProxy, proxyForRegistry, previewUrl, type ProxyResponse } from "../request-proxy";
import { base64ToBytes } from "../helpers/byte-encoding";
import { zipSync } from "./archive";
import { Shell } from "../shell/shell";
import { registerShellCommands } from "../shell/commands";
import { canUseSyncChannel } from "../integrations/headers";
import { TerminalSession, type TerminalOptions } from "./terminal";
import { defaultSnapshotStore, type SnapshotStore } from "./persistence";
import type { EngineWorkerFactory } from "../threading/process-manager";
import type { ProcessHandle } from "../threading/process-handle";

export interface FoundryNodeEngineBootOptions {
  /** Files to seed the VFS with (path → text or bytes). */
  files?: Record<string, string | Uint8Array>;
  /** Working directory for the shell + spawned processes (default `/app`). */
  workdir?: string;
  /** Environment variables for `process.env` + the shell. */
  env?: Record<string, string>;
  /** Service-worker URL to register for preview routing (browser only). */
  swUrl?: string;
  /** Called when an in-runtime server starts listening (open the preview). */
  onServerReady?: (port: number) => void;
  /** Hostnames the previewed app may fetch externally (CORS proxy allowlist). */
  allowedFetchDomains?: string[];
  /** Script injected into served preview HTML (default: the HMR/error client). */
  previewScript?: string;
  /** npm registry base URL + transport for the installer (default: public). */
  registry?: string;
  fetchImpl?: typeof fetch;
  /** Factory for spawned `node` process workers (production: the bundler-URL
   *  worker; tests: an esbuild-bundled inline worker). Required for `spawn`. */
  engineWorkerFactory?: EngineWorkerFactory;
  /** Factory for `worker_threads.Worker` (napi addons / user worker threads). */
  workerThreadFactory?: EngineWorkerFactory;
  /** Snapshot persistence (default: LRU over IndexedDB, or in-memory in Node). */
  snapshotStore?: SnapshotStore;
  /** Restore the VFS from this snapshot at boot (instead of/after `files`). */
  snapshot?: VolumeSnapshot;
}

/** The events FoundryNodeEngine emits — the engine's stdout/stderr + lifecycle, plus
 *  the WebContainer-parity surface (P14d):
 *    - `output` / `error` — main-engine stdout / stderr (string)
 *    - `server-ready` (port, url) — an HTTP server is listening + previewable
 *    - `port` (port, 'open'|'close', url) — any server opened/closed (superset of server-ready)
 *    - `preview-message` (data) — a `postMessage` from inside a previewed iframe
 *    - `exit` (code) — the runtime was disposed */
export type FoundryNodeEngineEvent = "output" | "error" | "server-ready" | "port" | "preview-message" | "exit";

/** Argument tuples per engine event — types the `on`/`once` listeners so a
 *  consumer's `fp.on('server-ready', (port, url) => …)` gets `port: number`,
 *  `url: string` (the base `EventEmitter` keeps its permissive `unknown[]`
 *  signature for any other event). */
export interface FoundryNodeEngineEventMap {
  output: [text: string];
  error: [text: string];
  "server-ready": [port: number, url: string];
  port: [port: number, type: "open" | "close", url: string];
  "preview-message": [data: { type?: string; [key: string]: unknown }];
  exit: [code: number];
}

/** A workspace export encoding (P14d, WebContainer `export` parity). */
export type ExportFormat = "json" | "binary" | "zip";

export class FoundryNodeEngine extends EventEmitter {
  readonly vol: MemoryVolume;
  readonly fs: FoundryFs;
  private engine: ScriptEngine;
  private proxy: RequestProxy;
  private store: SnapshotStore;
  private workdir: string;
  private env: Record<string, string>;
  private lastPort: number | undefined;
  private terminals = new Set<TerminalSession>();

  // Typed `on`/`once` — a known event narrows its listener's args; the widening
  // fallback overload preserves arbitrary `.on(event, …)` (meta-events, etc.).
  on<E extends keyof FoundryNodeEngineEventMap>(event: E, listener: (...args: FoundryNodeEngineEventMap[E]) => void): this;
  on(event: string | symbol, listener: (...args: any[]) => void): this;
  on(event: string | symbol, listener: (...args: any[]) => void): this {
    return super.on(event, listener);
  }
  once<E extends keyof FoundryNodeEngineEventMap>(event: E, listener: (...args: FoundryNodeEngineEventMap[E]) => void): this;
  once(event: string | symbol, listener: (...args: any[]) => void): this;
  once(event: string | symbol, listener: (...args: any[]) => void): this {
    return super.once(event, listener);
  }

  private constructor(opts: FoundryNodeEngineBootOptions) {
    super();
    this.workdir = opts.workdir ?? "/app";
    this.env = { ...opts.env };
    this.vol = new MemoryVolume();

    // Seed the VFS: a snapshot wins (full restore), then any explicit files.
    if (opts.snapshot) this.vol.fromSnapshot(opts.snapshot);
    this.vol.mkdirSync(this.workdir, { recursive: true });
    for (const [path, data] of Object.entries(opts.files ?? {})) {
      this.vol.mkdirSync(dirOf(path), { recursive: true });
      this.vol.writeFileSync(path, data);
    }

    this.engine = new ScriptEngine(this.vol, {
      cwd: this.workdir,
      env: this.env,
      onStdout: (t) => this.emit("output", t),
      onStderr: (t) => this.emit("error", t),
      onServerReady: (port) => {
        this.lastPort = port;
        // server-ready carries (port, url) — the extra arg is backward-compatible
        // with one-arg listeners. `port`(open) is the WebContainer-style superset.
        const url = previewUrl(port, "/");
        this.emit("server-ready", port, url);
        this.emit("port", port, "open", url);
        opts.onServerReady?.(port);
      },
      onServerClose: (port) => {
        this.emit("port", port, "close", previewUrl(port, "/"));
      },
      engineWorkerFactory: opts.engineWorkerFactory,
      workerThreadFactory: opts.workerThreadFactory,
      fetchImpl: opts.fetchImpl,
      registry: opts.registry,
    });

    this.fs = createFs(this.vol, () => this.workdir);
    this.proxy = proxyForRegistry(this.engine.getServerRegistry(), {
      allowedFetchDomains: opts.allowedFetchDomains,
      previewScript: opts.previewScript,
      fetchImpl: opts.fetchImpl,
    });
    this.store = opts.snapshotStore ?? defaultSnapshotStore();
  }

  /**
   * Boot a runtime. Throws loudly if `SharedArrayBuffer` isn't usable here
   * (the document must be cross-origin isolated — COEP/COOP on the `/vibecode`
   * segment). Registers the preview service worker when `swUrl` is given.
   */
  static async boot(opts: FoundryNodeEngineBootOptions = {}): Promise<FoundryNodeEngine> {
    if (!canUseSyncChannel()) {
      throw new Error(
        "FoundryNodeEngine.boot: SharedArrayBuffer is unavailable — this document is not cross-origin isolated. " +
          "Serve the runtime under the COEP `require-corp` + COOP `same-origin` headers (the `/vibecode` segment). " +
          "There is no degraded no-SAB mode.",
      );
    }
    const fp = new FoundryNodeEngine(opts);
    if (opts.swUrl) await fp.registerServiceWorker(opts.swUrl);
    // On-page (window) auto-wire: a previewed iframe posts `__fp`-tagged messages
    // (the preview client script) to its parent → re-emit as `preview-message`
    // (P14d/WebContainer parity). When the runtime lives in a worker, the page
    // relays them via `fp.deliverPreviewMessage(data)` instead.
    const g = globalThis as { addEventListener?: (t: string, cb: (e: unknown) => void) => void };
    if (typeof g.addEventListener === "function") {
      g.addEventListener("message", (e) => {
        const d = (e as { data?: { __fp?: unknown } }).data;
        if (d && typeof d === "object" && (d as { __fp?: unknown }).__fp) fp.deliverPreviewMessage(d);
      });
    }
    return fp;
  }

  // Register the preview service worker (browser only; loud if SW unsupported).
  private async registerServiceWorker(url: string): Promise<void> {
    const nav = (globalThis as { navigator?: { serviceWorker?: ServiceWorkerContainer } }).navigator;
    if (!nav?.serviceWorker) {
      throw new Error(`FoundryNodeEngine.boot: swUrl '${url}' given but this environment has no navigator.serviceWorker`);
    }
    await nav.serviceWorker.register(url, { scope: "/" });
  }

  /** Spawn a process (`node <args>`) on a real worker over the shared VFS. The
   *  returned handle emits `output`/`error`/`exit` and resolves `completion`. */
  spawn(command: string, args: string[] = [], opts: { cwd?: string; env?: Record<string, string> } = {}): ProcessHandle {
    const pm = this.engine.getProcessManager();
    if (!pm) {
      throw Object.assign(new Error("FoundryNodeEngine.spawn: no engineWorkerFactory configured at boot"), { code: "ENOWORKER" });
    }
    return pm.spawn(command, args, { cwd: opts.cwd ?? this.workdir, env: opts.env ?? this.env });
  }

  /** Run an entry file in the runtime engine itself (in-process). Long-running
   *  servers it starts register in the same `ServerRegistry` that `request()`
   *  reads, so the preview is immediately reachable. (FoundryNodeEngine.boot runs inside
   *  the runtime worker, so the engine's synchronous machinery is legal here.)
   *  Use `spawn` for one-shot sub-processes (build tools, CLIs). */
  run(entry: string): unknown {
    return this.engine.runFile(entry);
  }

  /** Run an in-browser npm install of `packages` (async — network + extract). */
  async install(packages: string[], opts: { dev?: boolean } = {}): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    const flag = opts.dev ? " --save-dev" : "";
    return this.engine.getShell().exec(`npm install${flag} ${packages.join(" ")}`.trim());
  }

  /** Send a request straight to the server listening on `port` (preview). */
  request(port: number, init: { method?: string; path?: string; headers?: Record<string, string>; body?: Uint8Array } = {}): Promise<ProxyResponse> {
    return this.proxy.request(port, init);
  }

  /** The most-recent server-ready port (the preview target), if any. */
  port(): number | undefined {
    return this.lastPort;
  }

  /** Every listening port (multiple previews). */
  ports(): number[] {
    return this.engine.getServerRegistry().ports();
  }

  /** Replace the injected preview script (e.g. a framework's HMR client). */
  setPreviewScript(script: string): void {
    this.proxy.setPreviewScript(script);
  }

  /** Reload a preview iframe (WebContainer `reloadPreview` parity). Re-navigates
   *  the iframe so the SW re-fetches from the runtime — `location.reload()` when
   *  reachable (same-origin preview), else re-assigning `src`. */
  reloadPreview(iframe: { contentWindow?: { location?: { reload?: () => void } } | null; src?: string }): void {
    try {
      const reload = iframe.contentWindow?.location?.reload;
      if (typeof reload === "function") {
        reload.call(iframe.contentWindow!.location);
        return;
      }
    } catch {
      /* cross-origin/detached — fall through to re-assigning src */
    }
    if (typeof iframe.src === "string") iframe.src = iframe.src;
  }

  /** Forward a `postMessage` from a previewed iframe as a `preview-message` event
   *  (WebContainer parity). Auto-wired on-page by `boot()` for `__fp`-tagged
   *  messages; call it manually when the runtime runs in a worker and the page
   *  relays preview messages. */
  deliverPreviewMessage(data: unknown): void {
    this.emit("preview-message", data);
  }

  /** Export the workspace (WebContainer `export` parity), `node_modules` excluded
   *  by default. `json` → the CR9 snapshot as a JSON string; `binary` → that JSON
   *  `pako`-deflated (round-trips via inflate+parse); `zip` → a real `.zip` of the
   *  files (drops into any unzip tool). */
  export(opts: { format?: ExportFormat; exclude?: string[] } = {}): string | Uint8Array {
    const snap = this.snapshot(opts.exclude ? { exclude: opts.exclude } : {});
    switch (opts.format ?? "json") {
      case "json":
        return JSON.stringify(snap);
      case "binary":
        return deflate(JSON.stringify(snap));
      case "zip":
        return zipSync(
          snap.entries
            .filter((e) => e.kind === "file" && e.data != null)
            .map((e) => ({ name: e.path.replace(/^\/+/, ""), bytes: base64ToBytes(e.data as string) })),
        );
    }
  }

  /** Serialise the workspace to the portable CR9 snapshot. `node_modules` (under
   *  the workdir and at root) is excluded by default — it's re-installable and
   *  keeps snapshots small. */
  snapshot(opts: { exclude?: string[] } = {}): VolumeSnapshot {
    const defaults = ["/node_modules", `${this.workdir.replace(/\/$/, "")}/node_modules`];
    return this.vol.toSnapshot(opts.exclude ?? [...new Set(defaults)]);
  }

  /** Replace the workspace with a snapshot + drop the stale module cache. */
  restore(snapshot: VolumeSnapshot): void {
    this.vol.fromSnapshot(snapshot);
    this.engine.clearCache();
  }

  /** Persist the current workspace snapshot under `key` (IndexedDB + LRU). */
  async save(key: string, opts: { exclude?: string[] } = {}): Promise<void> {
    await this.store.put(key, this.snapshot(opts));
  }

  /** Restore a persisted workspace by `key`. Returns false if none stored. */
  async load(key: string): Promise<boolean> {
    const snap = await this.store.get(key);
    if (!snap) return false;
    this.restore(snap);
    return true;
  }

  /** A new xterm-bindable terminal session with its own shell (independent cwd),
   *  sharing this runtime's volume + installer. */
  createTerminal(opts: TerminalOptions = {}): TerminalSession {
    const shell = new Shell(this.vol, { cwd: this.workdir, env: this.env });
    registerShellCommands(shell, this.engine.getShellDeps());
    const term = new TerminalSession(shell, opts);
    this.terminals.add(term);
    return term;
  }

  /** The underlying engine (advanced: direct `runFile`/REPL access). */
  getEngine(): ScriptEngine {
    return this.engine;
  }

  /** Tear down: kill processes, dispose terminals. */
  dispose(): void {
    this.engine.getProcessManager()?.killAll();
    for (const t of this.terminals) t.dispose();
    this.terminals.clear();
    this.emit("exit", 0);
  }
}

// Parent directory of an absolute path (POSIX), for seeding files.
function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}
