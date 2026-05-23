/**
 * process — Node's `process` for FoundryNodeEngine.
 * ==========================================
 *
 * Engine-specific (cwd/env/output sinks differ per running app), so this is a
 * factory: `createProcess(opts)` builds one wired to the engine's stdout/stderr
 * sinks. It's an EventEmitter (apps listen for `exit`/`beforeExit`/`uncaught*`)
 * and exposes `stdout`/`stderr` as Writable streams + `stdin` as a Readable,
 * plus the metadata apps read at startup (platform/arch/version/env/argv) and
 * the timing helpers (`nextTick`, `hrtime`, `hrtime.bigint`, `uptime`).
 *
 * A standalone default `process` is also exported for `import 'process'` use
 * outside an engine; inside an engine the engine injects its own instance.
 */

import { EventEmitter } from "./events";
import { Writable, Readable } from "./stream";

export interface ProcessOptions {
  cwd?: string;
  env?: Record<string, string>;
  argv?: string[];
  onStdout?: (text: string) => void;
  onStderr?: (text: string) => void;
}

export interface FoundryProcess extends EventEmitter {
  env: Record<string, string>;
  argv: string[];
  argv0: string;
  execPath: string;
  platform: string;
  arch: string;
  version: string;
  versions: Record<string, string>;
  pid: number;
  ppid: number;
  title: string;
  exitCode: number;
  stdout: Writable;
  stderr: Writable;
  stdin: Readable;
  cwd(): string;
  chdir(dir: string): void;
  nextTick(fn: (...a: unknown[]) => void, ...args: unknown[]): void;
  hrtime: { (time?: [number, number]): [number, number]; bigint(): bigint };
  exit(code?: number): void;
  uptime(): number;
  memoryUsage(): { rss: number; heapTotal: number; heapUsed: number; external: number; arrayBuffers: number };
  emitWarning(warning: string | Error): void;
  umask(): number;
  // Keep-alive accounting: a spawned process stays alive while it has active
  // handles (a listening server, a pending interval). `_ref` on open, `_unref`
  // on close; the process worker exits when the count returns to 0 (or exit()).
  _ref(): void;
  _unref(): void;
  _activeHandles(): number;
  _onIdle(cb: () => void): void;
}

// Build a Writable for process.stdout/stderr. `write()` flushes to the sink
// SYNCHRONOUSLY (Node's stdout/stderr are effectively synchronous, and console
// output must appear in order, not deferred through the async stream queue).
// It still extends Writable so code that pipes to/from it keeps working.
function sinkStream(sink?: (text: string) => void): Writable {
  const stream = new Writable();
  stream.write = (chunk: unknown): boolean => {
    sink?.(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk as Uint8Array));
    return true;
  };
  return stream;
}

/** Construct a `process` object bound to the given options. */
export function createProcess(opts: ProcessOptions = {}): FoundryProcess {
  const emitter = new EventEmitter() as unknown as FoundryProcess;
  let cwd = opts.cwd ?? "/";
  const start = (globalThis.performance?.now?.() ?? 0) / 1000;

  emitter.env = { NODE_ENV: "development", PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/home/user", ...opts.env };
  emitter.argv = opts.argv ?? ["node", ""];
  emitter.argv0 = "node";
  emitter.execPath = "/usr/local/bin/node";
  emitter.platform = "linux";
  emitter.arch = "wasm32";
  emitter.version = "v20.0.0";
  emitter.versions = { node: "20.0.0", v8: "11.0.0", foundryNodeEngine: "0.0.0" };
  emitter.pid = 1;
  emitter.ppid = 0;
  emitter.title = "node";
  emitter.exitCode = 0;
  emitter.stdout = sinkStream(opts.onStdout);
  emitter.stderr = sinkStream(opts.onStderr);
  emitter.stdin = new Readable();

  emitter.cwd = () => cwd;
  emitter.chdir = (dir: string) => {
    // Resolve relative chdir against the current cwd (POSIX join, minimal).
    cwd = dir.startsWith("/") ? dir : (cwd === "/" ? "" : cwd) + "/" + dir;
  };
  emitter.nextTick = (fn, ...args) => queueMicrotask(() => fn(...args));

  // hrtime([prev]) → [s, ns] diff; hrtime.bigint() → ns as bigint.
  const hrtime = ((time?: [number, number]): [number, number] => {
    const now = globalThis.performance?.now?.() ?? 0; // ms
    const s = Math.floor(now / 1000);
    const ns = Math.floor((now % 1000) * 1e6);
    if (time) {
      let ds = s - time[0];
      let dns = ns - time[1];
      if (dns < 0) {
        ds -= 1;
        dns += 1e9;
      }
      return [ds, dns];
    }
    return [s, ns];
  }) as FoundryProcess["hrtime"];
  hrtime.bigint = () => BigInt(Math.floor((globalThis.performance?.now?.() ?? 0) * 1e6));
  emitter.hrtime = hrtime;

  emitter.exit = (code = 0) => {
    emitter.exitCode = code;
    emitter.emit("exit", code);
  };
  emitter.uptime = () => (globalThis.performance?.now?.() ?? 0) / 1000 - start;
  emitter.memoryUsage = () => ({ rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 });
  emitter.emitWarning = (warning) => emitter.emit("warning", warning instanceof Error ? warning : new Error(String(warning)));
  emitter.umask = () => 0o022;

  // Keep-alive accounting (see interface). `_onIdle` fires when the handle
  // count drops back to 0 after having been positive — that's the signal the
  // process worker uses to exit a server that's been closed.
  let activeHandles = 0;
  const idleCbs: Array<() => void> = [];
  emitter._ref = () => void activeHandles++;
  emitter._unref = () => {
    activeHandles = Math.max(0, activeHandles - 1);
    if (activeHandles === 0) for (const cb of idleCbs.splice(0)) cb();
  };
  emitter._activeHandles = () => activeHandles;
  emitter._onIdle = (cb) => {
    if (activeHandles === 0) cb();
    else idleCbs.push(cb);
  };

  return emitter;
}

/** Standalone default for `import 'process'` outside an engine. */
const process = createProcess();
export default process;
