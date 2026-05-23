/**
 * Watch-shim tests (P4b) — chokidar / fsevents / readdirp over the VFS.
 */
import { describe, it, expect, vi } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { createChokidar } from "@/polyfills/chokidar";
import { createFsevents } from "@/polyfills/fsevents";
import { createReaddirp } from "@/polyfills/readdirp";

describe("chokidar", () => {
  it("emits add/change/unlink + all under a watched dir, then ready", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/proj");
    const chokidar = createChokidar(vol);
    const events: Array<[string, string]> = [];
    const w = chokidar.watch("/proj");
    w.on("all", (...a: unknown[]) => events.push([a[0] as string, a[1] as string]));
    await new Promise<void>((res) => w.on("ready", () => res()));
    vol.writeFileSync("/proj/a.js", "1"); // add
    vol.writeFileSync("/proj/a.js", "2"); // change
    vol.unlinkSync("/proj/a.js"); // unlink
    expect(events).toEqual([
      ["add", "/proj/a.js"],
      ["change", "/proj/a.js"],
      ["unlink", "/proj/a.js"],
    ]);
    await w.close();
    vol.writeFileSync("/proj/b.js", "x");
    expect(events.length).toBe(3); // closed → no more events
  });

  it("does not fire for paths outside the watched root", () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/a");
    vol.mkdirSync("/b");
    const w = createChokidar(vol).watch("/a");
    const cb = vi.fn();
    w.on("all", cb);
    vol.writeFileSync("/b/x", "1");
    expect(cb).not.toHaveBeenCalled();
  });
});

describe("fsevents", () => {
  it("watch invokes the handler with flags + a stop fn", () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/w");
    const fsevents = createFsevents(vol);
    const calls: Array<[string, number]> = [];
    const stop = fsevents.watch("/w", (p, flags) => calls.push([p, flags]));
    vol.writeFileSync("/w/f.txt", "x");
    expect(calls.length).toBe(1);
    expect(calls[0][0]).toBe("/w/f.txt");
    expect(calls[0][1] & fsevents.constants.ItemCreated).toBeTruthy();
    stop();
    vol.writeFileSync("/w/g.txt", "y");
    expect(calls.length).toBe(1);
  });
});

describe("readdirp", () => {
  it("recursively streams file entries with relative paths", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/root/a.js", "1");
    vol.writeFileSync("/root/sub/b.js", "2");
    vol.writeFileSync("/root/sub/deep/c.js", "3");
    const readdirp = createReaddirp(vol);
    const entries = await readdirp.promise("/root");
    const paths = entries.map((e) => e.path).sort();
    expect(paths).toEqual(["a.js", "sub/b.js", "sub/deep/c.js"]);
  });

  it("type:directories + depth cap", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/r/x/y", { recursive: true });
    const readdirp = createReaddirp(vol);
    const dirs = await readdirp.promise("/r", { type: "directories", depth: 1 });
    expect(dirs.map((e) => e.basename)).toEqual(["x"]); // y is depth 2, excluded
  });

  it("emits entries as a stream too", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/s/one.txt", "1");
    const collected: string[] = [];
    const stream = createReaddirp(vol)("/s");
    stream.on("data", (e) => collected.push((e as { basename: string }).basename));
    await new Promise<void>((res) => stream.on("end", () => res()));
    expect(collected).toEqual(["one.txt"]);
  });
});
