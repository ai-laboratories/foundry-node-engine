// helpers/source-map — sourcemap-directive hygiene for the in-tab runtime.
// ========================================================================
// A `//# sourceMappingURL=foo.js.map` directive tells the browser to fetch a
// sibling map. In this runtime two situations make that map UNREACHABLE, so the
// directive only produces console noise:
//   1. Code run via `new Function(...)` has no URL base, so a relative map
//      resolves against a null origin → "unsupported protocol for sourcemap
//      request / Resource URL: null".
//   2. A bundle served over the preview proxy whose `.js.map` sibling was never
//      written to the VFS → a 404 on every `<file>.js.map`.
// We drop the directive in both cases. Inline `data:` maps are reachable, so
// those are always preserved.
//
// CRITICAL: a real directive is ALWAYS the last non-empty line of the file
// (every tool emits it there). The token `sourceMappingURL` also appears inside
// string literals in code that *generates* maps (e.g. dart-sass) — matching
// those mid-file would corrupt the source. So every pattern here is anchored to
// END OF FILE, never applied globally.

// Trailing `//# sourceMappingURL=…` / legacy `//@` line (non-data), at EOF.
const LINE_DIRECTIVE = /\r?\n?[ \t]*\/\/[#@][ \t]*sourceMappingURL=(?!data:)\S*[ \t]*\r?\n*$/;
// Trailing `/*# sourceMappingURL=… */` block (CSS/JS) (non-data), at EOF.
const BLOCK_DIRECTIVE = /\r?\n?[ \t]*\/\*[#@][ \t]*sourceMappingURL=(?!data:)[\s\S]*?\*\/[ \t]*\r?\n*$/;

/** Remove a trailing non-`data:` `sourceMappingURL` directive (line or block). */
export function stripUnreachableSourceMap(code: string): string {
  return code.replace(LINE_DIRECTIVE, "").replace(BLOCK_DIRECTIVE, "");
}

/** The relative target of the trailing `sourceMappingURL` directive (non-data),
 *  or `undefined` if there is none. */
export function sourceMapTarget(code: string): string | undefined {
  const m = code.match(/\/\/[#@][ \t]*sourceMappingURL=(?!data:)(\S+)[ \t]*\r?\n*$/);
  return m ? m[1] : undefined;
}
