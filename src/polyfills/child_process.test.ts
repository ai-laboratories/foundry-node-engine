/**
 * child_process tests (P7d). `node` sub-processes run end-to-end through the
 * engine's ProcessManager (real engine-in-worker, esbuild-bundled like P5);
 * shell-command paths (exec / non-node spawn / sync) throw the loud
 * "shell not available yet" error until the shell phase installs a runner.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";
import { createInlineWorker } from "@/threading/inline-worker";
import { createChildProcess } from "@/polyfills/child_process";
import { _disposeTransformWorker } from "@/transformer";

let engineWorkerSource = "";
beforeAll(() => {
  const entry = fileURLToPath(new URL("../threading/engine-worker.ts", import.meta.url));
  engineWorkerSource = buildSync({
    entryPoints: [entry], bundle: true, format: "cjs", platform: "node", target: "es2022",
    external: ["esbuild-wasm"], write: false,
  }).outputFiles[0].text;
});
afterAll(async () => {
  await _disposeTransformWorker();
});

describe("child_process.spawn('node') via the engine", () => {
  it("runs a node sub-process, captures stdout + exit code", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/child.js", `console.log("from child " + (6 * 7)); process.exit(0);`);
    vol.writeFileSync(
      "/app/index.js",
      `const { spawn } = require('child_process');
       module.exports = new Promise((resolve) => {
         const cp = spawn('node', ['child.js']);
         let out = '';
         cp.stdout.on('data', (d) => { out += d; });
         cp.on('exit', (code) => resolve({ out: out.trim(), code }));
       });`,
    );
    const engine = new ScriptEngine(vol, {
      cwd: "/app",
      engineWorkerFactory: () => createInlineWorker(engineWorkerSource),
    });
    const result = await (engine.runFile("/app/index.js") as Promise<{ out: string; code: number }>);
    expect(result.out).toContain("from child 42");
    expect(result.code).toBe(0);
  });
});

describe("shell-command paths (seam — installed at P9/P10)", () => {
  // Drive child_process directly with a stub spawnNode to isolate the seam.
  function cp() {
    return createChildProcess({
      spawnNode: () => {
        throw new Error("unused");
      },
      getCwd: () => "/app",
      getEnv: () => ({}),
    });
  }

  it("exec without a shell runner reports the loud error", async () => {
    const err = await new Promise<Error | null>((res) => cp().exec("ls -la", (e) => res(e)));
    expect((err as { code?: string })?.code).toBe("ENOSHELL");
  });

  it("spawning a non-node command without a shell throws ENOSHELL", () => {
    expect(() => cp().spawn("git", ["status"])).toThrow(/shell command runner not available/);
  });

  it("execSync / spawnSync throw ENOSHELL until a sync shell runner is installed", () => {
    expect(() => cp().execSync("ls")).toThrow(/synchronous shell runner not available/);
    expect(() => cp().spawnSync("ls")).toThrow(/synchronous shell runner not available/);
  });

  it("execSync runs the sync shell runner; Buffer by default, string with encoding; throws on non-zero", () => {
    const c = cp();
    c.setShellRunnerSync((command) =>
      command.includes("boom") ? { stdout: "", stderr: "nope\n", status: 1 } : { stdout: `ran: ${command}\n`, stderr: "", status: 0 },
    );
    const buf = c.execSync("echo hi");
    expect(typeof buf).not.toBe("string"); // a (FoundryNodeEngine) Buffer by default
    expect((buf as { toString(): string }).toString()).toBe("ran: echo hi\n");
    expect(c.execSync("echo hi", { encoding: "utf8" })).toBe("ran: echo hi\n");
    expect(() => c.execSync("boom")).toThrow(/Command failed/);
  });

  it("spawnSync returns a result object (status/stdout/stderr) and an error rather than throwing", () => {
    const c = cp();
    c.setShellRunnerSync((command) => {
      if (command.includes("async")) throw Object.assign(new Error("ERR_SYNC_ASYNC"), { code: "ERR_SYNC_ASYNC" });
      return { stdout: "ok\n", stderr: "", status: 0 };
    });
    const r = c.spawnSync("echo", ["ok"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("ok\n");
    const bad = c.spawnSync("npm", ["install", "async-pkg"]);
    expect(bad.status).toBeNull();
    expect(bad.error).toBeInstanceOf(Error);
  });

  it("a shell runner, once installed, handles non-node commands", async () => {
    const c = cp();
    c.setShellRunner(async (command, _opts, onStdout) => {
      onStdout(`ran: ${command}`);
      return 0;
    });
    const out = await new Promise<string>((resolve) => {
      const child = c.spawn("echo", ["hi"]);
      let acc = "";
      child.stdout.on("data", (d) => (acc += d));
      child.on("exit", () => resolve(acc));
    });
    expect(out).toBe("ran: echo hi");
  });
});
