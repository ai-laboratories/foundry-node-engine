/**
 * exec-host — make an ASYNC shell command run synchronously from a worker.
 * ========================================================================
 *
 * `child_process.execSync('npm install x')` must BLOCK until the command
 * finishes. Tier-1 (the synchronous command set, `Shell.execSync`) handles
 * builtins / file-ops / git-local / `node`; a genuinely async command (install,
 * git-remote, `npm run`) returns a Promise, which a single thread can't await
 * synchronously without deadlocking — so `Shell.execSync` throws
 * `ERR_SYNC_ASYNC` (CR7, loud).
 *
 * Tier-2 closes that gap exactly like the VFS bridge (`vfs-bridge.ts`): the
 * source-of-truth thread runs the async shell, and a worker blocks on a
 * SharedArrayBuffer sync-channel until it answers.
 *
 *   - `startExecHost` (main thread): serves async commands against the real
 *     shell using the ASYNC channel server (`Atomics.waitAsync`) — the main
 *     thread can't block. Returns a stop fn.
 *   - `createExecHostClient` (worker): a synchronous `SyncShellRunner` that
 *     sends the command over the channel and blocks (legal in a worker) for the
 *     `{ stdout, stderr, status }` result.
 *
 * This is the worker-mode blocking path the `assertSync` comment promised. It's
 * only wired into a WORKER engine (where `Atomics.wait` is legal); a main-thread
 * engine keeps throwing `ERR_SYNC_ASYNC` loudly, since it cannot block.
 */

import { SyncChannelController, serveSyncChannelAsync, encodeText, decodeText, type SyncChannelHandle } from "./sync-channel";
import type { SyncShellRunner } from "../polyfills/child_process";

/** Async shell the host serves with — satisfied by `Shell`. Decoupled to an
 *  interface so ProcessManager needn't import the shell module. */
export interface AsyncExecShell {
  exec(line: string, stdin?: string): Promise<{ stdout: string; stderr: string; exitCode: number }>;
  /** Point the shell at the caller's cwd/env before running the command. */
  setContext(cwd: string, env: Record<string, string>): void;
}

interface ExecRequest {
  command: string;
  cwd: string;
  env: Record<string, string>;
  input: string;
}
interface ExecResponse {
  stdout: string;
  stderr: string;
  status: number;
}

/**
 * Main-thread side. Serve async shell commands to a blocking worker controller.
 * Each request carries the caller's command + cwd/env/stdin; the response is the
 * command's `{ stdout, stderr, status }`. A throw inside the command (not a
 * non-zero exit) is surfaced as status 1 with the message on stderr — never a
 * silent hang. Returns a stop fn.
 */
export function startExecHost(shell: AsyncExecShell, handle: SyncChannelHandle): () => void {
  return serveSyncChannelAsync(handle, async (reqBytes) => {
    const req = JSON.parse(decodeText(reqBytes)) as ExecRequest;
    shell.setContext(req.cwd, req.env);
    try {
      const r = await shell.exec(req.command, req.input);
      const res: ExecResponse = { stdout: r.stdout, stderr: r.stderr, status: r.exitCode };
      return encodeText(JSON.stringify(res));
    } catch (e) {
      const res: ExecResponse = { stdout: "", stderr: `${(e as Error).message}\n`, status: 1 };
      return encodeText(JSON.stringify(res));
    }
  });
}

/**
 * Worker side. A synchronous `SyncShellRunner` that blocks on the channel —
 * used as the `ERR_SYNC_ASYNC` fallback for `execSync`/`spawnSync` of async
 * commands. Blocking is legal here (we're inside a worker).
 */
export function createExecHostClient(handle: SyncChannelHandle): SyncShellRunner {
  const ctrl = new SyncChannelController(handle);
  return (command, opts) => {
    const req: ExecRequest = { command, cwd: opts.cwd, env: opts.env, input: opts.input };
    const resBytes = ctrl.request(encodeText(JSON.stringify(req)));
    return JSON.parse(decodeText(resBytes)) as ExecResponse;
  };
}
