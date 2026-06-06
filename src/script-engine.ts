/**
 * ScriptEngine — runs Node modules from the VFS in the browser.
 * =============================================================
 *
 * Executes everything as CommonJS (one synchronous executor). Responsibilities:
 *   1. Resolve a specifier to a VFS path (Node algorithm: core builtins,
 *      relative/absolute with extension + index + directory `main`, and bare
 *      `node_modules` walk honouring `package.json` `exports` via
 *      `resolve.exports`).
 *   2. Load + transform a module: `.json` → parsed; `.ts/.tsx/.jsx` →
 *      `transformSync` (esbuild); ES-module JS → `esmToCjs` (acorn). Plain CJS
 *      runs as-is.
 *   3. Wrap in the CJS function scope (`require`/`module`/`exports`/
 *      `__filename`/`__dirname`/`process`/`__import_meta`) and execute.
 *   4. Cache by resolved filename (Node's module cache semantics).
 *
 * Builtins resolve through the core-module registry (P2a) — `fs`, `events`,
 * etc. become available as their polyfill phases register them. The engine is
 * complete for plain JS + TS now; more builtins = more registrations.
 */

import { MemoryVolume } from "./memory-volume";
import { isEsModule, esmToCjs, convertDynamicImports, prepareReplCode, topLevelDeclaredNames } from "./syntax-transforms";
import { stripUnreachableSourceMap } from "./helpers/source-map";
import { transformSync, needsTransform, loaderForFile } from "./transformer";
import { getCoreModule, hasCoreModule } from "./polyfills/registry";
import { registerBuiltins, ENGINE_GLOBALS } from "./polyfills/register-builtins";
import { createProcess, type FoundryProcess } from "./polyfills/process";
import { createTimers } from "./polyfills/timers";
import { createConsole } from "./polyfills/console";
import { createFs } from "./polyfills/fs";
import { createChokidar } from "./polyfills/chokidar";
import { createFsevents } from "./polyfills/fsevents";
import { createReaddirp } from "./polyfills/readdirp";
import { ServerRegistry } from "./polyfills/net/server-registry";
import { createHttp } from "./polyfills/http";
import { createHttps } from "./polyfills/https";
import { createNet } from "./polyfills/net";
import { createWs, type FoundryWs } from "./polyfills/ws";
import { createEsbuild } from "./polyfills/esbuild";
import { createRollup } from "./polyfills/rollup";
import { createChildProcess, type FoundryChildProcess } from "./polyfills/child_process";
import { createWorkerThreads } from "./polyfills/worker_threads";
import { Shell } from "./shell/shell";
import { registerShellCommands } from "./shell/commands";
import type { CommandDeps } from "./shell/commands/deps";
import { PackageInstaller } from "./packages/installer";
import { createModule } from "./polyfills/module";
import { createWasi } from "./polyfills/wasi";
import { createNapiHost, type FoundryNapiHost } from "./polyfills/napi-wasm";
import { ProcessManager, type EngineWorkerFactory } from "./threading/process-manager";
import { createExecHostClient } from "./threading/exec-host";
import type { SyncChannelHandle } from "./threading/sync-channel";
import * as posixPath from "./polyfills/path";
import { exports as resolveExports, imports as resolveImportsField } from "resolve.exports";

/** A loaded module's record (Node's `Module` shape, trimmed to what we use). */
export interface ModuleRecord {
  id: string;
  filename: string;
  exports: unknown;
  loaded: boolean;
}

export interface EngineOptions {
  /** Initial working directory (default "/"). */
  cwd?: string;
  /** Environment variables exposed on `process.env`. */
  env?: Record<string, string>;
  /** stdout sink (default: no-op; the SDK/terminal wires this). */
  onStdout?: (text: string) => void;
  onStderr?: (text: string) => void;
  /** Fired when an in-runtime HTTP server starts listening (so a preview opens). */
  onServerReady?: (port: number) => void;
  /** Fired when any registered server on `port` closes (P14d `port`/close event). */
  onServerClose?: (port: number) => void;
  /** Factory that creates the engine-worker for `child_process.spawn('node')`.
   *  Production wires the bundler-URL factory (P14); tests inject a bundled
   *  one. Without it, spawning `node` throws (loud). */
  engineWorkerFactory?: EngineWorkerFactory;
  /** Network transport for the npm installer (P11). Default: platform `fetch`. */
  fetchImpl?: typeof fetch;
  /** npm registry base URL for the installer (P11). Default: public registry. */
  registry?: string;
  /** Factory for `worker_threads.Worker` (runs `worker-thread-entry`). Without
   *  it, `new Worker()` throws (loud). Production wires the bundler-URL factory;
   *  tests inject a bundled one. */
  workerThreadFactory?: EngineWorkerFactory;
  /** Tier-2 `execSync` channel (P14). Set ONLY on a worker engine: an async
   *  command (npm install / git-remote) that tier-1 can't run synchronously
   *  blocks on this channel while the main thread runs it (see `exec-host.ts`).
   *  Blocking is illegal on the main thread, so a main-thread engine leaves this
   *  unset and keeps throwing `ERR_SYNC_ASYNC` loudly. */
  execHostChannel?: SyncChannelHandle;
}

