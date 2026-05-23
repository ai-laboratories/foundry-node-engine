/**
 * P8 integration — the remaining builtins through the engine.
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";

function run(files: Record<string, string>, entry: string) {
  const vol = new MemoryVolume();
  for (const [p, c] of Object.entries(files)) vol.writeFileSync(p, c);
  return new ScriptEngine(vol, { cwd: "/app" }).runFile(entry);
}

describe("P8 builtins through the engine", () => {
  it("require('vm') + require('diagnostics_channel') + require('tty')", () => {
    const out = run(
      {
        "/app/index.js": `
          const vm = require('vm');
          const dc = require('diagnostics_channel');
          const tty = require('tty');
          let got;
          dc.channel('x').subscribe((m) => { got = m; });
          dc.channel('x').publish(7);
          module.exports = { vm: vm.runInNewContext('1+1', {}), dc: got, tty: tty.isatty(1) };
        `,
      },
      "/app/index.js",
    ) as { vm: number; dc: number; tty: boolean };
    expect(out).toEqual({ vm: 2, dc: 7, tty: true });
  });

  it("require('module').createRequire resolves relative to a file", () => {
    const out = run(
      {
        "/app/index.js": `
          const { createRequire } = require('module');
          const req = createRequire('/app/index.js');
          module.exports = req('./helper').label;
        `,
        "/app/helper.js": `module.exports = { label: 'from-helper' };`,
      },
      "/app/index.js",
    );
    expect(out).toBe("from-helper");
  });

  it("require('wasi').WASI instantiates against the engine's VFS", () => {
    const out = run(
      {
        "/app/index.js": `
          const { WASI } = require('wasi');
          const w = new WASI({ args: ['x'], preopens: { '/': '/data' } });
          module.exports = typeof w.getImportObject().wasi_snapshot_preview1.fd_write;
        `,
      },
      "/app/index.js",
    );
    expect(out).toBe("function");
  });

  it("engine.getNapiHost() exposes the napi-rs wasm host", () => {
    const engine = new ScriptEngine(new MemoryVolume(), { cwd: "/app" });
    expect(typeof engine.getNapiHost().instantiateNapiModule).toBe("function");
  });
});
