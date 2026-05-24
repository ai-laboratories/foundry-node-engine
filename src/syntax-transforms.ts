/**
 * syntax-transforms — ESM⇄CJS rewriting + top-level-await detection.
 * ==================================================================
 *
 * The engine executes everything as CommonJS (one synchronous executor), so
 * ES-module syntax is rewritten to CJS before execution. This is done over an
 * `acorn` AST (the same parser the reference uses) by collecting [start, end,
 * replacement] patches and applying them right-to-left so offsets stay valid.
 *
 * Straight-cut (CR7): AST-only. If acorn can't parse the source we throw — no
 * regex "best effort" fallback (the reference had one; we don't, so behaviour
 * is one predictable path).
 *
 * Handled:
 *   - import default / named / namespace / bare / mixed (with __esModule interop)
 *   - export default / named decl / re-export / export-all / export-from
 *   - live bindings for `let`/`var` exports (getter on `exports`)
 *   - hoisted `exports.fn = fn` for function decls (circular-import safety)
 *   - dynamic `import(x)` -> `Promise.resolve(__fp_require(x))`
 *   - `import.meta` -> the `__import_meta` the CJS wrapper injects
 */

import * as acorn from "acorn";

// Minimal shapes we read off the acorn AST. `acorn` types these as `Node`;
// we narrow to the fields we touch to avoid a sea of `any`.
interface AstNode {
  type: string;
  start: number;
  end: number;
  [k: string]: unknown;
}
type Patch = [start: number, end: number, replacement: string];

const QUICK_AWAIT = /\bawait\b/;

/** Parse `code` as an ES module. Throws (loudly) on syntax errors. */
function parseModule(code: string): AstNode {
  return acorn.parse(code, { ecmaVersion: "latest", sourceType: "module" }) as unknown as AstNode;
}

/** Names bound by an identifier or a destructuring pattern. */
function extractBindingNames(pattern: AstNode): string[] {
  switch (pattern.type) {
    case "Identifier":
      return [pattern.name as string];
    case "ObjectPattern":
      return (pattern.properties as AstNode[]).flatMap((p) =>
        p.type === "RestElement"
          ? extractBindingNames(p.argument as AstNode)
          : extractBindingNames(p.value as AstNode),
      );
    case "ArrayPattern":
      return (pattern.elements as (AstNode | null)[]).flatMap((el) =>
        !el ? [] : el.type === "RestElement" ? extractBindingNames(el.argument as AstNode) : extractBindingNames(el),
      );
    case "AssignmentPattern":
      return extractBindingNames(pattern.left as AstNode);
    default:
      return [];
  }
}

// Walk the whole tree calling `visit` on every node (skips position keys).
function walk(node: unknown, visit: (n: AstNode) => void): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const c of node) walk(c, visit);
    return;
  }
  const n = node as AstNode;
  if (typeof n.type !== "string") return;
  visit(n);
  for (const key in n) {
    if (key === "type" || key === "start" || key === "end") continue;
    walk(n[key], visit);
  }
}

