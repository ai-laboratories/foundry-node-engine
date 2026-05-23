/**
 * process-handle — the object returned by ProcessManager.spawn().
 * ===============================================================
 *
 * A Node-`ChildProcess`-flavoured handle over a process worker: it emits
 * `output` (stdout), `error` (stderr), `exit` (code), exposes `pid`, `kill()`,
 * a `completion` promise that resolves with the exit code, and `write()` to
 * feed stdin. The SDK + child_process polyfill build on this.
 */

import { EventEmitter } from "../polyfills/events";
import type { InlineWorkerHandle } from "./inline-worker";

export type ProcessState = "starting" | "running" | "exited";

export class ProcessHandle extends EventEmitter {
  readonly pid: number;
  state: ProcessState = "starting";
  exitCode: number | null = null;
  // Resolves with the exit code once the process finishes.
  readonly completion: Promise<number>;
  private resolveCompletion!: (code: number) => void;
  private worker: InlineWorkerHandle | null = null;
  private stop: (() => void) | null = null;

  constructor(pid: number) {
    super();
    this.pid = pid;
    this.completion = new Promise<number>((res) => (this.resolveCompletion = res));
  }

  /** Wire the handle to its worker + the VFS-server stop fn (ProcessManager). */
  attach(worker: InlineWorkerHandle, stop: () => void): void {
    this.worker = worker;
    this.stop = stop;
    this.state = "running";
    this.emit("spawn");
  }

  /** Internal: dispatch a worker→main lifecycle message. */
  handleMessage(msg: { type: string; data?: string; code?: number; message?: string }): void {
    switch (msg.type) {
      case "stdout":
        this.emit("output", msg.data);
        break;
      case "stderr":
        this.emit("error", msg.data);
        break;
      case "error":
        this.emit("error", msg.message);
        break;
      case "exit":
        this.markExited(msg.code ?? 0);
        break;
    }
  }

  private markExited(code: number): void {
    if (this.state === "exited") return;
    this.state = "exited";
    this.exitCode = code;
    this.stop?.(); // tear down the VFS server
    void this.worker?.terminate();
    this.emit("exit", code);
    this.resolveCompletion(code);
  }

  /** Send data to the process's stdin. */
  write(data: string): void {
    this.worker?.postMessage({ type: "stdin", data });
  }

  /** Terminate the process (SIGKILL-equivalent). */
  kill(_signal = "SIGTERM"): void {
    this.markExited(137); // 128 + SIGKILL(9)
  }
}
