/**
 * util — Node's `util` for FoundryNodeEngine.
 * ====================================
 *
 * The grab-bag every package reaches for: `promisify`/`callbackify` (the
 * callback↔Promise bridge), `inherits` (prototype-chain helper), `inspect`
 * (recursive pretty-printer with depth + circular handling), `format`
 * (printf-style), `types` (runtime type guards), `deprecate`,
 * `isDeepStrictEqual`, and the platform `TextEncoder`/`TextDecoder`.
 */

/** Wrap an `(…args, cb)` function so it returns a Promise. */
export function promisify<T = unknown>(fn: (...args: unknown[]) => void): (...args: unknown[]) => Promise<T> {
  return (...args: unknown[]) =>
    new Promise<T>((resolve, reject) => {
      fn(...args, (err: unknown, ...results: unknown[]) => {
        if (err) reject(err);
        else resolve((results.length > 1 ? results : results[0]) as T);
      });
    });
}

/** Inverse of promisify: wrap a Promise-returning fn into callback style. */
export function callbackify(fn: (...args: unknown[]) => Promise<unknown>): (...args: unknown[]) => void {
  return (...args: unknown[]) => {
    const cb = args.pop() as (err: unknown, value?: unknown) => void;
    fn(...args).then(
      (value) => cb(null, value),
      (err) => cb(err ?? new Error("Promise was rejected with a falsy value")),
    );
  };
}

/** Classic prototype inheritance helper (`util.inherits`). */
export function inherits(ctor: { prototype: object; super_?: unknown }, superCtor: { prototype: object }): void {
  ctor.super_ = superCtor;
  Object.setPrototypeOf(ctor.prototype, superCtor.prototype);
}

export interface InspectOptions {
  depth?: number | null;
  colors?: boolean;
}

/** Recursive pretty-printer (`util.inspect`). Depth-limited, circular-safe. */
export function inspect(value: unknown, opts: InspectOptions = {}): string {
  const maxDepth = opts.depth === null ? Infinity : (opts.depth ?? 2);
  const seen = new WeakSet<object>();

  const fmt = (v: unknown, depth: number): string => {
    if (v === null) return "null";
    if (v === undefined) return "undefined";
    const t = typeof v;
    if (t === "string") return `'${(v as string).replace(/'/g, "\\'")}'`; // inspect always quotes strings
    if (t === "number" || t === "boolean" || t === "bigint") return String(v);
    if (t === "symbol") return (v as symbol).toString();
    if (t === "function") {
      const name = (v as { name?: string }).name;
      return `[Function${name ? ": " + name : " (anonymous)"}]`;
    }
    const obj = v as object;
    if (seen.has(obj)) return "[Circular *1]";
    if (v instanceof Date) return (v as Date).toISOString();
    if (v instanceof RegExp) return String(v);
    if (v instanceof Error) return (v as Error).stack || `${(v as Error).name}: ${(v as Error).message}`;
    if (depth > maxDepth) return Array.isArray(v) ? "[Array]" : "[Object]";

    seen.add(obj);
    try {
      if (Array.isArray(v)) {
        return `[ ${v.map((item) => fmt(item, depth + 1)).join(", ")} ]`.replace("[  ]", "[]");
      }
      if (v instanceof Map) {
        const entries = [...v.entries()].map(([k, val]) => `${fmt(k, depth + 1)} => ${fmt(val, depth + 1)}`);
        return `Map(${v.size}) { ${entries.join(", ")} }`;
      }
      if (v instanceof Set) {
        return `Set(${v.size}) { ${[...v].map((item) => fmt(item, depth + 1)).join(", ")} }`;
      }
      const entries = Object.entries(obj).map(([k, val]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : `'${k}'`}: ${fmt(val, depth + 1)}`);
      const ctor = obj.constructor && obj.constructor.name !== "Object" ? obj.constructor.name + " " : "";
      return entries.length === 0 ? `${ctor}{}` : `${ctor}{ ${entries.join(", ")} }`;
    } finally {
      seen.delete(obj);
    }
  };
  return fmt(value, 0);
}

/** printf-style formatting (`util.format`). */
export function format(...args: unknown[]): string {
  if (typeof args[0] !== "string") return args.map((a) => (typeof a === "string" ? a : inspect(a))).join(" ");
  const fmtStr = args[0];
  let i = 1;
  let out = fmtStr.replace(/%[sdifjoO%]/g, (token) => {
    if (token === "%%") return "%";
    if (i >= args.length) return token;
    const arg = args[i++];
    switch (token) {
      case "%s":
        return typeof arg === "object" && arg !== null ? inspect(arg) : String(arg);
      case "%d":
      case "%i":
        return String(parseInt(String(arg), 10));
      case "%f":
        return String(parseFloat(String(arg)));
      case "%j":
        try {
          return JSON.stringify(arg);
        } catch {
          return "[Circular]";
        }
      case "%o":
      case "%O":
        return inspect(arg);
      default:
        return token;
    }
  });
  // Trailing args with no placeholder are appended space-separated.
  for (; i < args.length; i++) {
    const a = args[i];
    out += " " + (typeof a === "string" ? a : inspect(a));
  }
  return out;
}

/** Runtime type guards (`util.types`). The commonly-checked subset. */
export const types = {
  isDate: (v: unknown): v is Date => v instanceof Date,
  isRegExp: (v: unknown): v is RegExp => v instanceof RegExp,
  isNativeError: (v: unknown): v is Error => v instanceof Error,
  isPromise: (v: unknown): boolean => !!v && typeof (v as { then?: unknown }).then === "function",
  isMap: (v: unknown): v is Map<unknown, unknown> => v instanceof Map,
  isSet: (v: unknown): v is Set<unknown> => v instanceof Set,
  isTypedArray: (v: unknown): boolean => ArrayBuffer.isView(v) && !(v instanceof DataView),
  isUint8Array: (v: unknown): v is Uint8Array => v instanceof Uint8Array,
  isArrayBuffer: (v: unknown): v is ArrayBuffer => v instanceof ArrayBuffer,
  isAsyncFunction: (v: unknown): boolean => typeof v === "function" && v.constructor?.name === "AsyncFunction",
};

/** Wrap a function to warn once when first used (`util.deprecate`). */
export function deprecate<T extends (...a: unknown[]) => unknown>(fn: T, msg: string): T {
  let warned = false;
  return function (this: unknown, ...args: unknown[]) {
    if (!warned) {
      warned = true;
      console.warn(`DeprecationWarning: ${msg}`);
    }
    return fn.apply(this, args);
  } as T;
}

/** Deep structural + type equality (`util.isDeepStrictEqual`). */
export function isDeepStrictEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => isDeepStrictEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** `util.debuglog` — returns a logger gated on NODE_DEBUG (no-op by default). */
export function debuglog(section: string): (...a: unknown[]) => void {
  const enabled = (globalThis as { process?: { env?: Record<string, string> } }).process?.env?.NODE_DEBUG?.includes(section);
  return enabled ? (...a: unknown[]) => console.error(`${section.toUpperCase()}:`, format(...a)) : () => {};
}

// Re-export the platform globals under util's names (alias to locals first).
const _TextEncoder = globalThis.TextEncoder;
const _TextDecoder = globalThis.TextDecoder;
export { _TextEncoder as TextEncoder, _TextDecoder as TextDecoder };

export default {
  promisify,
  callbackify,
  inherits,
  inspect,
  format,
  types,
  deprecate,
  isDeepStrictEqual,
  debuglog,
  TextEncoder,
  TextDecoder,
};
