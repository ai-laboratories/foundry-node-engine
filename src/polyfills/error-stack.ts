/**
 * error-stack — V8 stack-trace API compatibility for non-V8 engines.
 * ==================================================================
 *
 * Node packages routinely use V8's structured stack-trace API:
 *   - `Error.captureStackTrace(target[, ctor])`
 *   - `Error.prepareStackTrace = (err, callSites) => …`  (custom formatter that
 *     receives an array of CallSite objects)
 *   - CallSite methods: `getFileName()`, `getLineNumber()`, `getColumnNumber()`,
 *     `getFunctionName()`, …
 *
 * Chrome/Node (V8) have this; **Firefox/Safari do not**. So a package like
 * `depd` (an Express dependency) — which sets `prepareStackTrace` and reads
 * `callSite.getFileName()` — works in Chrome but throws in Firefox
 * ("getFileName is not a function"). This installs a best-effort shim that
 * parses the engine's native (string) stack into CallSite-shaped objects, so
 * such packages run cross-browser. It is a NO-OP where V8's API already exists.
 */

interface CallSite {
  getThis(): unknown;
  getTypeName(): string | null;
  getFunctionName(): string | null;
  getMethodName(): string | null;
  getFileName(): string | null;
  getLineNumber(): number | null;
  getColumnNumber(): number | null;
  getEvalOrigin(): string | undefined;
  isToplevel(): boolean;
  isEval(): boolean;
  isNative(): boolean;
  isConstructor(): boolean;
  toString(): string;
}

function makeCallSite(fn: string | null, file: string | null, line: number | null, col: number | null): CallSite {
  return {
    getThis: () => undefined,
    getTypeName: () => null,
    getFunctionName: () => fn,
    getMethodName: () => fn,
    getFileName: () => file,
    getLineNumber: () => line,
    getColumnNumber: () => col,
    getEvalOrigin: () => undefined,
    isToplevel: () => !fn,
    isEval: () => false,
    isNative: () => false,
    isConstructor: () => false,
    toString: () => (fn ? `${fn} (${file}:${line}:${col})` : `${file}:${line}:${col}`),
  };
}

// Parse a native stack string (V8 `at fn (loc)`, Firefox/Safari `fn@loc`) into
// CallSite objects. Lenient — unrecognised lines are skipped.
function parseStack(raw: string): CallSite[] {
  const sites: CallSite[] = [];
  for (const rawLine of raw.split("\n")) {
    const line = rawLine.trim();
    if (!line || /^Error\b/.test(line)) continue;
    let fn: string | null = null;
    let loc: string | null = null;
    let m: RegExpExecArray | null;
    if ((m = /^at\s+(.+?)\s+\((.+)\)$/.exec(line))) {
      fn = m[1];
      loc = m[2];
    } else if ((m = /^at\s+(.+)$/.exec(line))) {
      loc = m[1];
    } else if ((m = /^(.*?)@(.+)$/.exec(line))) {
      fn = m[1] || null;
      loc = m[2];
    } else {
      continue;
    }
    // loc = "<url>:<line>:<col>" (col optional). The url itself may contain ':'.
    const lm = /^(.*?):(\d+):(\d+)$/.exec(loc) || /^(.*?):(\d+)$/.exec(loc);
    sites.push(lm ? makeCallSite(fn, lm[1], Number(lm[2]), lm[3] ? Number(lm[3]) : null) : makeCallSite(fn, loc, null, null));
  }
  return sites;
}

// Loose Error shape — `@types/node` types these as REQUIRED, which would forbid
// `delete` / `= undefined`; we treat them as optional.
type LooseError = {
  new (message?: string): Error;
  captureStackTrace?: (target: object, ctor?: unknown) => void;
  prepareStackTrace?: (err: Error, sites: CallSite[]) => unknown;
  stackTraceLimit?: number;
};

// True only if the engine's NATIVE `captureStackTrace` + `prepareStackTrace`
// yields real V8 CallSite objects (with `.getFileName()`). Chrome/Node: yes.
// Firefox now HAS `captureStackTrace`, but it sets `.stack` to a STRING — so
// `depd` (which reads `callSite.getFileName()`) breaks. Detect that and shim.
function nativeYieldsV8CallSites(E: LooseError): boolean {
  if (typeof E.captureStackTrace !== "function") return false;
  const saved = E.prepareStackTrace;
  try {
    E.prepareStackTrace = (_e, sites) => sites;
    const probe = {} as { stack?: unknown };
    E.captureStackTrace(probe);
    const s = probe.stack as unknown;
    return Array.isArray(s) && s.length > 0 && typeof (s[0] as { getFileName?: unknown })?.getFileName === "function";
  } catch {
    return false;
  } finally {
    E.prepareStackTrace = saved;
  }
}

/**
 * Install a V8-compatible `Error.captureStackTrace` (+ `prepareStackTrace`
 * CallSite support) on the global `Error` when the engine doesn't natively
 * provide it. Idempotent; no-op on real V8 (Chrome/Node). It DOES override
 * Firefox's string-only `captureStackTrace`, which isn't V8-compatible.
 */
export function installErrorStackShim(g: typeof globalThis = globalThis): void {
  const E = g.Error as unknown as LooseError;
  if (nativeYieldsV8CallSites(E)) return; // real V8 (Chrome/Node) — leave it

  if (typeof E.stackTraceLimit !== "number") E.stackTraceLimit = 50;

  E.captureStackTrace = function (target: object, _ctor?: unknown): void {
    // Capture the DEFAULT (string) stack — temporarily clearing any custom
    // `prepareStackTrace` (which a caller like depd sets to return CallSite[]),
    // so we always get a parseable string here regardless of the formatter.
    const savedPrep = E.prepareStackTrace;
    E.prepareStackTrace = undefined;
    let raw: unknown;
    try {
      raw = new E().stack;
    } finally {
      E.prepareStackTrace = savedPrep;
    }
    const sites = parseStack(typeof raw === "string" ? raw : "");
    let cached: unknown;
    let computed = false;
    Object.defineProperty(target, "stack", {
      configurable: true,
      enumerable: false,
      get() {
        if (!computed) {
          const prep = E.prepareStackTrace;
          cached = typeof prep === "function" ? prep(target as Error, sites) : `${String(target)}\n` + sites.map((s) => "    at " + s.toString()).join("\n");
          computed = true;
        }
        return cached;
      },
      set(v: unknown) {
        cached = v;
        computed = true;
      },
    });
  };
}
