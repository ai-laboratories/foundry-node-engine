/**
 * text tests (P10a) — grep/sed/head/tail/wc/sort/uniq/tr/cut, in pipelines.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { Shell } from "@/shell/shell";
import { FILE_OPS } from "@/shell/commands/file-ops";
import { TEXT } from "@/shell/commands/text";

let vol: MemoryVolume;
let sh: Shell;

beforeEach(() => {
  vol = new MemoryVolume();
  vol.mkdirSync("/app", { recursive: true });
  vol.writeFileSync("/app/poem.txt", "apple\nBanana\napricot\ncherry\nbanana\n");
  vol.writeFileSync("/app/nums.txt", "3\n1\n2\n3\n10\n");
  sh = new Shell(vol, { cwd: "/app" });
  sh.registerCommands({ ...FILE_OPS, ...TEXT });
});

describe("grep", () => {
  it("matches lines", async () => {
    const r = await sh.exec("grep ap poem.txt");
    expect(r.stdout).toBe("apple\napricot\n");
  });
  it("-i ignores case, -n adds line numbers", async () => {
    const r = await sh.exec("grep -in banana poem.txt");
    expect(r.stdout).toBe("2:Banana\n5:banana\n");
  });
  it("-v inverts", async () => {
    const r = await sh.exec("grep -v a poem.txt");
    expect(r.stdout).toBe("cherry\n");
  });
  it("-c counts; exit 1 when no match", async () => {
    expect((await sh.exec("grep -c banana poem.txt")).stdout).toBe("1\n"); // case-sensitive
    expect((await sh.exec("grep -ci banana poem.txt")).stdout).toBe("2\n"); // both Banana + banana
    const none = await sh.exec("grep zzz poem.txt");
    expect(none.exitCode).toBe(1);
  });
  it("reads stdin in a pipeline", async () => {
    const r = await sh.exec("cat poem.txt | grep cherry");
    expect(r.stdout).toBe("cherry\n");
  });
});

describe("head / tail / wc", () => {
  it("head -n 2", async () => {
    expect((await sh.exec("head -n 2 poem.txt")).stdout).toBe("apple\nBanana\n");
  });
  it("tail -n 1", async () => {
    expect((await sh.exec("tail -n 1 poem.txt")).stdout).toBe("banana\n");
  });
  it("wc -l counts lines", async () => {
    expect((await sh.exec("wc -l poem.txt")).stdout.trim()).toBe("5 poem.txt");
  });
});

describe("sort / uniq", () => {
  it("sort -n numeric", async () => {
    expect((await sh.exec("sort -n nums.txt")).stdout).toBe("1\n2\n3\n3\n10\n");
  });
  it("sort | uniq -c collapses duplicates with counts", async () => {
    const r = await sh.exec("sort nums.txt | uniq -c");
    expect(r.stdout).toContain("2 3");
    expect(r.stdout).toContain("1 1");
  });
});

describe("sed / tr / cut", () => {
  it("sed s/// substitutes", async () => {
    const r = await sh.exec("echo hello | sed s/l/L/g");
    expect(r.stdout).toBe("heLLo\n");
  });
  it("tr translates characters positionally", async () => {
    expect((await sh.exec("echo aaa | tr a b")).stdout).toBe("bbb\n");
    expect((await sh.exec("echo abc | tr abc xyz")).stdout).toBe("xyz\n");
  });
  it("tr -d deletes characters", async () => {
    expect((await sh.exec("echo a.b.c | tr -d .")).stdout).toBe("abc\n");
  });
  it("cut -d -f selects a field", async () => {
    const r = await sh.exec("echo a:b:c | cut -d : -f 2");
    expect(r.stdout).toBe("b\n");
  });
  it("cut -c selects characters", async () => {
    const r = await sh.exec("echo hello | cut -c 1");
    expect(r.stdout).toBe("h\n");
  });
});
