/**
 * register-builtins — the one place that wires polyfills into the registry.
 * =========================================================================
 *
 * Called once at engine construction. Grows by a line per polyfill phase as
 * each Node builtin is implemented. Keeping the registrations here (rather than
 * self-registering side-effects in each polyfill) means import order is
 * irrelevant and the full builtin set is visible in one file.
 *
 * NOT registered here: `process` (engine-specific — the engine returns its own
 * instance for `require('process')`), and `fs`/networking/etc. (later phases).
 */

import { registerCoreModule } from "./registry";
import { installErrorStackShim } from "./error-stack";
import * as pathPolyfill from "./path";
import eventsPolyfill from "./events";
import bufferPolyfill, { Buffer } from "./buffer";
import streamPolyfill from "./stream";
import stringDecoderPolyfill from "./string_decoder";
import utilPolyfill from "./util";
import osPolyfill from "./os";
import constantsPolyfill from "./constants";
import * as querystringPolyfill from "./querystring";
import urlPolyfill from "./url";
import punycodePolyfill from "./punycode";
import assertPolyfill from "./assert";
import { dns, dgram, tls, http2 } from "./net-stubs";
import cryptoPolyfill from "./crypto";
import zlibPolyfill from "./zlib";
import perfHooksPolyfill from "./perf_hooks";
import asyncHooksPolyfill from "./async_hooks";
import vmPolyfill from "./vm";
import readlinePolyfill from "./readline";
import ttyPolyfill from "./tty";
import replPolyfill from "./repl";
import { cluster, inspector, domain, diagnostics_channel, v8, trace_events, sea, quic, test, sqlite } from "./system-stubs";
import rollupPolyfill from "./rollup";
import rollupParseAstPolyfill from "./rollup-parse-ast";
import lightningcssPolyfill from "./lightningcss";

let registered = false;

/** Idempotently register every implemented builtin. Safe to call per engine. */
export function registerBuiltins(): void {
  if (registered) return;
  registered = true;

  // Give non-V8 engines (Firefox/Safari) V8's `Error.captureStackTrace` +
  // `prepareStackTrace` CallSite API, which Node packages like `depd` (an
  // Express dependency) rely on. No-op on V8 (Chrome/Node).
  installErrorStackShim();

  // P2 — POSIX path.
  registerCoreModule("path", pathPolyfill);

  // P3 — core polyfills. `node:` aliases are handled by the registry.
  registerCoreModule("events", eventsPolyfill);
  registerCoreModule("buffer", bufferPolyfill);
  registerCoreModule("stream", streamPolyfill);
  // Node exposes the readable/writable submodules under these names too.
  registerCoreModule(["stream/promises", "stream/web"], streamPolyfill);
  registerCoreModule("string_decoder", stringDecoderPolyfill);
  registerCoreModule(["util", "sys"], utilPolyfill); // `sys` is util's legacy alias
  registerCoreModule("util/types", utilPolyfill.types);
  registerCoreModule("os", osPolyfill);
  registerCoreModule("constants", constantsPolyfill);
  // `timers` / `timers/promises` are PER-ENGINE (keep-alive-bound to the
  // engine's process) — wired in ScriptEngine via createTimers, not here.
  registerCoreModule("querystring", querystringPolyfill);
  registerCoreModule("url", urlPolyfill);
  registerCoreModule("punycode", punycodePolyfill);
  registerCoreModule("assert", assertPolyfill);
  registerCoreModule("assert/strict", (assertPolyfill as unknown as { strict: unknown }).strict);

  // P6 — networking stubs (stateless → global). The stateful net/http/https/ws
  // are per-engine (engineModules), since each process owns its port space.
  registerCoreModule("dns", dns);
  registerCoreModule("dns/promises", dns.promises);
  registerCoreModule("dgram", dgram);
  registerCoreModule("tls", tls);
  registerCoreModule("http2", http2);

  // P7 — system polyfills (stateless → global). `child_process` is per-engine
  // (binds the engine's ProcessManager) and lives in engineModules.
  registerCoreModule("crypto", cryptoPolyfill);
  registerCoreModule("zlib", zlibPolyfill);
  registerCoreModule("perf_hooks", perfHooksPolyfill);
  registerCoreModule("async_hooks", asyncHooksPolyfill);
  registerCoreModule("vm", vmPolyfill);

  // P8 — remaining builtins (stateless → global). Engine-specific ones
  // (module/wasi + the napi host) are wired per-engine. `node:` prefixes are
  // normalised, so "test"/"sqlite"/"sea" also satisfy node:test/sqlite/sea.
  registerCoreModule("readline", readlinePolyfill);
  registerCoreModule("readline/promises", readlinePolyfill.promises);
  registerCoreModule("tty", ttyPolyfill);
  registerCoreModule("repl", replPolyfill);
  registerCoreModule("cluster", cluster);
  registerCoreModule("inspector", inspector);
  registerCoreModule("domain", domain);
  registerCoreModule("diagnostics_channel", diagnostics_channel);
  registerCoreModule("v8", v8);
  registerCoreModule("trace_events", trace_events);
  registerCoreModule("sea", sea);
  registerCoreModule("quic", quic);
  registerCoreModule("test", test);
  registerCoreModule("sqlite", sqlite);
  // P8 — bundler adapters the in-runtime build tooling uses. NOTE: `esbuild` is
  // PER-ENGINE (its `build()` reads from the engine's VFS) — wired in
  // ScriptEngine via createEsbuild, not registered globally here (P14c).
  registerCoreModule("rollup", rollupPolyfill);
  // Vite's dev server imports parseAst/parseAstAsync from this subpath; ours is
  // acorn-backed (ESTree parity) so the installed Rollup's NATIVE parser never
  // loads (no wasm32 binding exists) — see rollup-parse-ast.ts (P14c).
  registerCoreModule("rollup/parseAst", rollupParseAstPolyfill);
  registerCoreModule("lightningcss", lightningcssPolyfill);
}

/** The Node globals the engine injects into every module scope. Only things
 *  that are real Node globals AND not ambient in the browser belong here:
 *  `Buffer` (browser has none) and `global` (Node's alias for globalThis).
 *  `setTimeout`/`console`/`URL`/`TextEncoder`/`queueMicrotask` are ambient in
 *  both environments; `process` is passed as its own param. (`EventEmitter` is
 *  NOT a Node global — it's only `require('events')`.) */
export const ENGINE_GLOBALS: Record<string, unknown> = {
  Buffer,
  global: globalThis,
};

/** Test-only — allow re-registration after `_resetRegistry()`. */
export function _resetRegisteredFlag(): void {
  registered = false;
}
