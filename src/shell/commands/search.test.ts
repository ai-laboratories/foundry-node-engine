/**
 * search tests (P10a) — find/which/basename/dirname.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { Shell } from "@/shell/shell";
import { FILE_OPS } from "@/shell/commands/file-ops";
import { searchCommands } from "@/shell/commands/search";

let vol: MemoryVolume;
let sh: Shell;

beforeEach(() => {
  vol = new MemoryVolume();
  vol.mkdirSync("/app/src/lib", { recursive: true });
  vol.writeFileSync("/app/index.js", "");
  vol.writeFileSync("/app/src/main.js", "");
  vol.writeFileSync("/app/src/lib/util.ts", "");
  vol.writeFileSync("/app/readme.md", "");
  sh = new Shell(vol, { cwd: "/app" });
  sh.registerCommands(FILE_OPS);
  sh.registerCommands(searchCommands(() => sh.commandNames()));
});

describe("find", () => {
  it("walks recursively", async () => {
    const r = await sh.exec("find .");
    expect(r.stdout).toContain("./src/lib/util.ts");
    expect(r.stdout).toContain("./index.js");
  });
  it("-name globs (quoted so the shell doesn't pre-expand it)", async () => {
    const r = await sh.exec('find . -name "*.js"');
    const lines = r.stdout.trim().split("\n").sort();
    expect(lines).toEqual(["./index.js", "./src/main.js"]);
  });
  it("-type d lists only directories", async () => {
    const r = await sh.exec("find . -type d");
    expect(r.stdout).toContain("./src");
    expect(r.stdout).not.toContain("index.js");
  });
  it("-maxdepth limits descent", async () => {
    const r = await sh.exec('find . -maxdepth 1 -name "*.js"');
    expect(r.stdout.trim()).toBe("./index.js");
  });
});

describe("which / basename / dirname", () => {
  it("which finds a registered command + a builtin", async () => {
    expect((await sh.exec("which ls")).stdout).toBe("/usr/bin/ls\n");
    expect((await sh.exec("which cd")).stdout).toBe("/usr/bin/cd\n");
  });
  it("which exits 1 for an unknown command", async () => {
    expect((await sh.exec("which nope")).exitCode).toBe(1);
  });
  it("basename strips dirs (and an optional suffix)", async () => {
    expect((await sh.exec("basename /a/b/c.txt")).stdout).toBe("c.txt\n");
    expect((await sh.exec("basename /a/b/c.txt .txt")).stdout).toBe("c\n");
  });
  it("dirname returns the parent", async () => {
    expect((await sh.exec("dirname /a/b/c.txt")).stdout).toBe("/a/b\n");
  });
});
