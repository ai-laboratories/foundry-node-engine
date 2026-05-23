/**
 * exec-host (P14 W4) — tier-2 `execSync`: a worker blocks on the SAB channel
 * while the MAIN thread runs an async shell command.
 * ==========================================================================
 *
 * Isolates the channel mechanism across two REAL threads: the test thread runs
 * `startExecHost` against an async Shell (a registered command that resolves a
 * Promise + writes the VFS); a spawned worker calls `createExecHostClient`,
 * which blocks via `Atomics.wait` until the host answers. Proves the blocking
 * round-trip carries `{ stdout, stderr, status }`, honours cwd/env, and that a
 * command throw surfaces as status 1 (never a silent hang).
 *
 * The worker is esbuild-bundled (the test-time equivalent of production's
 * worker chunk), the same pattern the ProcessManager/napi suites use.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { buildSync } from "esbuild";
import { MemoryVolume } from "@/memory-volume";
import { Shell } from "@/shell/shell";
import { createSyncChannel } from "@/threading/sync-channel";
import { startExecHost } from "@/threading/exec-host";
import { createInlineWorker } from "@/threading/inline-worker";

// A worker that builds the blocking client, runs the command it's told to, and
// posts back the `{ stdout, stderr, status }` result. Bundled once per suite.
let clientWorkerSource = "";
beforeAll(() => {
  const resolveDir = dirname(fileURLToPath(new URL("./exec-host.ts", import.meta.url)));
  clientWorkerSource = buildSync({
    stdin: {
      contents: `
        import { parentPort } from "node:worker_threads";
        import { createExecHostClient } from "./exec-host";
        parentPort.on("message", (m) => {
          if (!m || !m.__fpInit) return;
          const { handle, command, cwd } = m.__fpInit;
          const run = createExecHostClient(handle);
          try {
            parentPort.postMessage({ ok: true, result: run(command, { cwd, env: { TInjected: "yes" }, input: "" }) });
          } catch (e) {
            parentPort.postMessage({ ok: false, message: String(e && e.message) });
          }
        });
      `,
      resolveDir,
      loader: "ts",
    },
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "es2022",
    write: false,
  }).outputFiles[0].text;
});

// Build a shell with an async command that resolves a Promise (so tier-1 can't
// run it synchronously) — the realistic shape of install / git-remote.
function asyncShell(vol: MemoryVolume): Shell {
  const sh = new Shell(vol, { cwd: "/app" });
  sh.registerCommand("asyncgreet", async (args, ctx) => {
    await Promise.resolve(); // genuinely async — a Promise tier-1 would reject
    ctx.vol.writeFileSync("/app/marker.txt", `greeted ${args[0]} in ${ctx.env.TInjected ?? "?"}\n`);
    return { stdout: `hello ${args[0]} from ${sh.cwd}\n`, stderr: "", exitCode: 0 };
  });
  sh.registerCommand("boom", async () => {
    await Promise.resolve();
    throw new Error("command blew up");
  });
  return sh;
}

function runInWorker(handle: ReturnType<typeof createSyncChannel>, command: string, cwd: string): Promise<{ ok: boolean; result?: { stdout: string; stderr: string; status: number }; message?: string }> {
  return new Promise((resolve) => {
    const w = createInlineWorker(clientWorkerSource, { handle, command, cwd });
    w.onMessage((m) => {
      void w.terminate();
      resolve(m as never);
    });
  });
}

describe("exec-host tier-2 — async command, sync from a worker", () => {
  it("a worker's blocking call runs an async command on the host + gets its output", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    const handle = createSyncChannel();
    const stop = startExecHost(asyncShell(vol), handle);

    const r = await runInWorker(handle, "asyncgreet World", "/app");
    stop();

    expect(r.ok).toBe(true);
    expect(r.result!.status).toBe(0);
    expect(r.result!.stdout).toBe("hello World from /app\n");
    // The async command actually ran on the host (wrote the MAIN volume) and saw
    // the caller's cwd + env.
    expect(vol.readFileSync("/app/marker.txt", "utf8")).toBe("greeted World in yes\n");
  });

  it("a command throw surfaces as status 1 with the message — never a hang", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    const handle = createSyncChannel();
    const stop = startExecHost(asyncShell(vol), handle);

    const r = await runInWorker(handle, "boom", "/app");
    stop();

    expect(r.ok).toBe(true);
    expect(r.result!.status).toBe(1);
    expect(r.result!.stderr).toContain("command blew up");
  });
});
