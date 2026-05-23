/**
 * module — Node's `module` for FoundryNodeEngine.
 * ========================================
 *
 * The interesting export is `createRequire(path)` — it returns a `require`
 * bound to `path`'s directory, so ESM/data files can synchronously require CJS
 * relative to themselves. That needs the engine's resolver, so this is a
 * factory the engine builds (`createModule(makeRequire)`); the rest
 * (`builtinModules`, `isBuiltin`) is data from the core-module registry.
 */

import { coreModuleNames } from "./registry";
import * as posixPath from "./path";

type RequireFn = ((id: string) => unknown) & { resolve: (id: string) => string; cache: unknown };

export function createModule(makeRequire: (fromDir: string) => RequireFn) {
  // The builtin set = registry names + the engine-specific modules + `node:`
  // forms. Used by `isBuiltin` + packages that enumerate builtins.
  const ENGINE_BUILTINS = ["process", "fs", "fs/promises", "child_process", "chokidar", "fsevents", "readdirp", "http", "https", "net", "ws"];
  function builtinList(): string[] {
    return [...new Set([...coreModuleNames(), ...ENGINE_BUILTINS])];
  }

  /** `createRequire(filename)` → a require resolved relative to it. */
  function createRequire(filename: string): RequireFn {
    const path = filename.startsWith("file://") ? decodeURIComponent(new URL(filename).pathname) : filename;
    return makeRequire(posixPath.dirname(path));
  }

  function isBuiltin(name: string): boolean {
    const bare = name.startsWith("node:") ? name.slice(5) : name;
    return builtinList().includes(bare);
  }

  // Minimal `Module` class (some packages reference `Module.prototype` or
  // `Module._cache`). We don't expose the internal loader — `createRequire`
  // is the supported entry.
  class Module {
    exports: unknown = {};
    constructor(public id = "") {}
    static createRequire = createRequire;
    static isBuiltin = isBuiltin;
    static builtinModules = builtinList();
    static _cache: Record<string, unknown> = {};
    static syncBuiltinESMExports(): void {}
    static findSourceMap(): undefined {
      return undefined;
    }
  }

  return {
    createRequire,
    isBuiltin,
    Module,
    builtinModules: builtinList(),
    syncBuiltinESMExports: () => {},
    findSourceMap: () => undefined,
  };
}

export type FoundryModule = ReturnType<typeof createModule>;