// File extensions tried, in order, when a specifier has none.
const EXTENSIONS = [".js", ".cjs", ".mjs", ".ts", ".tsx", ".jsx", ".json"];

/**
 * Shape the result of a dynamic `import()` like Node's Module namespace.
 *
 * The engine runs everything as CommonJS, so a loaded module hands back its
 * `module.exports`. Native `import()` of that same module would instead yield a
 * namespace object: `.default` is the whole `module.exports`, *plus* the module's
 * named exports. Returning the raw exports (the old behaviour) left `.default`
 * undefined, which silently breaks consumers that read it — most visibly
 * `postcss-load-config`, whose `.js`/`.cjs` config + plugin loader does
 * `(await import(file)).default` (Vite's PostCSS pipeline → Tailwind never ran).
 *
 * A module already carrying `__esModule` (esmToCjs output, or transpiled CJS)
 * already exposes a correct `.default`, so it's returned untouched. Otherwise we
 * build `{ ...exports, default: exports }`: every key the old shape exposed, plus
 * the interop default — so both `m.named` and `m.default` resolve as in Node.
 */
function toDynamicImportNamespace(exports: unknown): unknown {
  if (exports != null && (exports as { __esModule?: unknown }).__esModule) return exports;
  if (exports === null || (typeof exports !== "object" && typeof exports !== "function")) return { default: exports };
  return Object.assign({}, exports as object, { default: exports });
}

export class ScriptEngine {
  private vol: MemoryVolume;
  private opts: EngineOptions;
  private cache = new Map<string, ModuleRecord>();
  private process: FoundryProcess;
  // Extra globals injected into every module scope (Buffer, EventEmitter, …).
  private globals = new Map<string, unknown>();
  // Modules bound to THIS engine's volume/cwd (so they can't be shared via the
  // global registry): process + fs + the VFS-backed watch shims + networking.
  private engineModules = new Map<string, unknown>();
  // This engine's listening servers (the proxy + SDK read this to route + open
  // previews).
  private serverRegistry: ServerRegistry;
  // Spawns `node` sub-processes for child_process — only when an engine-worker
  // factory was provided (else child_process.spawn('node') throws).
  private processManager: ProcessManager | null = null;
  // Host for napi-rs wasm packages (P8) — used internally by the package
  // loader (P11) to run native addons; not a require()able module.
  private napiHost!: FoundryNapiHost;
  // The runtime's shell (P9 core + P10 commands). It backs the terminal AND the
  // child_process shell-runner seam. `shellDeps` carries the late-bindable
  // installer seam (P11 sets `shellDeps.installer`).
  private shell!: Shell;
  private shellDeps!: CommandDeps;