/** Collect the top-level import/export rewrites (exported for reuse/testing). */
export function collectEsmCjsPatches(ast: AstNode, patches: Patch[]): void {
  const body = ast.body as AstNode[];
  const hasDefault = body.some((n) => n.type === "ExportDefaultDeclaration");
  const hasNamed = body.some((n) => n.type === "ExportNamedDeclaration" || n.type === "ExportAllDeclaration");
  const mixed = hasDefault && hasNamed; // default + named can't both clobber module.exports
  // Ready-to-emit `exports.X = Y` statements hoisted to the very top (see below).
  const hoisted: string[] = [];
  // Mark this module as ESM so a CONSUMER's default-import interop
  // (`m.__esModule ? m.default : m`) picks `.default` rather than the whole
  // namespace — e.g. `import react from '@vitejs/plugin-react'` (default+named)
  // must yield the plugin function. Only when the `exports` object is kept
  // (named/mixed/re-export); a default-only module does `module.exports = X`
  // (the value itself), which the interop already returns correctly.
  if (hasNamed) hoisted.push(`Object.defineProperty(exports, "__esModule", { value: true })`);
  // Names of top-level function declarations — these are VALUE-hoisted by JS, so
  // their exports can safely be assigned at the top so a circular importer sees
  // them during a partial load (e.g. bundler chunks that re-export a helper like
  // `getDefaultExportFromCjs` and circularly require each other).
  const topLevelFnNames = new Set<string>();
  for (const n of body) {
    if (n.type === "FunctionDeclaration" && (n.id as AstNode | undefined)?.name) {
      topLevelFnNames.add((n.id as AstNode).name as string);
    } else if (n.type === "ExportNamedDeclaration" && (n.declaration as AstNode | null)?.type === "FunctionDeclaration") {
      const id = (n.declaration as AstNode).id as AstNode | undefined;
      if (id?.name) topLevelFnNames.add(id.name as string);
    }
  }

  for (const node of body) {
    if (node.type === "ImportDeclaration") {
      collectImport(node, patches);
    } else if (node.type === "ExportDefaultDeclaration") {
      collectExportDefault(node, mixed, patches);
    } else if (node.type === "ExportNamedDeclaration") {
      collectExportNamed(node, patches, hoisted, topLevelFnNames);
    } else if (node.type === "ExportAllDeclaration") {
      const src = JSON.stringify((node.source as AstNode).value);
      const exported = node.exported as AstNode | null;
      patches.push(
        exported
          ? [node.start, node.end, `exports[${JSON.stringify((exported.name ?? exported.value) as string)}] = __fp_require(${src});`]
          : [node.start, node.end, `Object.assign(exports, __fp_require(${src}));`],
      );
    }
  }

  // Function decls are value-hoisted, so assigning their exports at the very
  // top lets circular consumers see them during a partial load.
  if (hoisted.length > 0) {
    patches.push([0, 0, hoisted.join(";\n") + ";\n"]);
  }
}

function collectImport(node: AstNode, patches: Patch[]): void {
  const src = JSON.stringify((node.source as AstNode).value);
  const specs = node.specifiers as AstNode[];
  if (specs.length === 0) {
    patches.push([node.start, node.end, `__fp_require(${src});`]);
    return;
  }
  const def = specs.find((s) => s.type === "ImportDefaultSpecifier");
  const ns = specs.find((s) => s.type === "ImportNamespaceSpecifier");
  const named = specs.filter((s) => s.type === "ImportSpecifier");
  const lines: string[] = [];
  const tmp = `__import_${node.start}`;
  const needsTmp = !!def && (named.length > 0 || !!ns);

  if (needsTmp) {
    lines.push(`const ${tmp} = __fp_require(${src})`);
    lines.push(`const ${(def!.local as AstNode).name} = ${tmp}.__esModule ? ${tmp}.default : ${tmp}`);
  } else if (def) {
    lines.push(`const ${(def.local as AstNode).name} = (function(m){return m.__esModule?m.default:m;})(__fp_require(${src}))`);
  }
  if (ns) {
    lines.push(needsTmp ? `const ${(ns.local as AstNode).name} = ${tmp}` : `const ${(ns.local as AstNode).name} = __fp_require(${src})`);
  }
  if (named.length > 0) {
    const binds = named
      .map((s) => {
        const imp = (s.imported as AstNode).name as string;
        const loc = (s.local as AstNode).name as string;
        return imp === loc ? loc : `${imp}: ${loc}`;
      })
      .join(", ");
    lines.push(needsTmp ? `const { ${binds} } = ${tmp}` : `const { ${binds} } = __fp_require(${src})`);
  }
  patches.push([node.start, node.end, lines.join(";\n") + ";"]);
}

function collectExportDefault(node: AstNode, mixed: boolean, patches: Patch[]): void {
  const decl = node.declaration as AstNode;
  const target = mixed ? "exports.default" : "module.exports";
  if ((decl.type === "FunctionDeclaration" || decl.type === "ClassDeclaration") && (decl.id as AstNode)?.name) {
    // Named function/class: keep the declaration, append the binding.
    patches.push([node.start, decl.start, ""]);
    patches.push([node.end, node.end, `;\n${target} = ${(decl.id as AstNode).name};`]);
  } else {
    patches.push([node.start, decl.start, `${target} = `]);
  }
}

