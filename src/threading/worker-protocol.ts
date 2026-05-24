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
import type { VirtualRequest } from "../polyfills/net/server-registry";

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
  | { type: "signal"; signal: string }
  // CROSS-THREAD SERVER (P14d): a preview request the main thread routes INTO a
  // server the worker is hosting (its `listen(port)` registered in the worker's
  // own ServerRegistry). The worker dispatches it locally and streams the reply
  // back via http-head/http-chunk/http-end (same head→chunk→end protocol the SW
  // bridge uses, one thread-boundary deeper).
  | { type: "http-request"; reqId: number; port: number; req: VirtualRequest }
  // CROSS-THREAD WEBSOCKET (P14e): an iframe HMR socket reached the main thread's
  // remote ws proxy; main opens a logical connection `connId` into the worker's ws
  // server (`ws-open`), forwards iframe→server frames (`ws-send`), and a close.
  | { type: "ws-open"; connId: number; port: number; url: string; protocol: string }
  | { type: "ws-send"; connId: number; data: string | Uint8Array }
  | { type: "ws-close"; connId: number; code: number; reason: string }
  // VFS CHANGE FEED (P14e): the host forwards each main-thread file change so the
  // worker's VfsClient can drive fs.watch / the chokidar feed (dev-server HMR).
  | { type: "vfs-change"; path: string; event: "add" | "change" | "unlink" };

/** Sent from worker → main. */
export type WorkerToMain =
  | { type: "ready" } // worker booted, ready for "start"
  | { type: "stdout"; data: string }
  | { type: "stderr"; data: string }
  | { type: "exit"; code: number }
  | { type: "error"; message: string; stack?: string }
  // CROSS-THREAD SERVER (P14d): the worker announces a server it started so the
  // main thread can register a remote proxy in ITS registry (→ onServerReady →
  // the SW preview reaches it). `server-closed` tears that proxy down.
  | { type: "server-listening"; port: number }
  | { type: "server-closed"; port: number }
  // The streamed reply to an `http-request`, keyed by `reqId`.
  | { type: "http-head"; reqId: number; res: { statusCode: number; statusMessage: string; headers: Record<string, string> } }
  | { type: "http-chunk"; reqId: number; chunk: Uint8Array }
  | { type: "http-end"; reqId: number }
  | { type: "http-error"; reqId: number; message: string }
  // CROSS-THREAD WEBSOCKET (P14e): the worker announces a ws server it started so
  // main can register a remote ws proxy in ITS registry (HMR reaches it).
  | { type: "ws-listening"; port: number }
  | { type: "ws-closed"; port: number }
  // Per-connection frames flowing worker→main for connection `connId`.
  | { type: "ws-open-ack"; connId: number }
  | { type: "ws-msg"; connId: number; data: string | Uint8Array }
  | { type: "ws-conn-close"; connId: number; code: number; reason: string }
  | { type: "ws-conn-error"; connId: number; message: string };

/** VFS operations the worker proxies to the main thread over the sync-channel.
 *  Each is `{ op, args }` JSON; the response is the op's return value (or an
 *  error string the sync-channel turns into a thrown exception). */
export interface VfsRequest {
  op: string;
  args: unknown[];
}
