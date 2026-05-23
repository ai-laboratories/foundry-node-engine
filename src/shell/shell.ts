/**
 * Shell — the runtime's shell, tying parser + interpreter + builtins together.
 * ============================================================================
 *
 * Owns the shell state (cwd, env, aliases, last exit) over a MemoryVolume, a
 * registry of external commands (P10 registers ls/git/npm/node/…), and exposes
 * `exec(line, stdin)` → ShellResult plus tab `complete(line)`. This is what the
 * terminal drives and what the `child_process` shell-runner seam (P7) calls.
 */

import type { MemoryVolume } from "../memory-volume";
import { Interpreter, type ShellState } from "./shell-interpreter";
import { complete, type CompletionResult } from "./shell-completions";
import type { CommandHandler, ShellResult } from "./shell-types";

export interface ShellOptions {
  cwd?: string;
  env?: Record<string, string>;
}

export class Shell {
  private state: ShellState;
  private commands = new Map<string, CommandHandler>();
  private interpreter: Interpreter;

  constructor(
    private vol: MemoryVolume,
    opts: ShellOptions = {},
  ) {
    this.state = {
      cwd: opts.cwd ?? "/",
      env: { HOME: "/home/user", PATH: "/usr/local/bin:/usr/bin:/bin", PWD: opts.cwd ?? "/", ...opts.env },
      aliases: new Map(),
      lastExit: 0,
    };
    this.interpreter = new Interpreter(vol, this.state, (name) => this.commands.get(name));
  }

  /** Register an external command (P10: ls/git/npm/node/…). */
  registerCommand(name: string, handler: CommandHandler): void {
    this.commands.set(name, handler);
  }
  /** Register many at once. */
  registerCommands(handlers: Record<string, CommandHandler>): void {
    for (const [name, h] of Object.entries(handlers)) this.commands.set(name, h);
  }
  /** Every command name (builtins + registered) — for completion + `type`. */
  commandNames(): string[] {
    return [...this.commands.keys()];
  }

  /** Run a command line; returns combined stdout/stderr + exit code. PWD is
   *  kept in sync with cwd after each run (so `echo $PWD` is correct). */
  async exec(line: string, stdin = ""): Promise<ShellResult> {
    const result = await this.interpreter.run(line, stdin);
    this.state.env.PWD = this.state.cwd;
    return result;
  }

  /** Run a command line SYNCHRONOUSLY (backs `child_process.execSync`/
   *  `spawnSync`). Works for the synchronous command set; an async command
   *  (install / git-remote / `npm run`) throws `ERR_SYNC_ASYNC`. */
  execSync(line: string, stdin = ""): ShellResult {
    const result = this.interpreter.runSync(line, stdin);
    this.state.env.PWD = this.state.cwd;
    return result;
  }

  /** Point the shell at a cwd/env. The exec-host (tier-2 `execSync`) calls this
   *  to honour the calling worker's context before running an async command. */
  setContext(cwd: string, env: Record<string, string>): void {
    this.state.cwd = cwd;
    this.state.env = { ...env, PWD: cwd };
  }

  /** Tab-completion for the current line. */
  complete(line: string): CompletionResult {
    return complete(line, this.state.cwd, this.vol, this.commandNames());
  }

  get cwd(): string {
    return this.state.cwd;
  }
  get env(): Record<string, string> {
    return this.state.env;
  }
  get lastExit(): number {
    return this.state.lastExit;
  }
}
