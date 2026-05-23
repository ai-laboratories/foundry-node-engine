/**
 * child_process — Node's `child_process` for FoundryNodeEngine.
 * ======================================================
 *
 * `spawn('node', ['x.js'])` runs a real sub-process via P5's ProcessManager
 * (the engine in a worker, sharing the VFS). Everything that needs the SHELL —
 * `spawn('npm'/'git'/'ls', …)`, `exec`, `execFile`, the `*Sync` forms — is
 * routed through a pluggable **shell runner** that P9/P10 install via
 * `setShellRunner`. Until then those throw a clear, loud error (CR7) — no
 * silent failure.
 *
 * Engine-specific (binds the engine's ProcessManager + cwd/env).
 */

import { EventEmitter } from "./events";
import { Readable, Writable } from "./stream";
import { Buffer } from "./buffer";
import type { ProcessHandle } from "../threading/process-handle";

/** Async runner for a full shell command string (installed by P9/P10). */
export type ShellRunner = (
  command: string,
  opts: { cwd: string; env: Record<string, string> },
  onStdout: (s: string) => void,
  onStderr: (s: string) => void,
) => Promise<number>;

/** Synchronous runner backing `execSync`/`spawnSync` (installed by the engine).
 *  Runs the synchronous shell command set; throws `ERR_SYNC_ASYNC` for an async
 *  command (the engine's `Shell.execSync`). */
export type SyncShellRunner = (
  command: string,
  opts: { cwd: string; env: Record<string, string>; input: string },
) => { stdout: string; stderr: string; status: number };

export interface ChildProcessDeps {
  /** Spawn `node <args>` as a process worker. Throws if the engine has no
   *  worker factory configured (the SDK/P14 wires it; tests inject it). */
  spawnNode: (args: string[], opts: { cwd: string; env: Record<string, string> }) => ProcessHandle;
  getCwd: () => string;
  getEnv: () => Record<string, string>;
}

