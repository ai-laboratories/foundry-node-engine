/**
 * rollup/parseAst tests (P14c) — the acorn-backed, native-free Rollup parser
 * Vite's dev server relies on.
 */
import { describe, it, expect } from "vitest";
import { parseAst, parseAstAsync } from "@/polyfills/rollup-parse-ast";
import { getCoreModule, hasCoreModule } from "@/polyfills/registry";
import { registerBuiltins } from "@/polyfills/register-builtins";

describe("rollup/parseAst (acorn-backed)", () => {
  it("returns an ESTree Program with numeric start/end offsets (Rollup parity)", () => {
    const ast = parseAst("export const x = 1;");
    expect(ast.type).toBe("Program");
    expect(ast.sourceType).toBe("module"); // parsed as an ES module
    expect(typeof ast.start).toBe("number");
    expect(typeof ast.end).toBe("number");
    expect(ast.body[0].type).toBe("ExportNamedDeclaration");
  });

  it("parses modern syntax (import, optional chaining, top-level structures)", () => {
    const ast = parseAst("import x from 'm'; const y = x?.a ?? 1; export { y };");
    const kinds = ast.body.map((n) => n.type);
    expect(kinds).toContain("ImportDeclaration");
    expect(kinds).toContain("ExportNamedDeclaration");
  });

  it("honours allowReturnOutsideFunction (Rollup's one parse-time option)", () => {
    expect(() => parseAst("return 1;")).toThrow(); // illegal at module top level
    expect(() => parseAst("return 1;", { allowReturnOutsideFunction: true })).not.toThrow();
  });

  it("parseAstAsync resolves to the same AST", async () => {
    const code = "const a = () => 42;";
    expect(await parseAstAsync(code)).toEqual(parseAst(code));
  });

  it("is registered as the core module 'rollup/parseAst' (intercepts the native subpath)", () => {
    registerBuiltins();
    expect(hasCoreModule("rollup/parseAst")).toBe(true);
    const mod = getCoreModule("rollup/parseAst") as { parseAst: typeof parseAst };
    expect(typeof mod.parseAst).toBe("function");
  });
});
