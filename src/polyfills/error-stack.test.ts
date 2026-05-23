import { describe, it, expect } from "vitest";
import { installErrorStackShim } from "@/polyfills/error-stack";

// Loose, non-intersected type so `delete` works regardless of how strict the
// host's `@types/node` declares the (V8-only) stack-trace API.
type ErrCtor = {
  new (message?: string): Error;
  captureStackTrace?: (t: object, c?: unknown) => void;
  prepareStackTrace?: (e: Error, sites: unknown) => unknown;
};

describe("error-stack — V8 stack-trace API shim", () => {
  it("provides captureStackTrace + CallSite objects when missing (simulated Firefox), à la depd", () => {
    const E = Error as unknown as ErrCtor;
    const origCapture = E.captureStackTrace;
    const origPrep = E.prepareStackTrace;
    try {
      delete E.captureStackTrace; // simulate a non-V8 engine
      installErrorStackShim();
      expect(typeof E.captureStackTrace).toBe("function");

      // Reproduce depd's getStack(): set prepareStackTrace to return the
      // structured CallSite[], capture, then read the array off `.stack`.
      E.prepareStackTrace = (_e, sites) => sites;
      const obj = {} as { stack?: unknown };
      (function inner() {
        E.captureStackTrace!(obj);
      })();
      const sites = obj.stack as Array<Record<string, () => unknown>>;
      expect(Array.isArray(sites)).toBe(true);
      expect(sites.length).toBeGreaterThan(0);

      // The CallSite methods depd calls must exist + not throw.
      const s = sites[0];
      for (const m of ["getFileName", "getLineNumber", "getColumnNumber", "getFunctionName", "toString"]) {
        expect(typeof s[m]).toBe("function");
        expect(() => s[m]()).not.toThrow();
      }
      expect(typeof (s.toString as () => string)()).toBe("string");
    } finally {
      if (origCapture) E.captureStackTrace = origCapture;
      else delete E.captureStackTrace;
      E.prepareStackTrace = origPrep;
    }
  });

  it("OVERRIDES a native captureStackTrace that yields strings (Firefox 140+)", () => {
    const E = Error as unknown as ErrCtor;
    const origCapture = E.captureStackTrace;
    const origPrep = E.prepareStackTrace;
    try {
      // Firefox-like: captureStackTrace EXISTS but sets a plain string stack
      // (not V8 CallSite objects) — which is what broke depd in Firefox.
      E.captureStackTrace = (obj: object) => {
        (obj as { stack?: unknown }).stack = "doThing@http://x/a.js:10:5\n@http://x/b.js:3:1";
      };
      installErrorStackShim(); // must detect the non-V8 result and override
      E.prepareStackTrace = (_e, sites) => sites;
      const obj = {} as { stack?: unknown };
      E.captureStackTrace!(obj);
      const sites = obj.stack as Array<Record<string, () => unknown>>;
      expect(Array.isArray(sites)).toBe(true);
      expect(sites.length).toBeGreaterThan(0);
      expect(typeof sites[0].getFileName).toBe("function");
      expect(() => sites[0].getFileName()).not.toThrow();
    } finally {
      if (origCapture) E.captureStackTrace = origCapture;
      else delete E.captureStackTrace;
      E.prepareStackTrace = origPrep;
    }
  });

  it("is a no-op when V8's captureStackTrace already exists", () => {
    const E = Error as unknown as ErrCtor;
    if (!E.captureStackTrace) return; // non-V8 host; nothing to compare
    const orig = E.captureStackTrace;
    installErrorStackShim();
    expect(E.captureStackTrace).toBe(orig);
  });
});
