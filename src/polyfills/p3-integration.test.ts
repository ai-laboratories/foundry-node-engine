/**
 * P3 integration — the core polyfills inside the engine.
 * ======================================================
 *
 * Runs real modules off the VFS that `require` the P3 builtins (events, buffer,
 * stream, util, path, assert) and use the injected globals (Buffer, process).
 * This is the P3 definition-of-done: an app can use the Node core surface
 * through the module system end-to-end.
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";

function run(files: Record<string, string>, entry: string, opts = {}) {
  const vol = new MemoryVolume();
  for (const [p, c] of Object.entries(files)) vol.writeFileSync(p, c);
  return new ScriptEngine(vol, { cwd: "/app", ...opts }).runFile(entry);
}

describe("P3 builtins through the engine", () => {
  it("require('events') + EventEmitter global both work", () => {
    const out = run(
      {
        "/app/index.js": `
          const { EventEmitter } = require('events');
          const bus = new EventEmitter();
          let got;
          bus.on('ping', (x) => { got = x; });
          bus.emit('ping', 42);
          module.exports = got;
        `,
      },
      "/app/index.js",
    );
    expect(out).toBe(42);
  });

  it("Buffer is a global and require('buffer') exposes it", () => {
    const out = run(
      {
        "/app/index.js": `
          const { Buffer: B } = require('buffer');
          module.exports = {
            globalHex: Buffer.from('AB').toString('hex'),
            reqEqual: B === Buffer,
          };
        `,
      },
      "/app/index.js",
    ) as { globalHex: string; reqEqual: boolean };
    expect(out.globalHex).toBe("4142");
    expect(out.reqEqual).toBe(true);
  });

  it("process reflects the engine cwd/env and require('process') === global", () => {
    const out = run(
      { "/app/index.js": "module.exports = { cwd: process.cwd(), env: process.env.K, same: require('process') === process };" },
      "/app/index.js",
      { env: { K: "v" } },
    ) as { cwd: string; env: string; same: boolean };
    expect(out).toEqual({ cwd: "/app", env: "v", same: true });
  });

  it("a Transform stream pipeline runs end-to-end", async () => {
    const out = run(
      {
        "/app/index.js": `
          const { Readable, Transform } = require('stream');
          module.exports = (async () => {
            const upper = new Transform({ transform(c,_e,cb){ cb(null, String(c).toUpperCase()); } });
            const collected = [];
            upper.on('data', (c) => collected.push(c));
            const done = new Promise((res) => upper.on('end', res));
            Readable.from(['a','b']).pipe(upper);
            await done;
            return collected.join('');
          })();
        `,
      },
      "/app/index.js",
    ) as Promise<string>;
    expect(await out).toBe("AB");
  });

  it("util.format + path.join + assert compose", () => {
    const out = run(
      {
        "/app/index.js": `
          const util = require('util');
          const path = require('path');
          const assert = require('assert');
          const msg = util.format('%s=%d', 'x', 5);
          assert.strictEqual(msg, 'x=5');
          module.exports = path.join('/a', 'b', '..', 'c') + ':' + msg;
        `,
      },
      "/app/index.js",
    );
    expect(out).toBe("/a/c:x=5");
  });
});
