/**
 * worker-protocol — message shapes exchanged with process workers.
 * ================================================================
 *
 * A spawned Node "process" runs the ScriptEngine inside a Web Worker (browser)
 * / worker_thread (Node). The worker and the main thread talk over two
 * channels:
 *   - postMessage for async lifecycle events (output / exit / error / stdin),
 *     typed by `WorkerToMain` / `MainToWorker` here;
 *   - a SharedArrayBuffer sync-channel (P2) for synchronous VFS reads/writes,
 *     so the engine's `require`/`fs` work synchronously against the main
 *     thread's MemoryVolume.
 *   - a second SharedArrayBuffer sync-channel (P14, optional) for tier-2
 *     `execSync` — the worker blocks on it while the main thread runs an async
 *     shell command (npm install / git-remote). See `exec-host.ts`.
 */

import type { SyncChannelHandle } from "./sync-channel";

/** The init payload posted to a fresh engine worker (first `__fpInit` message):
 *  the VFS sync-channel it reads files over, and — when the host wires tier-2
 *  `execSync` — the exec sync-channel it blocks on for async commands. */
export interface WorkerInit {
  vfsChannel: SyncChannelHandle;
  execChannel?: SyncChannelHandle;
}

/** The job a process worker is spawned to run. */
export interface SpawnConfig {
  command: string; // "node"
  args: string[]; // ["server.js", ...]
  cwd: string;
  env: Record<string, string>;
}

/** Sent from main → worker. */
export type MainToWorker =
  | { type: "start"; config: SpawnConfig }
  | { type: "stdin"; data: string }
  | { type: "signal"; signal: string };

/** Sent from worker → main. */
export type WorkerToMain =
  | { type: "ready" } // worker booted, ready for "start"
  | { type: "stdout"; data: string }
  | { type: "stderr"; data: string }
  | { type: "exit"; code: number }
  | { type: "error"; message: string; stack?: string };

/** VFS operations the worker proxies to the main thread over the sync-channel.
 *  Each is `{ op, args }` JSON; the response is the op's return value (or an
 *  error string the sync-channel turns into a thrown exception). */
export interface VfsRequest {
  op: string;
  args: unknown[];
}
