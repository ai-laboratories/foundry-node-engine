/**
 * console — a `console` bound to an engine's process stdout/stderr.
 * =================================================================
 *
 * In the browser the ambient `console` writes to devtools; inside the runtime
 * we want the program's `console.log` to flow to the engine's stdout sink (so
 * spawned processes + the terminal capture it). The engine injects this as the
 * module-scope `console` global. Formatting reuses `util.format` (printf-style).
 */

import { format } from "./util";

interface ConsoleSink {
  stdout: { write(s: string): boolean };
  stderr: { write(s: string): boolean };
}

/** Build a console whose log/info/debug go to stdout and warn/error to stderr. */
export function createConsole(sink: ConsoleSink): Console {
  const out = (...a: unknown[]): void => void sink.stdout.write(format(...a) + "\n");
  const err = (...a: unknown[]): void => void sink.stderr.write(format(...a) + "\n");
  const counters = new Map<string, number>();
  const timers = new Map<string, number>();
  const con = {
    log: out,
    info: out,
    debug: out,
    dir: (obj: unknown) => out(obj),
    warn: err,
    error: err,
    trace: (...a: unknown[]) => err("Trace:", ...a),
    assert: (cond: unknown, ...a: unknown[]) => {
      if (!cond) err("Assertion failed:", ...a);
    },
    table: (data: unknown) => out(data),
    group: out,
    groupCollapsed: out,
    groupEnd: () => {},
    count: (label = "default") => {
      const n = (counters.get(label) ?? 0) + 1;
      counters.set(label, n);
      out(`${label}: ${n}`);
    },
    countReset: (label = "default") => counters.delete(label),
    time: (label = "default") => void timers.set(label, (globalThis.performance?.now?.() ?? 0)),
    timeEnd: (label = "default") => {
      const t = timers.get(label);
      if (t !== undefined) out(`${label}: ${((globalThis.performance?.now?.() ?? 0) - t).toFixed(3)}ms`);
      timers.delete(label);
    },
    clear: () => {},
  };
  // `console.Console` is a constructor in Node — expose it for compatibility.
  (con as unknown as { Console: unknown }).Console = class Console {};
  return con as unknown as Console;
}
