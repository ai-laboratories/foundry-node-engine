/**
 * P10 integration — the command set through the ScriptEngine.
 * ===========================================================
 *
 * Asserts the engine wires the shell (P9 + P10) over its own volume, that the
 * `node` command runs a real script through the engine, and that
 * `child_process.exec` / non-`node` `spawn` now flow through the installed
 * shell-runner seam (P7) — the seam that threw `ENOSHELL` before P10.
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";
import { waitFor } from "@/testing/wait-for";

function engineWith(files: Record<string, string>) {
  const vol = new MemoryVolume();
  for (const [p, c] of Object.entries(files)) vol.writeFileSync(p, c);
  return { vol, engine: new ScriptEngine(vol, { cwd: "/app" }) };
}

describe("engine shell wiring", () => {
  it("getShell() runs the command set over the engine volume", async () => {
    const { engine } = engineWith({ "/app/a.txt": "alpha\n", "/app/b.txt": "beta\n" });
    const sh = engine.getShell();
    expect((await sh.exec("ls")).stdout).toBe("a.txt\nb.txt\n");
    expect((await sh.exec("cat a.txt | grep alpha")).stdout).toBe("alpha\n");
  });

  it("the `node` command runs a JS file and captures its stdout", async () => {
    const { engine } = engineWith({
      "/app/script.js": `console.log("hi from node", 1 + 2); process.exit(0);`,
    });
    const r = await engine.getShell().exec("node script.js");
    expect(r.stdout).toContain("hi from node 3");
    expect(r.exitCode).toBe(0);
  });

  it("`node -e` evaluates a snippet; `node -v` reports a version", async () => {
    const { engine } = engineWith({});
    expect((await engine.getShell().exec("node -v")).stdout).toMatch(/^v\d+/);
    const e = await engine.getShell().exec('node -e "console.log(40 + 2)"');
    expect(e.stdout).toContain("42");
  });

  it("git works over the engine volume", async () => {
    const { engine, vol } = engineWith({ "/app/readme.md": "hi\n" });
    const sh = engine.getShell();
    await sh.exec("git init");
    await sh.exec('git config user.name "Eng"');
    await sh.exec('git config user.email "e@x.io"');
    await sh.exec("git add readme.md");
    const c = await sh.exec('git commit -m "init"');
    expect(c.exitCode).toBe(0);
    expect(vol.existsSync("/app/.git/HEAD")).toBe(true);
    expect((await sh.exec("git log --oneline")).stdout).toContain("init");
  });
});

describe("child_process shell-runner seam (P7 → lit by P10)", () => {
  it("exec routes a shell command through the runner", async () => {
    const { engine, vol } = engineWith({
      "/app/run.js": `
        const { exec } = require('child_process');
        const fs = require('fs');
        exec('echo hello | grep hello', (err, stdout) => {
          fs.writeFileSync('/app/out.txt', 'got:' + stdout);
        });
      `,
    });
    engine.runFile("/app/run.js");
    // exec defers via macrotask — wait for the callback to write the file
    // (deterministic), not a fixed sleep.
    await waitFor(() => vol.existsSync("/app/out.txt"));
    expect(vol.readFileSync("/app/out.txt", "utf8")).toBe("got:hello\n");
  });

  it("spawn of a non-node command streams shell output through child_process", async () => {
    const { engine, vol } = engineWith({
      "/app/data.txt": "x\ny\nz\n",
      "/app/run.js": `
        const { spawn } = require('child_process');
        const fs = require('fs');
        const cp = spawn('wc', ['-l', 'data.txt']);
        let out = '';
        cp.stdout.on('data', (d) => { out += d; });
        cp.on('exit', (code) => { fs.writeFileSync('/app/result.txt', code + ':' + out.trim()); });
      `,
    });
    engine.runFile("/app/run.js");
    await waitFor(() => vol.existsSync("/app/result.txt"));
    expect(vol.readFileSync("/app/result.txt", "utf8")).toBe("0:3 data.txt");
  });
});
