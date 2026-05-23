/**
 * Core-module registry tests (P2). Asserts registration, `node:` normalisation,
 * aliases, replacement semantics, and the P2 builtin wiring (`path`).
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  registerCoreModule,
  getCoreModule,
  hasCoreModule,
  coreModuleNames,
  normaliseBuiltinName,
  _resetRegistry,
} from "@/polyfills/registry";
import { registerBuiltins, _resetRegisteredFlag } from "@/polyfills/register-builtins";

beforeEach(() => {
  _resetRegistry();
  _resetRegisteredFlag();
});

describe("registry", () => {
  it("registers and fetches a module", () => {
    const fake = { x: 1 };
    registerCoreModule("fake", fake);
    expect(hasCoreModule("fake")).toBe(true);
    expect(getCoreModule("fake")).toBe(fake);
    expect(getCoreModule("missing")).toBeUndefined();
  });

  it("normalises the node: scheme", () => {
    expect(normaliseBuiltinName("node:path")).toBe("path");
    registerCoreModule("path", { p: true });
    expect(hasCoreModule("node:path")).toBe(true);
    expect(getCoreModule("node:path")).toEqual({ p: true });
  });

  it("supports multiple alias names sharing one object", () => {
    const util = { format: () => "" };
    registerCoreModule(["util", "sys"], util);
    expect(getCoreModule("util")).toBe(util);
    expect(getCoreModule("sys")).toBe(util);
  });

  it("re-registration replaces (single source of truth)", () => {
    registerCoreModule("x", { v: 1 });
    registerCoreModule("x", { v: 2 });
    expect(getCoreModule("x")).toEqual({ v: 2 });
  });
});

describe("register-builtins (P2)", () => {
  it("wires path and is idempotent", () => {
    registerBuiltins();
    registerBuiltins(); // second call is a no-op
    expect(hasCoreModule("path")).toBe(true);
    const p = getCoreModule("path") as typeof import("@/polyfills/path");
    expect(p.join("/a", "b")).toBe("/a/b");
    expect(coreModuleNames()).toContain("path");
  });
});