export function createChildProcess(deps: ChildProcessDeps) {
  let shellRunner: ShellRunner | null = null;
  let shellRunnerSync: SyncShellRunner | null = null;

  /** P9/P10 installs the async shell command runner here. */
  function setShellRunner(runner: ShellRunner): void {
    shellRunner = runner;
  }
  /** The engine installs the synchronous shell runner here (execSync/spawnSync). */
  function setShellRunnerSync(runner: SyncShellRunner): void {
    shellRunnerSync = runner;
  }

  /** Node's ChildProcess — stdout/stderr Readables, stdin Writable, lifecycle
   *  events (`spawn`/`exit`/`close`/`error`), pid + kill. */
  class ChildProcess extends EventEmitter {
    readonly stdout = new Readable();
    readonly stderr = new Readable();
    readonly stdin = new Writable();
    pid: number | undefined;
    exitCode: number | null = null;
    killer: (() => void) | null = null;

    // Wire this ChildProcess to a P5 ProcessHandle (a `node` sub-process).
    bindHandle(handle: ProcessHandle): void {
      this.pid = handle.pid;
      this.killer = () => handle.kill();
      handle.on("output", (d) => this.stdout.push(d as string));
      handle.on("error", (d) => this.stderr.push(d as string));
      handle.on("exit", (code) => this.finish(code as number));
      queueMicrotask(() => this.emit("spawn"));
    }

    // Wire this ChildProcess to the shell runner. The `starter` is invoked on a
    // microtask so the caller's `stdout`/`exit` listeners attach BEFORE any
    // output is pushed (otherwise a fast runner would finish before they're on).
    bindShell(starter: () => Promise<number>): void {
      this.pid = Math.floor(1000 + Math.random() * 9000);
      // A macrotask (not microtask) so the caller's listeners AND the Readable's
      // flowing state are fully settled before the runner pushes any output.
      setTimeout(() => {
        starter().then(
          (code) => this.finish(code),
          (err: Error) => {
            this.stderr.push(String(err.message));
            this.emit("error", err);
            this.finish(1);
          },
        );
      });
    }

    finish(code: number): void {
      this.exitCode = code;
      this.stdout.push(null);
      this.stderr.push(null);
      this.emit("exit", code, null);
      this.emit("close", code, null);
    }

    kill(_signal?: string): boolean {
      this.killer?.();
      return true;
    }
  }

  // Throw when a shell command is requested but no runner is installed yet.
  function requireShell(): ShellRunner {
    if (!shellRunner) {
      throw Object.assign(
        new Error("child_process: shell command runner not available yet (installed by the shell phase) — only `node` can be spawned"),
        { code: "ENOSHELL" },
      );
    }
    return shellRunner;
  }

  function spawn(command: string, args: string[] = [], opts: { cwd?: string; env?: Record<string, string> } = {}): ChildProcess {
    const cp = new ChildProcess();
    const runOpts = { cwd: opts.cwd ?? deps.getCwd(), env: opts.env ?? deps.getEnv() };
    if (command === "node" || command.endsWith("/node")) {
      cp.bindHandle(deps.spawnNode(args, runOpts));
    } else {
      // Non-node command → the shell. `command args` becomes one command line.
      const line = [command, ...args].join(" ");
      const runner = requireShell();
      cp.bindShell(() => runner(line, runOpts, (s) => cp.stdout.push(s), (s) => cp.stderr.push(s)));
    }
    return cp;
  }

  function fork(modulePath: string, args: string[] = [], opts: { cwd?: string; env?: Record<string, string> } = {}): ChildProcess {
    // fork = spawn node on a module (IPC channel is wired with full process
    // IPC at P14; the stdio + lifecycle work now).
    return spawn("node", [modulePath, ...args], opts);
  }

  type ExecCb = (err: Error | null, stdout: string, stderr: string) => void;
  function exec(command: string, optsOrCb?: { cwd?: string; env?: Record<string, string> } | ExecCb, cb?: ExecCb): ChildProcess {
    const callback = (typeof optsOrCb === "function" ? optsOrCb : cb) as ExecCb | undefined;
    const opts = (typeof optsOrCb === "object" ? optsOrCb : {}) as { cwd?: string; env?: Record<string, string> };
    const cp = new ChildProcess();
    let out = "";
    let err = "";
    cp.stdout.on("data", (d) => (out += d));
    cp.stderr.on("data", (d) => (err += d));
    try {
      const runner = requireShell();
      cp.on("exit", (code) => callback?.((code as number) === 0 ? null : Object.assign(new Error(`Command failed: ${command}`), { code }), out, err));
      cp.bindShell(() => runner(command, { cwd: opts.cwd ?? deps.getCwd(), env: opts.env ?? deps.getEnv() }, (s) => cp.stdout.push(s), (s) => cp.stderr.push(s)));
    } catch (e) {
      queueMicrotask(() => callback?.(e as Error, "", String((e as Error).message)));
    }
    return cp;
  }

  function execFile(file: string, args: string[] = [], optsOrCb?: unknown, cb?: ExecCb): ChildProcess {
    return exec([file, ...args].join(" "), optsOrCb as never, cb);
  }

  // Synchronous forms run the shell through the synchronous runner. Buffer by
  // default; a string when `encoding` is set (Node's contract).
  type SyncOpts = { cwd?: string; env?: Record<string, string>; input?: string; encoding?: string };
  function requireShellSync(api: string): SyncShellRunner {
    if (!shellRunnerSync) {
      throw Object.assign(new Error(`child_process.${api}: synchronous shell runner not available`), { code: "ENOSHELL" });
    }
    return shellRunnerSync;
  }
  const encodeOut = (s: string, opts: SyncOpts): string | Buffer => (opts.encoding ? s : Buffer.from(s));

  // execSync THROWS on a non-zero exit (Node's contract); the error carries
  // status/stdout/stderr. An async command surfaces as a thrown ERR_SYNC_ASYNC.
  function execSync(command: string, opts: SyncOpts = {}): string | Buffer {
    const run = requireShellSync("execSync");
    const r = run(command, { cwd: opts.cwd ?? deps.getCwd(), env: opts.env ?? deps.getEnv(), input: opts.input ?? "" });
    if (r.status !== 0) {
      throw Object.assign(new Error(`Command failed: ${command}\n${r.stderr}`), {
        status: r.status,
        code: r.status,
        stdout: encodeOut(r.stdout, opts),
        stderr: encodeOut(r.stderr, opts),
      });
    }
    return encodeOut(r.stdout, opts);
  }

  // spawnSync RETURNS an error rather than throwing (Node's contract).
  function spawnSync(command: string, args: string[] = [], opts: SyncOpts = {}) {
    const run = requireShellSync("spawnSync");
    const line = [command, ...args].join(" ");
    try {
      const r = run(line, { cwd: opts.cwd ?? deps.getCwd(), env: opts.env ?? deps.getEnv(), input: opts.input ?? "" });
      const stdout = encodeOut(r.stdout, opts);
      const stderr = encodeOut(r.stderr, opts);
      return { pid: Math.floor(1000 + Math.random() * 9000), status: r.status, signal: null, stdout, stderr, output: [null, stdout, stderr], error: undefined as Error | undefined };
    } catch (e) {
      const stderr = encodeOut(String((e as Error).message), opts);
      return { pid: undefined, status: null, signal: null, stdout: encodeOut("", opts), stderr, output: [null, encodeOut("", opts), stderr], error: e as Error };
    }
  }

  return { spawn, fork, exec, execFile, execSync, spawnSync, ChildProcess, setShellRunner, setShellRunnerSync, Buffer };
}

export type FoundryChildProcess = ReturnType<typeof createChildProcess>;