  constructor(vol: MemoryVolume, opts: EngineOptions = {}) {
    this.vol = vol;
    this.opts = opts;
    registerBuiltins(); // wire the registry-shareable builtins (path, events, …)
    // The real `process` polyfill (P3), bound to this engine's cwd/env/sinks.
    this.process = createProcess({ cwd: opts.cwd, env: opts.env, onStdout: opts.onStdout, onStderr: opts.onStderr });
    this.engineModules.set("process", this.process);
    // Per-engine, keep-alive-aware timers (P3). Bound to whatever `this.process`
    // currently is (it can be swapped by worker-thread-entry) so a pending timer
    // keeps the RIGHT process alive. Backs both `require('timers')` and the
    // injected global setTimeout/setInterval below — one implementation.
    const timers = createTimers({ _ref: () => this.process._ref(), _unref: () => this.process._unref() });
    this.engineModules.set("timers", timers);
    this.engineModules.set("timers/promises", timers.promises);
    // fs + watch shims are volume-specific (P4) — build them per engine.
    const fs = createFs(vol, () => this.process.cwd());
    this.engineModules.set("fs", fs);
    this.engineModules.set("fs/promises", fs.promises);
    this.engineModules.set("chokidar", createChokidar(vol));
    this.engineModules.set("fsevents", createFsevents(vol));
    this.engineModules.set("readdirp", createReaddirp(vol));
    // Networking (P6): a per-engine server registry whose listen/close hooks
    // drive process keep-alive + the onServerReady preview signal.
    this.serverRegistry = new ServerRegistry({
      onListen: (port) => {
        this.process._ref();
        // onServerReady = "a previewable page server is up", so fire it for HTTP
        // servers only — NOT ws servers (e.g. Vite's HMR socket on its own port),
        // which aren't navigable and would point a preview at a 426 "Upgrade Required".
        if (this.serverRegistry.hasHttp(port)) opts.onServerReady?.(port);
      },
      onClose: (port) => {
        this.process._unref();
        opts.onServerClose?.(port);
      },
    });
    const http = createHttp(this.serverRegistry);
    this.engineModules.set("http", http);
    this.engineModules.set("https", createHttps(http));
    this.engineModules.set("net", createNet(this.serverRegistry));
    this.engineModules.set("ws", createWs(this.serverRegistry));
    // esbuild (P14c) is per-engine so its `build()` reads files from THIS
    // volume (it has no real fs in the browser) — what lets Vite's config
    // bundling resolve `/app/vite.config.*` + relative imports from the VFS.
    this.engineModules.set(
      "esbuild",
      createEsbuild(vol, () => this.process.cwd(), (spec, fromDir) => {
        // The engine's own resolver (relative + bare node_modules + exports/
        // imports), so esbuild bundles deps from the VFS. Not-found → null
        // (esbuild reports it); `core:` markers pass through (→ external).
        try {
          return this.resolve(spec, fromDir);
        } catch {
          return null;
        }
      },
      // An in-flight esbuild op refs the process (it's real async work running in
      // esbuild's own worker) so a spawned process boot (Vite) doesn't read
      // activeHandles===0 and exit mid-build. See engine-worker's idle watcher.
      { ref: () => this.process._ref(), unref: () => this.process._unref() }),
    );
    // rollup (PER-ENGINE, like esbuild): @rollup/browser has no fs, so wrap the
    // bundle to persist `write()` outputs to THIS volume — else Vite/Nitro's build
    // throws "Cannot access the file system (via fs.mkdir)". Overrides the global
    // `rollup` core module (engineModules is checked first in require()).
    this.engineModules.set(
      "rollup",
      createRollup(
        vol,
        () => this.process.cwd(),
        (spec, fromDir) => {
          try {
            return this.resolve(spec, fromDir);
          } catch {
            return null;
          }
        },
        { ref: () => this.process._ref(), unref: () => this.process._unref() },
      ),
    );
    // worker_threads (P14): a real `Worker` runs a VFS module over this volume —
    // the primitive napi-rs v3 addons need. The worker side (parentPort/
    // workerData) is installed by worker-thread-entry via setEngineModule.
    this.engineModules.set(
      "worker_threads",
      createWorkerThreads({ vol, getCwd: () => this.process.cwd(), getEnv: () => this.process.env, workerThreadFactory: opts.workerThreadFactory }),
    );
    // child_process (P7): `node` spawns go through a ProcessManager (only if a
    // worker factory was provided); shell commands go through a runner the
    // shell phase installs. Spawning `node` without a factory throws (loud).
    if (opts.engineWorkerFactory) {
      // Pass THIS engine's registry so a server a spawned worker hosts is mirrored
      // here (P14d cross-thread server bridge) → onServerReady → SW preview.
      this.processManager = new ProcessManager(vol, opts.engineWorkerFactory, { serverRegistry: this.serverRegistry });
    }
    const childProcess: FoundryChildProcess = createChildProcess({
      spawnNode: (args, runOpts) => {
        if (!this.processManager) {
          throw Object.assign(new Error("child_process.spawn('node'): no engineWorkerFactory configured"), { code: "ENOWORKER" });
        }
        return this.processManager.spawn("node", args, runOpts);
      },
      getCwd: () => this.process.cwd(),
      getEnv: () => this.process.env,
    });
    this.engineModules.set("child_process", childProcess);
    // P8 engine-specific modules: `module` (createRequire uses the resolver),
    // `wasi` (binds the VFS + stdio), and the napi-rs host (internal — used by
    // the package loader, not require()d).
    this.engineModules.set("module", createModule((dir) => this.makeRequire(dir)));
    this.engineModules.set(
      "wasi",
      createWasi(vol, (s) => this.process.stdout.write(s), (s) => this.process.stderr.write(s)),
    );
    this.napiHost = createNapiHost(vol, (s) => this.process.stdout.write(s), (s) => this.process.stderr.write(s));

    // P10: the shell + its command set, wired into child_process. `node` in the
    // shell runs through a fresh in-process engine over this same volume so its
    // output is captured as the command's stdout (not the terminal sink). The
    // installer seam is left unset for P11 to fill on `this.shellDeps`.
    this.shellDeps = {
      // Synchronous: all the work (executeCode/runFile) is synchronous, so a
      // script that completes synchronously returns a synchronous ShellResult —
      // which is what lets `execSync('node …')` work. The async `exec` path
      // awaits it transparently.
      runNode: (args, sctx) => {
        let out = "";
        let err = "";
        const child = new ScriptEngine(this.vol, {
          cwd: sctx.cwd,
          env: sctx.env,
          onStdout: (t) => (out += t),
          onStderr: (t) => (err += t),
          engineWorkerFactory: this.opts.engineWorkerFactory,
        });
        const proc = child.getProcess();
        try {
          if (args[0] === "-e" || args[0] === "--eval") {
            child.executeCode(args[1] ?? "", "/__eval__.js");
          } else {
            const file = args.find((a) => !a.startsWith("-"));
            if (!file) return { stdout: "", stderr: "node: no script file specified\n", exitCode: 1 };
            const abs = sctx.resolve(file);
            proc.argv = ["node", abs, ...args.slice(args.indexOf(file) + 1)];
            child.runFile(abs);
          }
          return { stdout: out, stderr: err, exitCode: proc.exitCode ?? 0 };
        } catch (e) {
          return { stdout: out, stderr: err + (e as Error).message + "\n", exitCode: 1 };
        }
      },
    };
    // P11: the in-browser npm installer fills the seam P10 left open, so
    // `npm`/`pnpm`/`yarn`/`bun install` light up. It resolves its `fetch`
    // lazily (constructing the engine never requires a transport).
    this.shellDeps.installer = new PackageInstaller({ fetchImpl: opts.fetchImpl, registry: opts.registry });
    this.shell = new Shell(vol, { cwd: opts.cwd, env: opts.env });
    registerShellCommands(this.shell, this.shellDeps);
    // child_process exec/non-node spawn now flow through the shell (P7 seam).
    childProcess.setShellRunner(async (command, _runOpts, onStdout, onStderr) => {
      const r = await this.shell.exec(command);
      if (r.stdout) onStdout(r.stdout);
      if (r.stderr) onStderr(r.stderr);
      return r.exitCode;
    });
    // child_process.execSync/spawnSync run the shell SYNCHRONOUSLY. Tier-1: the
    // sync command set runs in-thread. Tier-2: an async command (install /
    // git-remote) throws ERR_SYNC_ASYNC — when this engine has an exec-host
    // channel (worker mode), block on it while the main thread runs the command;
    // otherwise rethrow loudly (a main-thread engine cannot block).
    const tier2 = opts.execHostChannel ? createExecHostClient(opts.execHostChannel) : null;
    childProcess.setShellRunnerSync((command, runOpts) => {
      try {
        const r = this.shell.execSync(command, runOpts.input);
        return { stdout: r.stdout, stderr: r.stderr, status: r.exitCode };
      } catch (e) {
        if ((e as { code?: string }).code === "ERR_SYNC_ASYNC" && tier2) return tier2(command, runOpts);
        throw e;
      }
    });
    // This engine's shell serves tier-2 execSync for any `node` sub-processes it
    // spawns (the worker blocks on its exec channel; this thread runs the async
    // command on this shell against the shared volume).
    this.processManager?.setExecHost(this.shell);

    // Inject the Node globals that aren't ambient in the browser (Buffer, …).
    for (const [name, value] of Object.entries(ENGINE_GLOBALS)) this.globals.set(name, value);
    // The program's `console` must flow to this engine's stdout/stderr sinks
    // (so spawned processes + the terminal capture it), not devtools.
    this.globals.set("console", createConsole(this.process));
    // Inject the keep-alive-aware timer globals (same instance as
    // `require('timers')`). The browser's ambient setTimeout/setInterval don't
    // ref the process, so a program using the bare globals would otherwise
    // exit before its first timer fired; these do.
    this.globals.set("setTimeout", timers.setTimeout);
    this.globals.set("clearTimeout", timers.clearTimeout);
    this.globals.set("setInterval", timers.setInterval);
    this.globals.set("clearInterval", timers.clearInterval);
    this.globals.set("setImmediate", timers.setImmediate);
    this.globals.set("clearImmediate", timers.clearImmediate);
  }

