/**
 * shell-builtins — the shell's built-in commands.
 * ===============================================
 *
 * These run inside the shell process (they mutate shell state — cwd, env,
 * aliases — directly through the context), unlike external commands
 * (ls/git/npm, registered in P10) which are pure handlers. `exit` unwinds via
 * a thrown `ShellExit` the Shell catches to stop the script.
 */

import { type CommandHandler, type ShellContext, type ShellResult, ok, fail } from "./shell-types";

/** Thrown by `exit` to stop the running script with a code. */
export class ShellExit extends Error {
  constructor(public readonly code: number) {
    super(`exit ${code}`);
  }
}

// Aliases live on the context (the interpreter expands them); builtins below
// read/write them via `ctx.aliases`.
export interface BuiltinContext extends ShellContext {
  aliases: Map<string, string>;
}

const cd: CommandHandler = (args, ctx) => {
  const target = args[0] ?? ctx.env.HOME ?? "/";
  const dest = ctx.resolve(target === "-" ? (ctx.env.OLDPWD ?? ctx.cwd) : target);
  if (!ctx.exists(dest)) return fail(`cd: ${target}: No such file or directory`);
  ctx.env.OLDPWD = ctx.cwd;
  ctx.setCwd(dest);
  return ok();
};

const pwd: CommandHandler = (_args, ctx) => ok(ctx.cwd + "\n");

const echo: CommandHandler = (args, _ctx) => {
  let noNewline = false;
  let rest = args;
  if (args[0] === "-n") {
    noNewline = true;
    rest = args.slice(1);
  }
  return ok(rest.join(" ") + (noNewline ? "" : "\n"));
};

const printf: CommandHandler = (args, _ctx) => {
  // Minimal printf: %s substitution + \n escapes (covers the common usage).
  const fmt = (args[0] ?? "").replace(/\\n/g, "\n").replace(/\\t/g, "\t");
  let i = 1;
  return ok(fmt.replace(/%s/g, () => args[i++] ?? ""));
};

const exportBuiltin: CommandHandler = (args, ctx) => {
  for (const arg of args) {
    const eq = arg.indexOf("=");
    // setEnv hits the REAL shell env (ctx.env may be a per-command merged copy).
    if (eq >= 0) ctx.setEnv(arg.slice(0, eq), arg.slice(eq + 1));
    // `export NAME` (already set) is a no-op here (all vars are "exported").
  }
  return ok();
};

const unset: CommandHandler = (args, ctx) => {
  for (const name of args) ctx.unsetEnv(name);
  return ok();
};

const env: CommandHandler = (_args, ctx) =>
  ok(Object.entries(ctx.env).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");

const exit: CommandHandler = (args) => {
  throw new ShellExit(args[0] ? parseInt(args[0], 10) || 0 : 0);
};

const colon: CommandHandler = () => ok();
const trueCmd: CommandHandler = () => ok();
const falseCmd: CommandHandler = () => fail("", 1);

const set: CommandHandler = (args, ctx) => {
  // `set` with no args prints the env; option flags (-e, -x, …) are accepted
  // but not enforced (no real job control in-browser).
  if (args.length === 0) return env([], ctx);
  return ok();
};

const aliasCmd: CommandHandler = (args, ctx) => {
  const c = ctx as BuiltinContext;
  if (args.length === 0) {
    return ok([...c.aliases].map(([k, v]) => `alias ${k}='${v}'`).join("\n") + (c.aliases.size ? "\n" : ""));
  }
  for (const arg of args) {
    const eq = arg.indexOf("=");
    if (eq >= 0) c.aliases.set(arg.slice(0, eq), arg.slice(eq + 1));
  }
  return ok();
};

const unalias: CommandHandler = (args, ctx) => {
  const c = ctx as BuiltinContext;
  for (const name of args) c.aliases.delete(name);
  return ok();
};

const type: CommandHandler = (args, ctx) => {
  const c = ctx as BuiltinContext;
  const name = args[0];
  if (BUILTIN_NAMES.has(name)) return ok(`${name} is a shell builtin\n`);
  if (c.aliases.has(name)) return ok(`${name} is aliased to \`${c.aliases.get(name)}'\n`);
  return ok(`${name} is ${name}\n`);
};

// `source`/`.` — run a script file in the current shell.
const source: CommandHandler = async (args, ctx) => {
  const path = ctx.resolve(args[0] ?? "");
  if (!ctx.exists(path)) return fail(`source: ${args[0]}: No such file or directory`);
  return ctx.run(new TextDecoder().decode(ctx.readFile(path)));
};

/** The builtin table. Keys are command names; the Shell consults this first. */
export const BUILTINS: Record<string, CommandHandler> = {
  cd, pwd, echo, printf, export: exportBuiltin, unset, env, printenv: env,
  exit, ":": colon, true: trueCmd, false: falseCmd, set, alias: aliasCmd, unalias, type, source, ".": source,
};

export const BUILTIN_NAMES = new Set(Object.keys(BUILTINS));

// Re-export the result helpers some builtins want for symmetry.
export type { ShellResult };
