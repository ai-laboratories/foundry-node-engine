/**
 * rollup/parseAst — a native-free implementation of Rollup's AST parser (P14c).
 * =============================================================================
 *
 * Vite's dev server imports `parseAst`/`parseAstAsync` from `rollup/parseAst`
 * (Vite 4.3+ parses modules with it). Upstream that subpath loads Rollup's
 * **native** parser (`@rollup/rollup-{platform}` `.node` binding) — which has no
 * browser/wasm32 build, so a previewed app booting Vite hits *"current platform
 * 'linux' and architecture 'wasm32' is not yet supported by the native Rollup
 * build."* (and Vite 8's Rolldown is native-only too — excluded; the framework
 * examples pin Vite 5/6, the last esbuild-based dev servers).
 *
 * Rollup's parser returns an **ESTree** `Program` with numeric `start`/`end`
 * offsets — which is exactly what `acorn` (already bundled for the script
 * engine, §1.5) produces. So this is a faithful, dependency-free drop-in: same
 * public API, same AST shape, no native binding. It is registered as the core
 * module `rollup/parseAst` (intercepted before the node_modules walk, so the
 * installed Rollup's native subpath never loads).
 *
 * Straight cut: AST-only over acorn, no fallback to the native path.
 */

import * as acorn from "acorn";

/** Options Rollup's `parseAst` accepts; only the ones that affect parsing are
 *  honoured (the rest are native-codegen knobs with no parse-time effect). */
export interface ParseAstOptions {
  allowReturnOutsideFunction?: boolean;
}

/** Parse `code` to an ESTree `Program` (Rollup `parseAst` parity). Modules are
 *  parsed as ES modules with the latest syntax — the same acorn config the
 *  engine's own transforms use, so a module Vite parses here parses identically
 *  when the engine later loads it. */
export function parseAst(code: string, options: ParseAstOptions = {}): acorn.Program {
  return acorn.parse(code, {
    ecmaVersion: "latest",
    sourceType: "module",
    allowReturnOutsideFunction: options.allowReturnOutsideFunction ?? false,
    // Rollup's AST carries byte offsets, not {line,column} — match it (acorn
    // emits start/end by default; we don't request locations).
  }) as unknown as acorn.Program;
}

/** Async variant (Vite calls both). The parse is synchronous; this just resolves
 *  it — Rollup's async form exists for the native worker path we don't have. */
export function parseAstAsync(code: string, options: ParseAstOptions = {}): Promise<acorn.Program> {
  return Promise.resolve(parseAst(code, options));
}

export default { parseAst, parseAstAsync };