  /** The engine's `process` (so a process worker can read `exitCode` + listen
   *  for `exit`). Same object `require('process')` returns. */
  getProcess(): FoundryProcess {
    return this.process;
  }

  /** This engine's server registry — the proxy (P12) + SDK (P14) dispatch HTTP
   *  requests to listening servers + enumerate live preview ports through it. */
  getServerRegistry(): ServerRegistry {
    return this.serverRegistry;
  }

  /** This engine's `ws` module (P6) — the WebSocket bridge (P14b,
   *  `createWsBridge`) opens in-engine client sockets through it to relay a
   *  previewed iframe's `window.WebSocket` to the app's `ws` server. It is the
   *  SAME instance the app's `require('ws')` returns, so both share this
   *  engine's ServerRegistry (the client finds the server). */
  getWsModule(): FoundryWs {
    return this.engineModules.get("ws") as FoundryWs;
  }

  /** This engine's ProcessManager (null when no `engineWorkerFactory` was given).
   *  The SDK (P14) spawns the user's `node` processes through it; its exec-host
   *  is already wired to this engine's shell (tier-2 execSync). */
  getProcessManager(): ProcessManager | null {
    return this.processManager;
  }

  /** The napi-rs wasm host (P8) — the package loader uses it to run native
   *  addons that ship as `wasm32-wasi` modules. */
  getNapiHost(): FoundryNapiHost {
    return this.napiHost;
  }

