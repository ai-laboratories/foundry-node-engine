/**
 * source-map directive hygiene — strip UNREACHABLE `//# sourceMappingURL=`.
 * ========================================================================
 * Two runtime situations make a sourcemap directive un-fetchable, so it only
 * produces console noise: (A) code eval'd via `new Function` has no URL base
 * ("unsupported protocol / Resource URL: null"); (B) a served bundle whose
 * `.js.map` sibling was never written (404). Both are covered by stripping the
 * directive — while preserving inline `data:` maps, which ARE reachable.
 */
import { describe, it, expect } from "vitest";
import { stripUnreachableSourceMap, sourceMapTarget } from "@/helpers/source-map";

describe("stripUnreachableSourceMap", () => {
  it("removes a trailing `//# sourceMappingURL=file.js.map` line (with its newline)", () => {
    const code = "export const z = 7;\n//# sourceMappingURL=mod.js.map";
    expect(stripUnreachableSourceMap(code)).toBe("export const z = 7;");
  });

  it("removes the legacy `//@ sourceMappingURL=` form", () => {
    expect(stripUnreachableSourceMap("a();\n//@ sourceMappingURL=a.js.map\n")).toBe("a();");
  });

  it("removes the `/*# sourceMappingURL=… */` block form (CSS/JS)", () => {
    const css = ".x{color:red}\n/*# sourceMappingURL=styles.css.map */";
    expect(stripUnreachableSourceMap(css)).toBe(".x{color:red}");
  });

  it("does NOT match `sourceMappingURL` inside a mid-file string literal (dart-sass safety)", () => {
    // A map-generating lib references the token in its own code — anchoring to EOF
    // means this is left completely intact (a global match would have corrupted it).
    const code = `function emit(u){ return "//# sourceMappingURL=" + u; }\nemit("x");\n`;
    expect(stripUnreachableSourceMap(code)).toBe(code);
  });

  it("PRESERVES an inline `data:` sourcemap (reachable — no fetch)", () => {
    const code = "y();\n//# sourceMappingURL=data:application/json;base64,eyJ2IjozfQ==";
    expect(stripUnreachableSourceMap(code)).toBe(code);
  });

  it("leaves code with no directive untouched", () => {
    const code = "const a = 1;\nconst b = 2;\n";
    expect(stripUnreachableSourceMap(code)).toBe(code);
  });

  it("does not touch a `sourceMappingURL` string that is not a directive comment", () => {
    const code = `const s = "sourceMappingURL=evil.map"; export { s };`;
    expect(stripUnreachableSourceMap(code)).toBe(code);
  });
});

describe("sourceMapTarget", () => {
  it("returns the relative target of the directive", () => {
    expect(sourceMapTarget("z;\n//# sourceMappingURL=react.js.map")).toBe("react.js.map");
  });

  it("returns undefined when there is no (non-data) directive", () => {
    expect(sourceMapTarget("z;\n")).toBeUndefined();
    expect(sourceMapTarget("z;\n//# sourceMappingURL=data:application/json;base64,e30=")).toBeUndefined();
  });
});
