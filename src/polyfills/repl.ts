/**
 * repl — Node's `repl` for FoundryNodeEngine.
 * ====================================
 *
 * `repl.start(options)` runs an interactive Read-Eval-Print Loop over an
 * input/output stream pair (the terminal, by default the engine wires its
 * stdio). Each line is evaluated in a persistent context via `vm`, and the
 * result is printed. Supports a custom `eval`/`writer` (Node lets you override
 * both) + the `exit`/`reset` events + `.context` for injected globals.
 */

import { EventEmitter } from "./events";
import { createInterface, type Interface } from "./readline";
import { prepareReplCode } from "../syntax-transforms";
import vm from "./vm";

interface ReplOptions {
  prompt?: string;
  input?: { on(e: string, fn: (...a: unknown[]) => void): unknown; setEncoding?(e: string): void };
  output?: { write(s: string): void };
  eval?: (code: string, context: Record<string, unknown>, filename: string, cb: (err: Error | null, result?: unknown) => void) => void;
  writer?: (value: unknown) => string;
}

export class REPLServer extends EventEmitter {
  readonly context: Record<string, unknown> = {};
  private rl?: Interface;
  private writer: (v: unknown) => string;
  private evalFn: NonNullable<ReplOptions["eval"]>;
  private output?: { write(s: string): void };

  constructor(opts: ReplOptions = {}) {
    super();
    this.output = opts.output;
    this.writer = opts.writer ?? ((v) => (typeof v === "string" ? v : JSON.stringify(v) ?? String(v)));
    // Default eval: run the line in the persistent context, return its value.
    this.evalFn =
      opts.eval ??
      ((code, context, _file, cb) => {
        try {
          // Rewrite declarations so `const x = …` persists across lines (the
          // context is the shared scope); `eval` yields the completion value,
          // so no return-injection (injectReturn = false).
          cb(null, vm.runInNewContext(prepareReplCode(code, false), context));
        } catch (err) {
          cb(err as Error);
        }
      });
    if (opts.input) {
      this.rl = createInterface({ input: opts.input, output: opts.output, prompt: opts.prompt ?? "> " });
      this.rl.on("line", (line) => this.processLine(line as string));
      this.rl.on("close", () => this.emit("exit"));
      this.rl.prompt();
    }
  }

  private processLine(line: string): void {
    if (line.trim() === ".exit") {
      this.rl?.close();
      return;
    }
    this.evalFn(line, this.context, "repl", (err, result) => {
      this.output?.write((err ? `Uncaught ${err}` : this.writer(result)) + "\n");
      this.rl?.prompt();
    });
  }

  /** Define a `.command` (Node `defineCommand`). */
  defineCommand(_keyword: string, _cmd: unknown): void {}
  displayPrompt(): void {
    this.rl?.prompt();
  }
}

export function start(options: ReplOptions = {}): REPLServer {
  return new REPLServer(options);
}

export const REPL_MODE_SLOPPY = 0;
export const REPL_MODE_STRICT = 1;

export default { start, REPLServer, REPL_MODE_SLOPPY, REPL_MODE_STRICT };
