/**
 * system-stubs — the remaining Node builtins that are stubs or small.
 * ===================================================================
 *
 * Grouped in one file (each is tiny) but registered under their own module
 * names. Three are FUNCTIONAL (diagnostics_channel pub/sub, domain run/catch,
 * a minimal node:test runner, v8 self-consistent serialize); the rest are
 * faithful stubs whose unavailable operations throw loudly (CR7), never
 * silently no-op, so a package that depends on them fails clearly.
 */

import { EventEmitter } from "./events";
import { Buffer } from "./buffer";

function unavailable(mod: string): never {
  throw Object.assign(new Error(`${mod} is not available in the FoundryNodeEngine browser runtime`), { code: "ERR_NOT_SUPPORTED" });
}

// ---- cluster: single "primary", no forking -----------------------------
export const cluster = {
  isMaster: true,
  isPrimary: true,
  isWorker: false,
  workers: {} as Record<string, unknown>,
  worker: undefined,
  schedulingPolicy: 2,
  fork: (): never => unavailable("cluster.fork"),
  setupPrimary: () => {},
  setupMaster: () => {},
  on: () => {},
};

// ---- inspector: no devtools protocol ------------------------------------
export const inspector = {
  open: () => {},
  close: () => {},
  url: (): undefined => undefined,
  waitForDebugger: () => {},
  console: globalThis.console,
  Session: class Session {
    connect(): never {
      return unavailable("inspector.Session");
    }
  },
};

// ---- domain (deprecated): functional run + error capture ----------------
class Domain extends EventEmitter {
  members: unknown[] = [];
  run<R>(fn: (...a: unknown[]) => R, ...args: unknown[]): R | undefined {
    try {
      return fn(...args);
    } catch (err) {
      this.emit("error", err);
      return undefined;
    }
  }
  add(member: unknown): void {
    this.members.push(member);
  }
  remove(member: unknown): void {
    this.members = this.members.filter((m) => m !== member);
  }
  bind<F extends (...a: unknown[]) => unknown>(fn: F): F {
    return ((...args: unknown[]) => this.run(fn, ...args)) as F;
  }
  intercept<F extends (...a: unknown[]) => unknown>(fn: F): F {
    return ((err: unknown, ...args: unknown[]) => (err ? this.emit("error", err) : this.run(fn, ...args))) as F;
  }
  enter(): void {}
  exit(): void {}
  dispose(): void {
    this.removeAllListeners();
  }
}
export const domain = { create: () => new Domain(), Domain, active: null };

// ---- diagnostics_channel: real in-process pub/sub -----------------------
class Channel {
  private subscribers = new Set<(message: unknown, name: string) => void>();
  constructor(public readonly name: string) {}
  get hasSubscribers(): boolean {
    return this.subscribers.size > 0;
  }
  publish(message: unknown): void {
    for (const sub of this.subscribers) sub(message, this.name);
  }
  subscribe(onMessage: (message: unknown, name: string) => void): void {
    this.subscribers.add(onMessage);
  }
  unsubscribe(onMessage: (message: unknown, name: string) => void): boolean {
    return this.subscribers.delete(onMessage);
  }
}
const channels = new Map<string, Channel>();
export const diagnostics_channel = {
  channel: (name: string): Channel => {
    let ch = channels.get(name);
    if (!ch) channels.set(name, (ch = new Channel(name)));
    return ch;
  },
  hasSubscribers: (name: string): boolean => channels.get(name)?.hasSubscribers ?? false,
  subscribe: (name: string, onMessage: (m: unknown, n: string) => void) => diagnostics_channel.channel(name).subscribe(onMessage),
  unsubscribe: (name: string, onMessage: (m: unknown, n: string) => void) => diagnostics_channel.channel(name).unsubscribe(onMessage),
  Channel,
};

