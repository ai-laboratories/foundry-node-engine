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

  // Node's `Module._nodeModulePaths(from)` — the list of `node_modules` dirs a
  // require from `from` searches, walking up to root (skipping `node_modules`
  // segments themselves). Internal API, but loaders depend on it: jiti (which
  // c12/Nuxt use to load `.ts` config) calls it to seed a module's search paths.
  function nodeModulePaths(from: string): string[] {
    const abs = posixPath.resolve(from);
    if (abs === "/") return ["/node_modules"];
    const segs = abs.split("/");
    const paths: string[] = [];
    for (let i = segs.length; i > 0; i--) {
      const dir = segs.slice(0, i).join("/") || "/";
      if (posixPath.basename(dir) === "node_modules") continue;
      paths.push((dir === "/" ? "" : dir) + "/node_modules");
    }
    return paths;
  }

  // Minimal `Module` class (some packages reference `Module.prototype` or
  // `Module._cache`). We don't expose the internal loader — `createRequire`
  // is the supported entry.
  class Module {
    exports: unknown = {};
    paths: string[];
    constructor(public id = "") {
      this.paths = nodeModulePaths(id ? posixPath.dirname(id) : "/");
    }
    static createRequire = createRequire;
    static isBuiltin = isBuiltin;
    static builtinModules = builtinList();
    static _cache: Record<string, unknown> = {};
    static _nodeModulePaths = nodeModulePaths;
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