  /** The runtime's shell (P9 core + P10 commands) — the terminal drives this. */
  getShell(): Shell {
    return this.shell;
  }

  /** The shell's command deps — P11 sets `.installer` here to enable `npm
   *  install` without re-registering commands. */
  getShellDeps(): CommandDeps {
    return this.shellDeps;
  }

  /** Override an engine-bound module (`require(name)` returns `value` in this
   *  engine). Used by worker-thread-entry to install the worker-side
   *  `worker_threads` (parentPort/workerData) over the main-thread default. */
  setEngineModule(name: string, value: unknown): void {
    this.engineModules.set(name, value);
  }

  /** Inject/override a module-scope global (`Buffer`, `EventEmitter`, …). */
  setGlobal(name: string, value: unknown): void {
    if (name === "process") {
      this.process = value as FoundryProcess;
      this.engineModules.set("process", value); // keep require('process') in sync
    } else {
      this.globals.set(name, value);
    }
  }

  // ===== Resolution ========================================================

  /** Resolve a specifier (from `fromDir`) to an absolute VFS path or a core
   *  builtin marker `core:<name>`. Throws MODULE_NOT_FOUND otherwise. */
  resolve(specifier: string, fromDir = this.process.cwd ? (this.process.cwd as () => string)() : "/", requireCond = false): string {
    // `file://` URL specifiers (Node's `import(pathToFileURL(x).href)` — Vite
    // dynamically imports its bundled temp config via a file URL). Decode to the
    // absolute VFS path (drop the scheme + any `?query`/`#hash`) and resolve it.
    if (specifier.startsWith("file://")) {
      specifier = decodeURIComponent(specifier.slice("file://".length).split(/[?#]/)[0]);
    }
    if (hasCoreModule(specifier)) return `core:${specifier.replace(/^node:/, "")}`;
    if (specifier.startsWith("node:")) {
      throw this.notFound(specifier); // unknown builtin — loud, no fallback
    }
    // `#`-prefixed package-internal subpath imports (the package.json `imports`
    // field — the `#` analogue of `exports`). Resolved against the nearest
    // owning package.json walking up from `fromDir` (e.g. Vite 7 deps import
    // `#module-sync-enabled`). No silent fallthrough — unknown `#x` is loud.
    if (specifier.startsWith("#")) {
      const hit = this.resolveImports(specifier, fromDir);
      if (hit) return hit;
      throw this.notFound(specifier);
    }
    if (specifier.startsWith("/") || specifier.startsWith("./") || specifier.startsWith("../")) {
      const base = posixPath.resolve(fromDir, specifier);
      const hit = this.resolveAsFile(base) ?? this.resolveAsDirectory(base);
      if (hit) return hit;
      throw this.notFound(specifier);
    }
    const hit = this.resolveNodeModules(specifier, fromDir, requireCond);
    if (hit) return hit;
    throw this.notFound(specifier);
  }

  // Try `p`, then `p` + each extension.
  private resolveAsFile(p: string): string | null {
    if (this.vol.existsSync(p) && this.vol.statSync(p).isFile()) return p;
    for (const ext of EXTENSIONS) {
      if (this.vol.existsSync(p + ext) && this.vol.statSync(p + ext).isFile()) return p + ext;
    }
    return null;
  }

  // Try `p`'s package.json (main/exports), then `p/index.*`.
  private resolveAsDirectory(p: string, requireCond = false): string | null {
    if (!this.vol.existsSync(p) || !this.vol.statSync(p).isDirectory()) return null;
    const pkgPath = posixPath.join(p, "package.json");
    if (this.vol.existsSync(pkgPath)) {
      const pkg = JSON.parse(this.vol.readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
      const fromExports = this.resolveExportsField(pkg, ".", requireCond);
      if (fromExports) {
        const target = this.resolveAsFile(posixPath.join(p, fromExports));
        if (target) return target;
      }
      const main = (pkg.main as string) || (pkg.module as string);
      if (main) {
        const target = this.resolveAsFile(posixPath.join(p, main)) ?? this.resolveAsDirectory(posixPath.join(p, main));
        if (target) return target;
      }
    }
    return this.resolveAsFile(posixPath.join(p, "index"));
  }

  // Walk up `node_modules` directories from `fromDir` looking for the package.
  private resolveNodeModules(specifier: string, fromDir: string, requireCond = false): string | null {
    const { pkgName, subpath } = splitBareSpecifier(specifier);
    let dir = posixPath.resolve(fromDir);
    for (;;) {
      const pkgDir = posixPath.join(dir, "node_modules", pkgName);
      if (this.vol.existsSync(pkgDir)) {
        const pkgJsonPath = posixPath.join(pkgDir, "package.json");
        if (subpath === ".") {
          const hit = this.resolveAsDirectory(pkgDir, requireCond);
          if (hit) return this.canonicalPkgFile(pkgDir, pkgName, subpath, hit);
        } else if (this.vol.existsSync(pkgJsonPath)) {
          const pkg = JSON.parse(this.vol.readFileSync(pkgJsonPath, "utf8")) as Record<string, unknown>;
          const mapped = this.resolveExportsField(pkg, "./" + subpath, requireCond);
          const candidate = mapped ? posixPath.join(pkgDir, mapped) : posixPath.join(pkgDir, subpath);
          const hit = this.resolveAsFile(candidate) ?? this.resolveAsDirectory(candidate);
          if (hit) return this.canonicalPkgFile(pkgDir, pkgName, subpath, hit, (pkg.version as string) ?? "");
        } else {
          const candidate = posixPath.join(pkgDir, subpath);
          const hit = this.resolveAsFile(candidate) ?? this.resolveAsDirectory(candidate);
          if (hit) return this.canonicalPkgFile(pkgDir, pkgName, subpath, hit);
        }
      }
      const parent = posixPath.dirname(dir);
      if (parent === dir) return null; // reached root
      dir = parent;
    }
  }

  // Unify multiple on-disk COPIES of the same package@version to ONE module
  // instance. Nitro's build copies deps into `.output/server/node_modules`, so a
  // server import of `vue` can resolve to a different file than `/app/node_modules/vue`
  // — two `@vue/runtime-core` instances with mismatched module-private state
  // (appContext/propsCache), which crashes Vue SSR ("normalizePropsOptions"). The
  // FIRST resolved file for a given name@version+subpath wins; later copies reuse it.
  private pkgCanon = new Map<string, string>();
  private canonicalPkgFile(pkgDir: string, pkgName: string, subpath: string, file: string, knownVersion?: string): string {
    let version = knownVersion;
    if (version === undefined) {
      try { version = (JSON.parse(this.vol.readFileSync(posixPath.join(pkgDir, "package.json"), "utf8")) as { version?: string }).version ?? ""; } catch { version = ""; }
    }
    if (!version) return file; // unversioned → can't safely unify
    const key = `${pkgName}@${version}::${subpath}`;
    const existing = this.pkgCanon.get(key);
    if (existing) {
      try { if (this.vol.existsSync(existing)) return existing; } catch { /* fall through */ }
    }
    this.pkgCanon.set(key, file);
    return file;
  }

  // Resolve a `#`-prefixed package-internal import against the nearest owning
  // package.json `imports` map, walking up from `fromDir`. The mapped target is
  // either a path inside that package (`./…`) or a bare specifier (→ that
  // package's node_modules). Returns the resolved VFS path, or null.
  private resolveImports(specifier: string, fromDir: string): string | null {
    let dir = posixPath.resolve(fromDir);
    for (;;) {
      const pkgJsonPath = posixPath.join(dir, "package.json");
      if (this.vol.existsSync(pkgJsonPath)) {
        const pkg = JSON.parse(this.vol.readFileSync(pkgJsonPath, "utf8")) as Record<string, unknown>;
        if (pkg.imports) {
          let mapped: string | null = null;
          try {
            const out = resolveImportsField(pkg as never, specifier, { browser: true, conditions: ["default"] });
            mapped = out && out.length > 0 ? out[0] : null;
          } catch {
            mapped = null;
          }
          if (mapped) {
            // A relative target lives inside this package; a bare one resolves
            // through node_modules from this package's directory.
            if (mapped.startsWith("./") || mapped.startsWith("../") || mapped.startsWith("/")) {
              const abs = posixPath.resolve(dir, mapped);
              const hit = this.resolveAsFile(abs) ?? this.resolveAsDirectory(abs);
              if (hit) return hit;
            } else {
              const hit = this.resolveNodeModules(mapped, dir);
              if (hit) return hit;
            }
          }
        }
        // The first package.json found (with or without a matching import) is the
        // owning package — don't keep walking past it.
        break;
      }
      const parent = posixPath.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return null;
  }

  // Use `resolve.exports` to map a subpath through a package.json `exports`
  // field (conditions: import/require/default + browser/node). Returns the
  // first target, or null if no `exports` map / no match.
  private resolveExportsField(pkg: Record<string, unknown>, subpath: string, requireCond = false): string | null {
    if (!pkg.exports) return null;
    // Default is the `import`/browser condition (a native package like
    // `@node-rs/argon2-wasm32-wasi` exposes its loadable WASM build there, not
    // under `require` which points at a `.node` binding FNE can't load). The CJS
    // `require.resolve` PATH passes `requireCond` so a package's resolved *path*
    // matches Node's CJS resolver (e.g. rollup → dist/rollup.js), which
    // version-probing tools (Vite's `resolveDependencyVersion`) depend on.
    const tryCond = (require: boolean): string | null => {
      try {
        const out = resolveExports(pkg as never, subpath, { browser: true, require, conditions: ["default"] });
        return out && out.length > 0 ? out[0].replace(/^\.\//, "") : null;
      } catch {
        return null;
      }
    };
    if (!requireCond) return tryCond(false); // an `import` → just the import condition
    // A CJS `require()` matches the `require` condition (Node semantics) — so
    // `require('@colordx/core/plugins/hwb')` gets the `.cjs` whose `module.exports`
    // IS the plugin, not the `.mjs` whose export is `{ default: fn }`. BUT if the
    // `require` build is an unloadable native `.node` binding, prefer the loadable
    // `import` build (wasm/esm) — and if there's no `require` condition at all,
    // fall back to `import` too (require-of-ESM, e.g. nitropack/kit).
    const req = tryCond(true);
    if (req && !/\.node($|\?)/.test(req)) return req;
    return tryCond(false) ?? req;
  }

  private notFound(specifier: string): Error {
    const err = new Error(`Cannot find module '${specifier}'`) as Error & { code: string };
    err.code = "MODULE_NOT_FOUND";
    return err;
  }

  // ===== Loading + execution ==============================================

  // The `require` function handed to a module, bound to the module's directory.
  private makeRequire(fromDir: string, requireCond = true): ((id: string) => unknown) & { resolve: (id: string) => string; cache: Map<string, ModuleRecord> } {
    const require = (id: string): unknown => {
      // Engine-specific modules (process/fs/chokidar/…) bound to this volume —
      // checked before the shared registry. `node:` prefix is normalised.
      const norm = id.startsWith("node:") ? id.slice(5) : id;
      if (this.engineModules.has(norm)) return this.engineModules.get(norm);
      if (hasCoreModule(id)) return getCoreModule(id);
      // A CJS `require()` matches the `require` export condition (Node semantics);
      // the ESM-import shim (`__fp_require`) passes requireCond=false → `import`
      // condition. This is why `require('@colordx/core/plugins/hwb')` must get the
      // package's `.cjs` (module.exports = fn), not its `.mjs` ({default: fn}).
      const resolved = this.resolve(id, fromDir, requireCond);
      if (resolved.startsWith("core:")) return getCoreModule(resolved.slice(5));
      return this.loadModule(resolved);
    };
    // `require.resolve` is a PATH query, not a load. When a bare package is
    // genuinely installed in node_modules, return its REAL resolved path even if
    // FNE shadows it with a core polyfill (e.g. `rollup`/`esbuild`): tools read
    // the resolved package's `package.json` for its version (Vite's
    // `resolveDependencyVersion` does `path.resolve(require.resolve(dep),
    // '../../package.json')`). `require()`/`import` still get the polyfill — only
    // the resolved PATH points at the real install, matching Node's behaviour.
    require.resolve = (id: string): string => {
      const isBare = !id.startsWith("/") && !id.startsWith(".") && !id.startsWith("node:");
      if (isBare) {
        const real = this.resolveNodeModules(id, fromDir, /* requireCond */ true);
        if (real) return real;
      }
      return this.resolve(id, fromDir);
    };
    require.cache = this.cache;
    return require;
  }

  /** Load (or return cached) a module by its resolved absolute filename. */
  loadModule(filename: string): unknown {
    const cached = this.cache.get(filename);
    if (cached) return cached.exports;

    const record: ModuleRecord = { id: filename, filename, exports: {}, loaded: false };
    this.cache.set(filename, record); // cache before executing (circular deps)

    const raw = this.vol.readFileSync(filename, "utf8");
    if (filename.endsWith(".json")) {
      record.exports = JSON.parse(raw);
      record.loaded = true;
      return record.exports;
    }

    let code = needsTransform(filename) ? transformSync(raw, { loader: loaderForFile(filename), sourcefile: filename, format: "cjs" }).code : raw;
    if (isEsModule(code)) code = esmToCjs(code);
    else code = convertDynamicImports(code); // CJS can still use dynamic import() — route it to the engine loader

    this.execModule(code, record);
    record.loaded = true;
    return record.exports;
  }

  // Wrap source in the CJS function scope and run it.
  private execModule(code: string, record: ModuleRecord): void {
    code = stripUnreachableSourceMap(code);
    const dir = posixPath.dirname(record.filename);
    const module = { exports: record.exports as Record<string, unknown> };
    const require = this.makeRequire(dir);
    const importMeta = { url: "file://" + record.filename };

    // The CJS scope params + injected globals (Buffer, etc.). `__fp_require` is
    // the private name esmToCjs emits for converted imports — so a module that
    // declares its own `const require = createRequire(import.meta.url)` (valid
    // ESM) doesn't depend on the injected `require`. We OMIT any param a module
    // redeclares at top level (require/__filename/… or a global like `Buffer`),
    // which would otherwise throw "Identifier 'x' has already been declared".
    const shadowed = topLevelDeclaredNames(code);
    // ESM imports (static + dynamic) resolve under the `import` condition; the CJS
    // `require` above resolves under `require`.
    const importRequire = this.makeRequire(dir, /* requireCond */ false);
    const candidates: Array<[string, unknown]> = [
      ["exports", module.exports],
      ["require", require],
      ["module", module],
      ["__filename", record.filename],
      ["__dirname", dir],
      ["process", this.process],
      ["__import_meta", importMeta],
      // Static `import x from …` (emitted by esmToCjs as a __fp_require call).
      ["__fp_require", importRequire],
      // Dynamic `import(x)` → load via the engine, then shape the result like a
      // Node Module namespace (`.default` === exports) so consumers reading
      // `.default` work. The `new Promise` executor turns a synchronous resolve
      // failure into a rejection (Node's `import()` rejects, never throws sync).
      ["__fp_import", (spec: string) => new Promise((res) => res(importRequire(spec))).then(toDynamicImportNamespace)],
      ...[...this.globals.entries()],
    ];
    const params = candidates.filter(([name]) => !shadowed.has(name));
    const fn = new Function(...params.map(([name]) => name), code);
    fn(...params.map(([, value]) => value));
    record.exports = module.exports;
  }

  // ===== Public entry points ==============================================

  /** Run a source string as a module at `filename`, returning its exports. */
  executeCode(code: string, filename = "/__eval__.js"): unknown {
    const record: ModuleRecord = { id: filename, filename, exports: {}, loaded: false };
    let out = needsTransform(filename) ? transformSync(code, { loader: loaderForFile(filename), sourcefile: filename, format: "cjs" }).code : code;
    if (isEsModule(out)) out = esmToCjs(out);
    else out = convertDynamicImports(out); // CJS dynamic import() → engine loader
    this.execModule(out, record);
    return record.exports;
  }

  /** Require an absolute file (entry point). */
  runFile(filename: string): unknown {
    return this.loadModule(this.resolve(filename, posixPath.dirname(filename)));
  }

  /** Clear the module cache (e.g. before re-running an edited app). */
  clearCache(): void {
    this.cache.clear();
  }

  /** A persistent REPL — like `node`'s. `eval(code)` runs against a shared
   *  context that survives across calls and returns the value of the last
   *  expression. Top-level `const`/`let`/`var` are rewritten to assignments on
   *  the context (the standard REPL trick) so declared bindings persist. */
  createREPL(): { eval: (code: string) => unknown } {
    const ctx: Record<string, unknown> = {};
    const require = this.makeRequire(this.process.cwd ? (this.process.cwd as () => string)() : "/");
    return {
      eval: (code: string): unknown => {
        const prepared = prepareReplCode(code);
        // `with(ctx)` makes bare names read/write the persistent context.
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        const run = new Function("__ctx", "require", "process", `with (__ctx) { ${prepared} }`);
        return run(ctx, require, this.process);
      },
    };
  }
}


/** Split `@scope/pkg/sub/path` or `pkg/sub` into the package name + subpath. */
export function splitBareSpecifier(specifier: string): { pkgName: string; subpath: string } {
  const parts = specifier.split("/");
  if (specifier.startsWith("@")) {
    const pkgName = parts.slice(0, 2).join("/");
    const sub = parts.slice(2).join("/");
    return { pkgName, subpath: sub ? sub : "." };
  }
  const pkgName = parts[0];
  const sub = parts.slice(1).join("/");
  return { pkgName, subpath: sub ? sub : "." };
}

/** Convenience: build a volume-backed engine and run a string. */
export function executeCode(vol: MemoryVolume, code: string, opts?: EngineOptions): unknown {
  return new ScriptEngine(vol, opts).executeCode(code);
}