function collectExportNamed(node: AstNode, patches: Patch[], hoisted: string[], topLevelFnNames: Set<string>): void {
  const decl = node.declaration as AstNode | null;
  if (decl) {
    if (decl.type === "FunctionDeclaration") {
      patches.push([node.start, decl.start, ""]);
      const name = (decl.id as AstNode).name as string;
      hoisted.push(`exports.${name} = ${name}`);
    } else if (decl.type === "ClassDeclaration") {
      const name = (decl.id as AstNode).name as string;
      patches.push([node.start, decl.start, ""]);
      patches.push([node.end, node.end, `;\nexports.${name} = ${name};`]);
    } else if (decl.type === "VariableDeclaration") {
      const live = decl.kind === "let" || decl.kind === "var";
      patches.push([node.start, decl.start, ""]);
      const binds: string[] = [];
      for (const d of decl.declarations as AstNode[]) {
        for (const name of extractBindingNames(d.id as AstNode)) {
          binds.push(
            live
              ? `Object.defineProperty(exports, ${JSON.stringify(name)}, { get(){ return ${name}; }, enumerable: true })`
              : `exports.${name} = ${name}`,
          );
        }
      }
      patches.push([node.end, node.end, "\n" + binds.join(";\n") + ";"]);
    }
    return;
  }
  const source = node.source as AstNode | null;
  if (source) {
    const tmp = `__reexport_${node.start}`;
    const lines = [`const ${tmp} = __fp_require(${JSON.stringify(source.value)})`];
    for (const spec of node.specifiers as AstNode[]) {
      const local = (spec.local as AstNode).name as string;
      const exported = (spec.exported as AstNode).name as string;
      lines.push(local === "default" ? `exports.${exported} = ${tmp}.__esModule ? ${tmp}.default : ${tmp}` : `exports.${exported} = ${tmp}.${local}`);
    }
    patches.push([node.start, node.end, lines.join(";\n") + ";"]);
  } else {
    // `export { a, fn as C }` (local bindings). A spec whose local is a
    // value-hoisted top-level function declaration is HOISTED to the top (so a
    // circular importer sees it during a partial load — the bundler-chunk
    // helper case); the rest are assigned in place at end-of-statement.
    const inPlace: string[] = [];
    for (const s of node.specifiers as AstNode[]) {
      const local = (s.local as AstNode).name as string;
      const exported = (s.exported as AstNode).name as string;
      if (topLevelFnNames.has(local)) hoisted.push(`exports.${exported} = ${local}`);
      else inPlace.push(`exports.${exported} = ${local}`);
    }
    patches.push([node.start, node.end, inPlace.length ? inPlace.join(";\n") + ";" : ""]);
  }
}

// Rewrite nested `import(x)` and `import.meta` anywhere in the tree.
function collectDynamicPatches(ast: AstNode, patches: Patch[]): void {
  walk(ast, (n) => {
    if (n.type === "ImportExpression") {
      // import(x) -> Promise.resolve(__fp_require(x)) (CJS-world equivalent).
      const src = n.source as AstNode;
      patches.push([n.start, src.start, "Promise.resolve(__fp_require("]);
      patches.push([src.end, n.end, "))"]);
    } else if (n.type === "MetaProperty" && (n.meta as AstNode)?.name === "import" && (n.property as AstNode)?.name === "meta") {
      // import.meta -> the object the CJS wrapper injects (has .url).
      patches.push([n.start, n.end, "__import_meta"]);
    }
  });
}

function applyPatches(code: string, patches: Patch[]): string {
  // Apply right-to-left so earlier offsets are unaffected by later edits.
  patches.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  let out = code;
  for (const [s, e, r] of patches) out = out.slice(0, s) + r + out.slice(e);
  return out;
}

/** Convert ES-module source to CommonJS. Throws on parse failure (CR7). */
export function esmToCjs(code: string): string {
  const ast = parseModule(code);
  const patches: Patch[] = [];
  collectEsmCjsPatches(ast, patches);
  collectDynamicPatches(ast, patches);
  return applyPatches(code, patches);
}

