/**
 * shell-types — the AST + runtime types shared across the shell.
 * ==============================================================
 *
 * A command line parses into a `Script` (a list of and-or lists separated by
 * `;`/`&`); each and-or list is pipelines joined by `&&`/`||`; each pipeline is
 * simple commands joined by `|`. Words are sequences of quoted/unquoted
 * segments so the interpreter knows where `$`-expansion + globbing apply.
 */

import type { MemoryVolume } from "../memory-volume";

/** A piece of a word, tagged with how it was quoted (drives expansion). */
export interface WordSegment {
  text: string;
  // none → expand $vars + glob; double → expand $vars, no glob; single → literal.
  quote: "none" | "single" | "double";
}
export type Word = WordSegment[];

export type RedirectOp = ">" | ">>" | "<";
export interface Redirect {
  op: RedirectOp;
  target: Word;
}

/** A single command: `VAR=val name arg1 arg2 > out`, or a `( … )` subshell. */
export interface SimpleCommand {
  type: "command";
  assignments: Array<{ name: string; value: Word }>;
  name: Word | null; // null = assignment-only (sets shell env)
  args: Word[];
  redirects: Redirect[];
}
export interface Subshell {
  type: "subshell";
  body: Script;
  redirects: Redirect[];
}
export type Command = SimpleCommand | Subshell;

export interface Pipeline {
  commands: Command[]; // joined by `|`
}
export interface AndOrList {
  // first pipeline, then [operator, pipeline] pairs
  first: Pipeline;
  rest: Array<{ op: "&&" | "||"; pipeline: Pipeline }>;
}
export interface Script {
  // each entry runs in sequence; `background` mirrors a trailing `&`
  lists: Array<{ list: AndOrList; background: boolean }>;
}

/** Result of running a command/pipeline/script. */
export interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** What a command handler receives. `stdin` is the piped/redirected input;
 *  mutating cwd/env goes through the setters so the shell state stays in sync. */
export interface ShellContext {
  cwd: string;
  env: Record<string, string>;
  stdin: string;
  // The volume + path helpers the command operates on.
  readFile(path: string): Uint8Array;
  writeFile(path: string, data: Uint8Array | string): void;
  exists(path: string): boolean;
  resolve(path: string): string; // resolve relative to cwd
  setCwd(dir: string): void;
  // setEnv/unsetEnv mutate the REAL shell env (so `export`/`unset` persist);
  // `env` above may be a per-command merged copy (for `FOO=bar cmd` scoping).
  setEnv(name: string, value: string): void;
  unsetEnv(name: string): void;
  // Run a nested command line (for command substitution + builtins like `sh -c`).
  run(line: string, stdin?: string): Promise<ShellResult>;
  // Direct volume access for rich commands (ls -l/find/git need readdir+stat+
  // mkdir+rm). Builtins use the abstracted helpers above; external commands
  // (P10: ls/find/git/…) operate on the volume through this.
  vol: MemoryVolume;
  // True when this command is being run via `execSync` (tier-1, single-thread).
  // An inherently-async command (git clone/fetch/pull/push, npm install/run)
  // must then FAIL FAST with `syncAsyncError` — BEFORE starting any I/O — rather
  // than kick off a network fetch whose promise is then discarded (which would
  // leak an unhandled rejection). Undefined/false on the async `exec` path.
  sync?: boolean;
}

/** A command implementation (builtin or external like git/npm — registered in P10). */
export type CommandHandler = (args: string[], ctx: ShellContext) => Promise<ShellResult> | ShellResult;

/** The error a command/`execSync` throws when an async command is hit on the
 *  single-thread sync path (tier-1). One definition shared by the interpreter's
 *  `assertSync` guard and the commands that fail fast (git/pkg) so the message +
 *  `ERR_SYNC_ASYNC` code never drift. The message names the SAB sync-channel
 *  (tier-2, worker mode) as the way to run it synchronously. */
export function syncAsyncError(what: string): Error {
  return Object.assign(
    new Error(
      `execSync: '${what}' needs the SAB sync-channel (synchronous cross-thread exec via the runtime's worker mode — P14); not runnable synchronously on this thread. Use child_process.exec/spawn meanwhile.`,
    ),
    { code: "ERR_SYNC_ASYNC" },
  );
}

export const ok = (stdout = "", exitCode = 0, stderr = ""): ShellResult => ({ stdout, stderr, exitCode });
export const fail = (stderr: string, exitCode = 1): ShellResult => ({ stdout: "", stderr, exitCode });
