/**
 * browser-bundler — bundle a VFS module graph into one self-contained CJS file.
 * =============================================================================
 *
 * Walks the require/import graph from an entry on the VFS and emits a single
 * string: a module-map (`{ "<id>": function(module,exports,require,…){…} }`) +
 * a tiny require runtime that wires the internal modules together. Each module
 * is normalised to CJS the same way the engine does — TS/JSX via the esbuild
 * transformer, ESM via `esmToCjs` — and its `require("spec")` literals are
 * rewritten to the resolved module id. Specifiers the caller marks **external**
 * (Node builtins, or anything left in `node_modules`) stay as a host
 * `require(request)` the surrounding runtime satisfies.
 *
 * We REUSE the resolver: the caller passes a `resolve` (the ScriptEngine's, so
 * there's no second resolution algorithm to drift). Acorn (already a dep) finds
 * the `require` call sites; the transformer + `esmToCjs` are the same the engine
 * runs — no bundler reimplementation, only the graph-walk + module-map glue.
 */

import * as acorn from "acorn";
import * as posixPath from "../polyfills/path";
import { transformSync, needsTransform, loaderForFile } from "../transformer";
import { isEsModule, esmToCjs } from "../syntax-transforms";

/** How a specifier resolves: to another VFS module, or to a host external. */
export type BundleResolution = { kind: "module"; path: string } | { kind: "external"; request: string };
export type BundleResolve = (specifier: string, fromDir: string) => BundleResolution;

export interface BundleOptions {
  /** Absolute VFS path of the entry module. */
  entry: string;
  /** Read a module's source text (e.g. `(p) => vol.readFileSync(p, "utf8")`). */
  readFile: (absPath: string) => string;
  /** Resolve a specifier from a directory (pass the engine's resolver). */
  resolve: BundleResolve;
}

export interface BundleResult {
  /** The single self-contained CJS bundle. */
  code: string;
  /** Included internal module ids (absolute paths), sorted. */
  modules: string[];
  /** Distinct host requests left external (builtins / unbundled packages). */
  externals: string[];
}

interface AstNode {
  type: string;
  start: number;
  end: number;
  [k: string]: unknown;
}

// Find every `require("<string literal>")` call's argument span.
function findRequireArgs(code: string): Array<{ start: number; end: number; spec: string }> {
  const ast = acorn.parse(code, {
    ecmaVersion: "latest",
    sourceType: "script",
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
  }) as unknown as AstNode;

  const hits: Array<{ start: number; end: number; spec: string }> = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const c of node) walk(c);
      return;
    }
    const n = node as AstNode;
    if (typeof n.type !== "string") return;
    if (n.type === "CallExpression") {
      const callee = n.callee as AstNode;
      const args = n.arguments as AstNode[];
      const calleeName = callee?.type === "Identifier" ? (callee as { name?: string }).name : undefined;
      // esmToCjs emits its generated module-loads as `__fp_require`; CJS uses
      // bare `require`. Rewrite both so an ESM entry's imports are bundled too.
      if ((calleeName === "require" || calleeName === "__fp_require") && args.length === 1 && args[0].type === "Literal" && typeof (args[0] as unknown as { value?: unknown }).value === "string") {
        hits.push({ start: args[0].start, end: args[0].end, spec: (args[0] as unknown as { value: string }).value });
      }
    }
    for (const key in n) {
      if (key === "type" || key === "start" || key === "end") continue;
      walk(n[key]);
    }
  };
  walk(ast);
  return hits;
}

// Normalise a module's source to CJS (same path the engine takes), then rewrite
// its internal require() targets to module ids. Returns the rewritten code +
// the resolved dependency ids to enqueue.
function processModule(path: string, source: string, resolve: BundleResolve, externals: Set<string>): { code: string; deps: string[] } {
  let code: string;
  if (path.endsWith(".json")) {
    code = `module.exports = ${source};`;
  } else {
    code = needsTransform(path) ? transformSync(source, { loader: loaderForFile(path), sourcefile: path, format: "cjs" }).code : source;
    if (isEsModule(code)) code = esmToCjs(code);
  }

  const fromDir = posixPath.dirname(path);
  const hits = findRequireArgs(code);
  const deps: string[] = [];
  // Rewrite right-to-left so offsets stay valid.
  const patches = hits
    .map((h) => {
      const r = resolve(h.spec, fromDir);
      if (r.kind === "external") {
        externals.add(r.request);
        return null; // leave the original request for the host require
      }
      deps.push(r.path);
      return { start: h.start, end: h.end, text: JSON.stringify(r.path) };
    })
    .filter((p): p is { start: number; end: number; text: string } => p !== null)
    .sort((a, b) => b.start - a.start);

  let out = code;
  for (const p of patches) out = out.slice(0, p.start) + p.text + out.slice(p.end);
  return { code: out, deps };
}

/** Bundle the graph rooted at `entry` into one CJS string. */
export function bundle(opts: BundleOptions): BundleResult {
  const modules = new Map<string, string>(); // id → rewritten CJS code
  const externals = new Set<string>();
  const queue = [opts.entry];

  while (queue.length > 0) {
    const id = queue.shift()!;
    if (modules.has(id)) continue;
    const { code, deps } = processModule(id, opts.readFile(id), opts.resolve, externals);
    modules.set(id, code);
    for (const dep of deps) if (!modules.has(dep)) queue.push(dep);
  }

  // Emit the module-map + the require runtime.
  const ids = [...modules.keys()];
  // Each module receives both `require` and `__fp_require` (the private name
  // esmToCjs emits for its generated module-loads) — bound to the SAME internal
  // require, so CJS and ESM-converted modules behave identically in the bundle.
  const entries = ids
    .map((id) => `${JSON.stringify(id)}: function(module, exports, require, __filename, __dirname, __import_meta, __fp_require){\n${modules.get(id)}\n}`)
    .join(",\n");
  const dirs = ids.map((id) => `${JSON.stringify(id)}: ${JSON.stringify(posixPath.dirname(id))}`).join(", ");

  const code = `(function(){
var __m = {
${entries}
};
var __dirs = { ${dirs} };
var __c = {};
function __fpreq(id){
  if (__c[id]) return __c[id].exports;
  var module = { exports: {} };
  __c[id] = module;
  var __req = function(r){ return __m[r] ? __fpreq(r) : require(r); };
  __m[id](module, module.exports, __req, id, __dirs[id], { url: "file://" + id }, __req);
  return module.exports;
}
module.exports = __fpreq(${JSON.stringify(opts.entry)});
})();
`;

  return { code, modules: ids.sort(), externals: [...externals].sort() };
}
