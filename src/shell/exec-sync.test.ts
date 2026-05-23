/**
 * Synchronous shell execution (P10 hardening 2026-05-23) — backs
 * child_process.execSync/spawnSync.
 * ================================================================
 *
 * The sync command set runs synchronously (builtins/file-ops/text/git-local/
 * `node`, pipelines, redirects, `&&`/`||`, command-substitution); a genuinely
 * async command (git-remote / install) throws ERR_SYNC_ASYNC. Also drives it
 * end-to-end through the engine's `child_process.execSync`.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";
import { Shell } from "@/shell/shell";
import { FILE_OPS } from "@/shell/commands/file-ops";
import { TEXT } from "@/shell/commands/text";
import { packageManagers } from "@/shell/commands/pkg";
import { makeGit } from "@/shell/git/git-command";

let vol: MemoryVolume;
let sh: Shell;

beforeEach(() => {
  vol = new MemoryVolume();
  vol.mkdirSync("/repo", { recursive: true });
  sh = new Shell(vol, { cwd: "/repo" });
  sh.registerCommands({ ...FILE_OPS, ...TEXT });
  sh.registerCommands(packageManagers({}));
  sh.registerCommand("git", makeGit({ now: () => 1_700_000_000_000 }));
});

describe("Shell.execSync — synchronous command set", () => {
  it("runs builtins + file-ops synchronously", () => {
    vol.writeFileSync("/repo/a.txt", "alpha\n");
    expect(sh.execSync("echo hello").stdout).toBe("hello\n");
    expect(sh.execSync("cat a.txt").stdout).toBe("alpha\n");
    expect(sh.execSync("ls").stdout).toContain("a.txt");
  });
  it("handles pipelines, redirects, &&, and command substitution synchronously", () => {
    vol.writeFileSync("/repo/poem.txt", "one\ntwo\nthree\n");
    expect(sh.execSync("cat poem.txt | grep two").stdout).toBe("two\n");
    sh.execSync("echo saved > out.txt");
    expect(vol.readFileSync("/repo/out.txt", "utf8")).toBe("saved\n");
    expect(sh.execSync("true && echo yes").stdout).toBe("yes\n");
    expect(sh.execSync("echo $(echo nested)").stdout).toBe("nested\n");
  });
  it("runs git-local commands synchronously", () => {
    sh.execSync("git init");
    sh.execSync('git config user.name "T"');
    sh.execSync('git config user.email "t@x.io"');
    vol.writeFileSync("/repo/a.txt", "x\n");
    sh.execSync("git add a.txt");
    const c = sh.execSync('git commit -m "c1"');
    expect(c.exitCode).toBe(0);
    expect(sh.execSync("git rev-parse --abbrev-ref HEAD").stdout.trim()).toBe("main");
    expect(sh.execSync("git log --oneline").stdout).toContain("c1");
  });
  it("throws ERR_SYNC_ASYNC (tier-1 boundary) for genuinely-async commands", () => {
    // A bare `Shell.execSync` is tier-1 only: it runs the sync command set on
    // this thread and CANNOT run an async command (install / git-remote). Tier-2
    // (the worker-mode `Atomics.wait` blocking path) lives one level up — a
    // WORKER engine wired with an exec-host channel; see execsync-tier2.test.ts.
    expect(() => sh.execSync("git clone https://example.com/r.git")).toThrow(/SAB sync-channel/);
    expect(() => sh.execSync("npm install left-pad")).toThrow(/SAB sync-channel/);
  });
});

describe("engine child_process.execSync / spawnSync", () => {
  it("execSync runs a sync command from inside a program", () => {
    vol.writeFileSync(
      "/app/run.js",
      `
        const { execSync } = require('child_process');
        const fs = require('fs');
        const out = execSync('echo from-sync', { encoding: 'utf8' });
        fs.writeFileSync('/app/out.txt', out);
      `,
    );
    const engine = new ScriptEngine(vol, { cwd: "/app" });
    engine.runFile("/app/run.js");
    expect(vol.readFileSync("/app/out.txt", "utf8")).toBe("from-sync\n");
  });

  it("execSync('node -v') + a sync `node` script work in-process", () => {
    vol.writeFileSync("/app/child.js", "console.log('child says', 3 * 7);");
    vol.writeFileSync(
      "/app/run.js",
      `
        const { execSync } = require('child_process');
        const fs = require('fs');
        const v = execSync('node -v', { encoding: 'utf8' }).trim();
        const out = execSync('node child.js', { encoding: 'utf8' }).trim();
        fs.writeFileSync('/app/result.txt', v + '|' + out);
      `,
    );
    const engine = new ScriptEngine(vol, { cwd: "/app" });
    engine.runFile("/app/run.js");
    const [v, out] = vol.readFileSync("/app/result.txt", "utf8").split("|");
    expect(v).toMatch(/^v\d+/);
    expect(out).toBe("child says 21");
  });

  it("spawnSync returns a result object", () => {
    vol.writeFileSync(
      "/app/run.js",
      `
        const { spawnSync } = require('child_process');
        const fs = require('fs');
        const r = spawnSync('echo', ['hey'], { encoding: 'utf8' });
        fs.writeFileSync('/app/sp.txt', r.status + ':' + r.stdout.trim());
      `,
    );
    const engine = new ScriptEngine(vol, { cwd: "/app" });
    engine.runFile("/app/run.js");
    expect(vol.readFileSync("/app/sp.txt", "utf8")).toBe("0:hey");
  });
});
