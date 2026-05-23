/**
 * P4 integration — fs + shims through the engine.
 * ===============================================
 *
 * Runs a module off the VFS that requires fs/fs.promises/chokidar/readdirp and
 * operates on the same volume the engine reads its source from. This is the P4
 * DoD: an app uses the Node filesystem surface end-to-end through the engine.
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";

describe("P4 fs through the engine", () => {
  it("require('fs') reads + writes the engine's own volume", () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/index.js", `
      const fs = require('fs');
      fs.writeFileSync('/app/out.txt', 'written by the app');
      module.exports = fs.readFileSync('/app/out.txt', 'utf8');
    `);
    const out = new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/index.js");
    expect(out).toBe("written by the app");
    // The write is visible on the host volume (same MemoryVolume).
    expect(vol.readFileSync("/app/out.txt", "utf8")).toBe("written by the app");
  });

  it("fs.promises + node:fs alias + relative paths via process.cwd", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/index.js", `
      const fs = require('node:fs');
      module.exports = (async () => {
        await fs.promises.mkdir('data', { recursive: true });   // relative to cwd
        await fs.promises.writeFile('data/x.json', JSON.stringify({ ok: 1 }));
        const txt = await fs.promises.readFile('/app/data/x.json', 'utf8');
        return JSON.parse(txt).ok;
      })();
    `);
    const out = await (new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/index.js") as Promise<number>);
    expect(out).toBe(1);
  });

  it("require('readdirp') walks the volume", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/a.js", "1");
    vol.writeFileSync("/app/lib/b.js", "2");
    vol.writeFileSync("/app/index.js", `
      const readdirp = require('readdirp');
      module.exports = readdirp.promise('/app').then((es) => es.map((e) => e.path).filter((p) => !p.startsWith('index')).sort());
    `);
    const out = await (new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/index.js") as Promise<string[]>);
    expect(out).toEqual(["a.js", "lib/b.js"]);
  });
});