/**
 * Top-level binding names a (CJS) module declares — used by the engine's module
 * wrapper to avoid injecting a `require`/`__filename`/`Buffer`/… parameter that
 * a module redeclares itself (e.g. an ESM module's `const require =
 * createRequire(import.meta.url)` or `const __filename = fileURLToPath(...)`,
 * which would otherwise throw "Identifier 'x' has already been declared").
 * Parse failures yield an empty set (the wrapper then injects everything).
 */
export function topLevelDeclaredNames(code: string): Set<string> {
  const names = new Set<string>();
  let ast: AstNode;
  try {
    ast = parse(code, "script") as AstNode;
  } catch {
    return names;
  }
  for (const node of ast.body as AstNode[]) {
    if (node.type === "VariableDeclaration") {
      for (const d of node.declarations as AstNode[]) for (const n of extractBindingNames(d.id as AstNode)) names.add(n);
    } else if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id) {
      names.add((node.id as AstNode).name as string);
    }
  }
  return names;
}

/** True if `code` contains `import`/`export` declarations (i.e. is an ES
 *  module that must be rewritten before CJS execution). */
export function isEsModule(code: string): boolean {
  if (!/\b(import|export)\b/.test(code)) return false;
  try {
    const ast = parseModule(code);
    return (ast.body as AstNode[]).some((n) =>
      [
        "ImportDeclaration",
        "ExportNamedDeclaration",
        "ExportDefaultDeclaration",
        "ExportAllDeclaration",
      ].includes(n.type),
    );
  } catch {
    return false;
  }
}

/**
 * Rewrite a REPL snippet so top-level declarations persist across evals: strip
 * `const`/`let`/`var` (so the assignment lands on the shared `with` context)
 * and turn `function f(){}` / `class C{}` into assignments. With
 * `injectReturn`, the final expression statement is `return`-prefixed (for the
 * engine's `with(ctx){ … }` form); REPLs that run via `eval` (which yields the
 * completion value itself) pass `injectReturn = false`.
 */
export function prepareReplCode(code: string, injectReturn = true): string {
  const ast = parse(code, "script") as AstNode;
  const patches: Patch[] = [];
  const body = ast.body as AstNode[];
  body.forEach((node, i) => {
    if (node.type === "VariableDeclaration") {
      patches.push([node.start, (node.declarations as AstNode[])[0].start, ""]);
    } else if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id) {
      patches.push([node.start, node.start, `${(node.id as AstNode).name} = `]);
    }
    if (injectReturn && i === body.length - 1 && node.type === "ExpressionStatement") {
      patches.push([node.start, node.start, "return "]);
    }
  });
  return applyPatches(code, patches);
}

// Parse as a script with top-level await allowed (REPL lines can `await`).
function parse(code: string, sourceType: "script" | "module"): AstNode {
  return acorn.parse(code, {
    ecmaVersion: "latest",
    sourceType,
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
  }) as unknown as AstNode;
}

/** True if `code` has a top-level `await` (or `for await`) — outside any
 *  function. Such modules must run on the async/worker path. */
export function hasTopLevelAwait(code: string): boolean {
  if (!QUICK_AWAIT.test(code)) return false;
  let ast: AstNode;
  try {
    ast = acorn.parse(code, { ecmaVersion: "latest", sourceType: "script", allowAwaitOutsideFunction: true }) as unknown as AstNode;
  } catch {
    ast = parseModule(code); // module syntax (import/export) needs module mode
  }
  let found = false;
  let asyncDepth = 0;
  const visit = (node: unknown): void => {
    if (found || !node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const n = node as AstNode;
    if (typeof n.type !== "string") return;
    const isAsyncFn =
      (n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression") &&
      n.async === true;
    if (isAsyncFn) asyncDepth++;
    if (asyncDepth === 0 && (n.type === "AwaitExpression" || (n.type === "ForOfStatement" && n.await))) found = true;
    if (!found) {
      for (const key in n) {
        if (key === "type" || key === "start" || key === "end") continue;
        visit(n[key]);
      }
    }
    if (isAsyncFn) asyncDepth--;
  };
  visit(ast);
  return found;
}