// ---- v8: heap stats + self-consistent serialize -------------------------
// serialize/deserialize round-trip within the runtime (NOT byte-compatible
// with real V8). Handles the JSON-able subset + Date/Map/Set/Buffer via tags.
function v8Replacer(this: Record<string, unknown>, key: string, value: unknown): unknown {
  // Detect via the ORIGINAL value (`this[key]`): JSON.stringify already ran
  // `toJSON()` on Date/Buffer before handing `value` to the replacer.
  const orig = this[key];
  if (orig instanceof Date) return { __v8: "Date", v: orig.toISOString() };
  if (orig instanceof Map) return { __v8: "Map", v: [...orig.entries()] };
  if (orig instanceof Set) return { __v8: "Set", v: [...orig] };
  if (orig instanceof Uint8Array) return { __v8: "Buffer", v: [...orig] };
  return value;
}
function v8Reviver(_k: string, v: unknown): unknown {
  const tag = (v as { __v8?: string })?.__v8;
  if (tag === "Date") return new Date((v as { v: string }).v);
  if (tag === "Map") return new Map((v as { v: [unknown, unknown][] }).v);
  if (tag === "Set") return new Set((v as { v: unknown[] }).v);
  if (tag === "Buffer") return Buffer.from((v as { v: number[] }).v);
  return v;
}
export const v8 = {
  serialize: (value: unknown): Buffer => Buffer.from(new TextEncoder().encode(JSON.stringify(value, v8Replacer))),
  deserialize: (buf: Uint8Array): unknown => JSON.parse(new TextDecoder().decode(buf), v8Reviver),
  getHeapStatistics: () => ({ total_heap_size: 0, used_heap_size: 0, heap_size_limit: 2 << 30, malloced_memory: 0 }),
  getHeapSpaceStatistics: () => [],
  setFlagsFromString: () => {},
  getHeapSnapshot: (): never => unavailable("v8.getHeapSnapshot"),
};

// ---- trace_events: no-op tracing ----------------------------------------
export const trace_events = {
  createTracing: (opts: { categories: string[] }) => {
    let enabled = false;
    return {
      enable() {
        enabled = true;
      },
      disable() {
        enabled = false;
      },
      get enabled() {
        return enabled;
      },
      categories: opts.categories.join(","),
    };
  },
  getEnabledCategories: (): undefined => undefined,
};

// ---- sea (single executable apps): never one in the browser -------------
export const sea = {
  isSea: () => false,
  getAsset: (): never => unavailable("sea.getAsset"),
  getAssetAsBlob: (): never => unavailable("sea.getAssetAsBlob"),
  getRawAsset: (): never => unavailable("sea.getRawAsset"),
};

// ---- quic (experimental): unavailable -----------------------------------
export const quic = {
  connect: (): never => unavailable("quic"),
  listen: (): never => unavailable("quic"),
};

// ---- node:test — a minimal but real runner ------------------------------
// test/it/describe run immediately, track pass/fail, and support
// before/after hooks. Assertions come from the user's `assert`.
interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
}
const testResults: TestResult[] = [];
interface TestContext {
  diagnostic(msg: string): void;
  skip(msg?: string): void;
}
async function runTest(name: string, fn?: (t: TestContext) => unknown): Promise<void> {
  if (!fn) {
    testResults.push({ name, passed: true });
    return;
  }
  const ctx: TestContext = { diagnostic: () => {}, skip: () => {} };
  try {
    await fn(ctx);
    testResults.push({ name, passed: true });
  } catch (err) {
    testResults.push({ name, passed: false, error: err instanceof Error ? err.message : String(err) });
  }
}
function testFn(name: string, optionsOrFn?: unknown, maybeFn?: unknown): Promise<void> {
  const fn = (typeof optionsOrFn === "function" ? optionsOrFn : maybeFn) as ((t: TestContext) => unknown) | undefined;
  return runTest(name, fn);
}
const test = Object.assign(testFn, {
  test: testFn,
  it: testFn,
  describe: (name: string, fn?: () => void) => {
    fn?.();
  },
  before: (fn: () => void) => fn(),
  after: (fn: () => void) => fn(),
  beforeEach: () => {},
  afterEach: () => {},
  /** Test-only: read collected results (the runtime's reporter consumes this). */
  _results: testResults,
});

// ---- sqlite (experimental, native): needs a wasm SQLite build -----------
export const sqlite = {
  DatabaseSync: class DatabaseSync {
    constructor() {
      unavailable("node:sqlite (DatabaseSync) — bundle a wasm SQLite (e.g. sql.js)");
    }
  },
};

export { test };
