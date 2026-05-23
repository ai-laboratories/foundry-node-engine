/**
 * Core-module registry — the seam that lets `require('fs')` etc. resolve.
 * =======================================================================
 *
 * The reference engine hard-codes imports of all ~50 polyfills. We instead
 * keep a registry that each polyfill phase registers into (see
 * `register-builtins.ts`). The script engine consults this when a `require`
 * /`import` specifier names a Node builtin. This keeps the engine decoupled
 * from the polyfill set (which grows across P3–P8) — no god-file of imports,
 * and adding a builtin is one `registerCoreModule` call.
 *
 * `node:`-prefixed specifiers (`node:fs`) are normalised to the bare name.
 */

const registry = new Map<string, unknown>();

/** Strip a leading `node:` scheme so `node:path` and `path` are the same. */
export function normaliseBuiltinName(name: string): string {
  return name.startsWith("node:") ? name.slice(5) : name;
}

/** Register a builtin module under one or more names (aliases share the
 *  same object — e.g. `util` and `sys`). Re-registering replaces (single
 *  source of truth; no silent merge). */
export function registerCoreModule(names: string | string[], mod: unknown): void {
  for (const name of Array.isArray(names) ? names : [names]) {
    registry.set(normaliseBuiltinName(name), mod);
  }
}

/** True if `name` is a registered Node builtin. */
export function hasCoreModule(name: string): boolean {
  return registry.has(normaliseBuiltinName(name));
}

/** Fetch a registered builtin, or `undefined` if not registered. */
export function getCoreModule(name: string): unknown {
  return registry.get(normaliseBuiltinName(name));
}

/** Every registered builtin name (no `node:` aliases). Used by tests + the
 *  resolver to decide builtin vs filesystem resolution. */
export function coreModuleNames(): string[] {
  return [...registry.keys()];
}

/** Clear the registry. Test-only — production registers once at boot. */
export function _resetRegistry(): void {
  registry.clear();
}
