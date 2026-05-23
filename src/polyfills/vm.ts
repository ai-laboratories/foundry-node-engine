/**
 * vm — Node's `vm` for FoundryNodeEngine.
 * ================================
 *
 * No V8 isolate API in the browser, so this runs code via `eval`/`Function`.
 * `runInNewContext` executes code with a sandbox object exposed through a
 * `with` scope (reads + writes hit the sandbox) and returns the completion
 * value. `runInThisContext` uses indirect eval (global scope). Not a true
 * security sandbox (it shares the realm) — documented; the engine's real
 * isolation is the process worker (P5), not `vm`.
 */

type Sandbox = Record<string, unknown>;

// Run `code` with `sandbox` properties in lexical scope; return its value.
function runWithSandbox(code: string, sandbox: Sandbox): unknown {
  // `with(__s)` routes bare identifiers to the sandbox; `eval` returns the
  // completion value of the final expression (what vm.runInNewContext yields).
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const fn = new Function("__s", "__code", "with (__s) { return eval(__code); }");
  return fn(sandbox, code);
}

/** Run code in a fresh context backed by `sandbox`. */
export function runInNewContext(code: string, sandbox: Sandbox = {}, _opts?: unknown): unknown {
  return runWithSandbox(code, sandbox);
}

/** Run code against an existing `createContext` sandbox. */
export function runInContext(code: string, contextifiedSandbox: Sandbox, _opts?: unknown): unknown {
  return runWithSandbox(code, contextifiedSandbox);
}

/** Run code in the current global scope (indirect eval). */
export function runInThisContext(code: string, _opts?: unknown): unknown {
  // (0, eval) is indirect eval → evaluates in global scope.
  return (0, eval)(code);
}

/** Mark a sandbox as a context (a no-op tag here — we don't isolate realms). */
export function createContext(sandbox: Sandbox = {}): Sandbox {
  (sandbox as { [k: string]: unknown }).__isVmContext = true;
  return sandbox;
}
export function isContext(sandbox: Sandbox): boolean {
  return !!(sandbox as { __isVmContext?: boolean }).__isVmContext;
}

/** Compile `code` into a function with the given parameter names. */
export function compileFunction(code: string, params: string[] = [], _opts?: unknown): (...args: unknown[]) => unknown {
  return new Function(...params, code) as (...args: unknown[]) => unknown;
}

/** A reusable compiled script (Node `vm.Script`). */
export class Script {
  constructor(public code: string) {}
  runInThisContext(_opts?: unknown): unknown {
    return runInThisContext(this.code);
  }
  runInNewContext(sandbox: Sandbox = {}, _opts?: unknown): unknown {
    return runInNewContext(this.code, sandbox);
  }
  runInContext(contextifiedSandbox: Sandbox, _opts?: unknown): unknown {
    return runInContext(this.code, contextifiedSandbox);
  }
}

export default { runInNewContext, runInContext, runInThisContext, createContext, isContext, compileFunction, Script };
