/**
 * misc — small system + data utilities.
 * ======================================
 *
 * Two kinds live here: pure system info (`clear`/`date`/`whoami`/`hostname`/
 * `seq`/`help`) and "data" commands built on capabilities the engine already
 * ships, exposed at the shell for the first time:
 *   - `diff`  → the git engine's `unifiedDiff`
 *   - `gzip` / `gunzip` → the `zlib` polyfill (`gzipSync`/`gunzipSync`)
 *
 * `date` reads `deps.now` (so tests can fix the clock, same seam git uses);
 * `help` reads the live command list. A factory, like `searchCommands`, so it
 * can close over both.
 */

import { type CommandHandler, ok, fail } from "../shell-types";
import type { CommandDeps } from "./deps";
import { parseArgs } from "./arg-parse";
import { unifiedDiff } from "../git/diff";
import { gzipSync, gunzipSync } from "../../polyfills/zlib";
import { BUILTIN_NAMES } from "../shell-builtins";

const dec = (b: Uint8Array) => new TextDecoder().decode(b);

// One-line descriptions for `help`'s two-column listing. Keep each ≤ ~40 chars
// so a `<name> <desc>` row never wraps a typical terminal.
const COMMAND_HELP: Record<string, string> = {
  // builtins
  cd: "change the working directory",
  pwd: "print the working directory",
  echo: "print arguments",
  printf: "format and print (%s, \\n)",
  export: "set an environment variable",
  unset: "remove an environment variable",
  env: "print the environment",
  printenv: "print the environment",
  set: "print the environment / set options",
  alias: "define or list aliases",
  unalias: "remove an alias",
  type: "show how a name resolves",
  source: "run a script in this shell",
  ".": "run a script in this shell",
  exit: "exit the shell",
  true: "do nothing, succeed",
  false: "do nothing, fail",
  ":": "no-op (always succeeds)",
  // file ops
  ls: "list directory contents (-l, -a)",
  cat: "print file(s) or stdin",
  touch: "create a file / bump mtime",
  mkdir: "create directories (-p)",
  rmdir: "remove empty directories",
  rm: "remove files/dirs (-r, -f)",
  cp: "copy files/dirs (-r)",
  mv: "move or rename files",
  ln: "create links (-s for symlink)",
  chmod: "change file mode bits",
  realpath: "resolve to an absolute path",
  stat: "show size, type and mode",
  du: "disk usage of a tree (-h)",
  truncate: "set a file's size (-s SIZE)",
  cmp: "compare two files byte-by-byte",
  tee: "stdin to file(s) + stdout (-a)",
  tree: "print a directory tree",
  // text + data
  grep: "search lines by pattern",
  head: "first N lines (-n)",
  tail: "last N lines (-n)",
  wc: "count lines/words/bytes",
  sort: "sort lines (-n, -r, -u)",
  uniq: "drop adjacent duplicates (-c)",
  tr: "translate or delete characters",
  cut: "select columns/fields",
  sed: "stream edit (s/re/repl/flags)",
  rev: "reverse chars of each line",
  tac: "reverse the order of lines",
  nl: "number lines",
  base64: "encode/decode base64 (-d)",
  diff: "unified diff of two files",
  gzip: "compress a file (-k to keep)",
  gunzip: "decompress a .gz file (-k)",
  seq: "print a sequence of numbers",
  // search
  find: "find files in a tree",
  which: "locate a command",
  basename: "strip directory and suffix",
  dirname: "strip the last path component",
  // system
  clear: "clear the screen",
  date: "print the current date/time",
  whoami: "print the current user",
  hostname: "print the hostname",
  help: "list all commands (this)",
  // runtime
  node: "run a JS/TypeScript file",
  npm: "install or run packages",
  pnpm: "install or run packages (pnpm)",
  yarn: "install or run packages (yarn)",
  bun: "install or run packages (bun)",
  git: "version control (init, commit…)",
};

