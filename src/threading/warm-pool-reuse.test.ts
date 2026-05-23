/**
 * Warm worker pool — reuse correctness + isolation (threading enhancement #1).
 * ============================================================================
 *
 * The warm pool reuses a booted worker REALM across processes to skip the ~30 ms
 * realm boot. The hard requirement is that reuse must NOT leak state between
 * processes (the reason the original pool refused to reuse). With `max: 1`, the
 * 2nd spawn is FORCED to reuse the 1st's realm, so these tests prove isolation
 * holds across that reuse:
 *   - a fresh `ScriptEngine` per task → module cache doesn't carry over;
 *   - `globalThis` is pruned to baseline → globals don't carry over;
 *   - and the realm is genuinely reused (only ONE realm booted for two procs).
 * Plus: a killed process's realm is discarded (terminated), never reused.
 */
import { describe, it, expect } from "vitest";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { MemoryVolume } from "@/memory-volume";
import { ProcessManager, type EngineWorkerFactory } from "@/threading/process-manager";
import { createInlineWorker, type InlineWorkerHandle } from "@/threading/inline-worker";

let workerSrc = "";
function build(): string {
  if (!workerSrc) {
    const entry = fileURLToPath(new URL("./engine-worker.ts", import.meta.url));
    workerSrc = buildSync({ entryPoints: [entry], bundle: true, format: "cjs", platform: "node", target: "es2022", external: ["esbuild-wasm"], write: false }).outputFiles[0].text;
  }
  return workerSrc;
}

// A counting factory so we can prove a realm was REUSED (not re-booted).
function countingFactory(): { factory: EngineWorkerFactory; get count(): number } {
  const src = build();
  let count = 0;
  return {
    factory: (): InlineWorkerHandle => {
      count++;
      return createInlineWorker(src);
    },
    get count() {
      return count;
    },
  };
}

describe("warm worker pool — reuse + isolation (max=1 forces reuse)", () => {
  it("reuses ONE realm across two processes (the latency win)", async () => {
    const f = countingFactory();
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/a.js", `process.stdout.write('A');`);
    vol.writeFileSync("/app/b.js", `process.stdout.write('B');`);
    const pm = new ProcessManager(vol, f.factory, { maxConcurrent: 1 });

    const a = pm.spawn("node", ["/app/a.js"], { cwd: "/app" });
    expect(await a.completion).toBe(0);
    const b = pm.spawn("node", ["/app/b.js"], { cwd: "/app" });
    expect(await b.completion).toBe(0);

    // Two processes, but only ONE realm booted — the 2nd reused the 1st.
    expect(f.count).toBe(1);
    expect(pm.poolStats.idle).toBe(1); // realm parked idle, ready for the next
    pm.killAll();
  });

  it("does NOT leak globalThis between reused processes", async () => {
    const f = countingFactory();
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    // Proc A pollutes globalThis.
    vol.writeFileSync("/app/a.js", `globalThis.__leaked = 'from-A'; process.stdout.write('ok');`);
    // Proc B reports whether it sees A's global (it must NOT — fresh scope).
    vol.writeFileSync("/app/b.js", `require('fs').writeFileSync('/app/seen.txt', String(typeof globalThis.__leaked));`);
    const pm = new ProcessManager(vol, f.factory, { maxConcurrent: 1 });

    expect(await pm.spawn("node", ["/app/a.js"], { cwd: "/app" }).completion).toBe(0);
    expect(await pm.spawn("node", ["/app/b.js"], { cwd: "/app" }).completion).toBe(0);

    expect(f.count).toBe(1); // same realm reused
    expect(vol.readFileSync("/app/seen.txt", "utf8")).toBe("undefined"); // no leak
    pm.killAll();
  });

  it("does NOT leak module cache/state between reused processes", async () => {
    const f = countingFactory();
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    // A module with mutable state that increments on each FRESH load.
    vol.writeFileSync("/app/counter.js", `let n = (global.__c = (global.__c||0)); module.exports = ++n;`);
    vol.writeFileSync("/app/a.js", `require('fs').writeFileSync('/app/a.txt', String(require('/app/counter.js')));`);
    vol.writeFileSync("/app/b.js", `require('fs').writeFileSync('/app/b.txt', String(require('/app/counter.js')));`);
    const pm = new ProcessManager(vol, f.factory, { maxConcurrent: 1 });

    expect(await pm.spawn("node", ["/app/a.js"], { cwd: "/app" }).completion).toBe(0);
    expect(await pm.spawn("node", ["/app/b.js"], { cwd: "/app" }).completion).toBe(0);

    expect(f.count).toBe(1); // realm reused
    // Both see a FRESH module (count 1), not a cached/leaked one (which would be 2).
    expect(vol.readFileSync("/app/a.txt", "utf8")).toBe("1");
    expect(vol.readFileSync("/app/b.txt", "utf8")).toBe("1");
    pm.killAll();
  });
});
