import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";
describe("single-instance per package@version", () => {
  it("two on-disk copies of the same pkg@version share one module instance", () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/package.json", JSON.stringify({ name: "x", version: "1.0.0" }));
    // Copy A (hoisted) and copy B (nested under sub/) — same name@version, stateful.
    const pkg = JSON.stringify({ name: "stateful", version: "2.0.0", main: "index.js" });
    const body = `let n = 0; module.exports = { tick: () => ++n, get: () => n };`;
    for (const base of ["/app/node_modules/stateful", "/app/sub/node_modules/stateful"]) {
      vol.writeFileSync(base + "/package.json", pkg);
      vol.writeFileSync(base + "/index.js", body);
    }
    // main requires copy A; sub/consumer requires copy B — must be the SAME instance.
    vol.writeFileSync("/app/sub/consumer.js", `const s = require('stateful'); s.tick(); module.exports = s.get();`);
    vol.writeFileSync("/app/main.js", `const s = require('stateful'); s.tick(); const subN = require('./sub/consumer.js'); module.exports = s.get() + ':' + subN;`);
    // If unified: main tick→1, then consumer tick→2 on the SAME counter → "2:2".
    expect(new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.js")).toBe("2:2");
  });
});