/** Build the misc command table, bound to `deps` (clock) + a live name list. */
export function miscCommands(deps: CommandDeps, getNames: () => string[]): Record<string, CommandHandler> {
  // Clear the screen + scrollback (the terminal interprets the escapes; harmless
  // as plain output anywhere else).
  const clear: CommandHandler = () => ok("\x1b[2J\x1b[3J\x1b[H");

  const date: CommandHandler = () => ok(new Date(deps.now?.() ?? Date.now()).toString() + "\n");

  const whoami: CommandHandler = (_args, ctx) => ok((ctx.env.USER || ctx.env.LOGNAME || "user") + "\n");

  const hostname: CommandHandler = (_args, ctx) => ok((ctx.env.HOSTNAME || "localhost") + "\n");

  // seq [START [STEP]] END — inclusive integer/float range.
  const seq: CommandHandler = (args) => {
    const nums = args.map(Number);
    if (nums.length === 0 || nums.some((n) => Number.isNaN(n))) return fail("usage: seq [START [STEP]] END\n", 1);
    let start = 1;
    let step = 1;
    let end: number;
    if (nums.length === 1) end = nums[0];
    else if (nums.length === 2) [start, end] = nums;
    else [start, step, end] = nums;
    if (step === 0) return fail("seq: zero increment\n", 1);
    const out: string[] = [];
    if (step > 0) for (let i = start; i <= end; i += step) out.push(String(i));
    else for (let i = start; i >= end; i += step) out.push(String(i));
    return ok(out.join("\n") + (out.length ? "\n" : ""));
  };

  // Two-column listing: command on the left, one-line description on the right.
  // Builtins aren't in getNames() (the registered set) — merge them so help is
  // the complete picture, the way a real shell's `help` is. Every line is kept
  // short so it never overflows the terminal width.
  const help: CommandHandler = () => {
    const names = [...new Set([...getNames(), ...BUILTIN_NAMES])].sort();
    const pad = Math.min(12, Math.max(...names.map((n) => n.length)) + 2);
    const rows = names.map((n) => `  ${n.padEnd(pad)}${COMMAND_HELP[n] ?? ""}`.replace(/\s+$/, ""));
    return ok(
      `${names.length} commands:\n` +
        rows.join("\n") +
        "\n\nShell features:\n" +
        "  pipes      a | b | c\n" +
        "  redirects  > file   >> file   < file\n" +
        "  globs      *.js   src/**\n" +
        "  variables  $HOME   ${VAR}   $(command)\n" +
        "  logic      a && b   a || b   ( subshell )\n",
    );
  };

  // diff FILE1 FILE2 — unified diff via the git engine. Exit 1 when they differ.
  const diff: CommandHandler = (args, ctx) => {
    const { positionals } = parseArgs(args);
    if (positionals.length < 2) return fail("usage: diff FILE1 FILE2\n", 2);
    const [a, b] = positionals;
    const absA = ctx.resolve(a);
    const absB = ctx.resolve(b);
    if (!ctx.vol.existsSync(absA)) return fail(`diff: ${a}: No such file or directory\n`, 2);
    if (!ctx.vol.existsSync(absB)) return fail(`diff: ${b}: No such file or directory\n`, 2);
    const ta = dec(ctx.vol.readFileSync(absA));
    const tb = dec(ctx.vol.readFileSync(absB));
    if (ta === tb) return ok();
    return { stdout: unifiedDiff(ta, tb, a, b), stderr: "", exitCode: 1 };
  };

  // gzip [-k] FILE... — write FILE.gz (removes FILE unless -k), report the ratio.
  const gzip: CommandHandler = (args, ctx) => {
    const { flags, positionals } = parseArgs(args);
    const keep = flags.has("k");
    if (positionals.length === 0) return fail("usage: gzip [-k] FILE...\n", 1);
    let out = "";
    let stderr = "";
    let code = 0;
    for (const f of positionals) {
      const abs = ctx.resolve(f);
      if (!ctx.vol.existsSync(abs) || ctx.vol.statSync(abs).isDirectory()) {
        stderr += `gzip: ${f}: No such file or directory\n`;
        code = 1;
        continue;
      }
      const raw = ctx.vol.readFileSync(abs);
      const gz = gzipSync(raw);
      ctx.vol.writeFileSync(abs + ".gz", gz);
      if (!keep) ctx.vol.rmSync(abs);
      const pct = raw.length ? Math.round((1 - gz.length / raw.length) * 100) : 0;
      out += `${f}: ${raw.length} → ${gz.length} bytes (${pct}% smaller) → ${f}.gz\n`;
    }
    return { stdout: out, stderr, exitCode: code };
  };

  // gunzip [-k] FILE.gz... — restore FILE (removes FILE.gz unless -k).
  const gunzip: CommandHandler = (args, ctx) => {
    const { flags, positionals } = parseArgs(args);
    const keep = flags.has("k");
    if (positionals.length === 0) return fail("usage: gunzip [-k] FILE.gz...\n", 1);
    let out = "";
    let stderr = "";
    let code = 0;
    for (const f of positionals) {
      const abs = ctx.resolve(f);
      if (!ctx.vol.existsSync(abs)) {
        stderr += `gunzip: ${f}: No such file or directory\n`;
        code = 1;
        continue;
      }
      try {
        const raw = gunzipSync(ctx.vol.readFileSync(abs));
        const dest = f.endsWith(".gz") ? abs.slice(0, -3) : abs + ".out";
        ctx.vol.writeFileSync(dest, raw);
        if (!keep) ctx.vol.rmSync(abs);
        out += `${f} → ${f.endsWith(".gz") ? f.slice(0, -3) : f + ".out"} (${raw.length} bytes)\n`;
      } catch {
        stderr += `gunzip: ${f}: not in gzip format\n`;
        code = 1;
      }
    }
    return { stdout: out, stderr, exitCode: code };
  };

  return { clear, date, whoami, hostname, seq, help, diff, gzip, gunzip };
}
