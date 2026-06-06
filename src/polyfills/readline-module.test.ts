/**
 * P8a tests — readline / tty / repl / module.
 */
import { describe, it, expect, vi } from "vitest";
import { createInterface } from "@/polyfills/readline";
import tty from "@/polyfills/tty";
import repl from "@/polyfills/repl";
import { createModule } from "@/polyfills/module";
import { registerBuiltins } from "@/polyfills/register-builtins";
import { Readable } from "@/polyfills/stream";

describe("readline", () => {
  it("emits a 'line' event per input line", async () => {
    const input = new Readable();
    const lines: string[] = [];
    const rl = createInterface({ input });
    rl.on("line", (l) => lines.push(l as string));
    input.push("hello\nwor");
    input.push("ld\n");
    await new Promise((r) => setTimeout(r, 0));
    expect(lines).toEqual(["hello", "world"]); // partial line buffered across chunks
  });

  it("question() resolves with the next line", async () => {
    const input = new Readable();
    const output = { write: vi.fn() };
    const rl = createInterface({ input, output });
    const answer = rl.question("name? ") as Promise<string>;
    input.push("Ada\n");
    expect(await answer).toBe("Ada");
    expect(output.write).toHaveBeenCalledWith("name? ");
  });
});

describe("tty", () => {
  it("isatty for stdio fds + stream flags", () => {
    expect(tty.isatty(1)).toBe(true);
    expect(tty.isatty(5)).toBe(false);
    const ws = new tty.WriteStream();
    expect(ws.isTTY).toBe(true);
    expect(ws.columns).toBe(80);
    expect(ws.getColorDepth()).toBe(8);
  });
});

describe("repl", () => {
  it("evaluates lines in a persistent context and prints results", async () => {
    const input = new Readable();
    const written: string[] = [];
    const output = { write: (s: string) => written.push(s) };
    repl.start({ input, output, prompt: "» " });
    input.push("const x = 21\n");
    input.push("x * 2\n");
    await new Promise((r) => setTimeout(r, 0));
    expect(written.join("")).toContain("42"); // x persisted across lines
  });
});

describe("module", () => {
  const mod = (() => {
    registerBuiltins();
    return createModule((dir) => {
      const r = ((id: string) => `req:${id}@${dir}`) as never as ((id: string) => unknown) & { resolve: (id: string) => string; cache: unknown };
      r.resolve = (id: string) => `/resolved/${id}`;
      r.cache = {};
      return r;
    });
  })();

  it("createRequire binds to the file's directory", () => {
    const require = mod.createRequire("/app/sub/index.js");
    expect(require("./x")).toBe("req:./x@/app/sub");
  });
  it("isBuiltin recognises core + node: forms", () => {
    expect(mod.isBuiltin("path")).toBe(true);
    expect(mod.isBuiltin("node:crypto")).toBe(true);
    expect(mod.isBuiltin("fs")).toBe(true); // engine builtin
    expect(mod.isBuiltin("left-pad")).toBe(false);
  });
  it("builtinModules lists registered builtins", () => {
    expect(mod.builtinModules).toContain("path");
    expect(mod.builtinModules).toContain("crypto");
  });
  it("Module._nodeModulePaths walks up to root, skipping node_modules segments (jiti/c12)", () => {
    expect((mod.Module as { _nodeModulePaths(p: string): string[] })._nodeModulePaths("/app/sub")).toEqual([
      "/app/sub/node_modules",
      "/app/node_modules",
      "/node_modules",
    ]);
    expect((mod.Module as { _nodeModulePaths(p: string): string[] })._nodeModulePaths("/app/node_modules/jiti")).toEqual([
      "/app/node_modules/jiti/node_modules",
      "/app/node_modules",
      "/node_modules",
    ]);
    expect((mod.Module as { _nodeModulePaths(p: string): string[] })._nodeModulePaths("/")).toEqual(["/node_modules"]);
  });
});
