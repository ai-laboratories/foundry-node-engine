/**
 * POSIX `path` parity tests (P2). Asserts behaviour against Node's documented
 * results for normalize/join/resolve/dirname/basename/extname/relative/parse
 * /format/isAbsolute — the module resolver depends on these being exact.
 */
import { describe, it, expect } from "vitest";
import * as path from "@/polyfills/path";

describe("path.normalize", () => {
  it("collapses dots and duplicate slashes", () => {
    expect(path.normalize("/foo/bar//baz/asdf/quux/..")).toBe("/foo/bar/baz/asdf");
    expect(path.normalize("/a/./b")).toBe("/a/b");
    expect(path.normalize("a/../../b")).toBe("../b");
    expect(path.normalize("")).toBe(".");
  });
  it("preserves a trailing slash", () => {
    expect(path.normalize("/foo/bar/")).toBe("/foo/bar/");
  });
});

describe("path.join", () => {
  it("joins and normalises", () => {
    expect(path.join("/foo", "bar", "baz/asdf", "quux", "..")).toBe("/foo/bar/baz/asdf");
    expect(path.join("a", "b", "c")).toBe("a/b/c");
    expect(path.join("/", "x")).toBe("/x");
    expect(path.join()).toBe(".");
  });
});

describe("path.resolve", () => {
  it("resolves right-to-left to absolute, root-based when relative", () => {
    expect(path.resolve("/foo/bar", "./baz")).toBe("/foo/bar/baz");
    expect(path.resolve("/foo/bar", "/tmp/file/")).toBe("/tmp/file");
    expect(path.resolve("a/b", "c")).toBe("/a/b/c"); // VFS cwd = '/'
    expect(path.resolve("/")).toBe("/");
  });
});

describe("path.dirname / basename / extname", () => {
  it("dirname", () => {
    expect(path.dirname("/foo/bar/baz")).toBe("/foo/bar");
    expect(path.dirname("/foo")).toBe("/");
    expect(path.dirname("foo")).toBe(".");
  });
  it("basename with optional ext", () => {
    expect(path.basename("/foo/bar/index.js")).toBe("index.js");
    expect(path.basename("/foo/bar/index.js", ".js")).toBe("index");
    expect(path.basename("/foo/dir/")).toBe("dir");
  });
  it("extname", () => {
    expect(path.extname("index.html")).toBe(".html");
    expect(path.extname("index.coffee.md")).toBe(".md");
    expect(path.extname("index.")).toBe(".");
    expect(path.extname("index")).toBe("");
    expect(path.extname(".gitignore")).toBe(""); // dotfile, not an ext
  });
});

describe("path.relative", () => {
  it("computes relative paths", () => {
    expect(path.relative("/a/b/c", "/a/b/d")).toBe("../d");
    expect(path.relative("/a/b", "/a/b/c/d")).toBe("c/d");
    expect(path.relative("/a/b/c", "/a/b/c")).toBe("");
  });
});

describe("path.parse / format", () => {
  it("round-trips", () => {
    const parsed = path.parse("/home/user/file.txt");
    expect(parsed).toEqual({ root: "/", dir: "/home/user", base: "file.txt", ext: ".txt", name: "file" });
    expect(path.format(parsed)).toBe("/home/user/file.txt");
  });
});

describe("path misc", () => {
  it("isAbsolute + sep + delimiter + posix/win32 alias", () => {
    expect(path.isAbsolute("/x")).toBe(true);
    expect(path.isAbsolute("x")).toBe(false);
    expect(path.sep).toBe("/");
    expect(path.delimiter).toBe(":");
    expect(path.posix.join("a", "b")).toBe("a/b");
    expect(path.win32.sep).toBe("/"); // browser is POSIX-only
  });
  it("default export carries the full api", () => {
    expect(path.default.join("/a", "b")).toBe("/a/b");
  });
});
