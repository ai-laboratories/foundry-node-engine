/**
 * text — the text-processing command set (grep/sed/head/tail/wc/sort/…).
 * ======================================================================
 *
 * Each reads from its file operands or, when none, from `ctx.stdin` (so they
 * compose in pipelines: `cat f | grep x | sort`). Flags follow coreutils; the
 * regex-ish ones (grep/sed) use JS `RegExp` semantics, which is what scripts in
 * a JS runtime expect.
 */

import { type CommandHandler, type ShellContext, ok, fail } from "../shell-types";
import { parseArgs } from "./arg-parse";
import { bytesToBase64, base64ToBytes } from "../../helpers/byte-encoding";

const dec = (b: Uint8Array) => new TextDecoder().decode(b);

// Gather input: each named file's contents in order, else stdin. Missing files
// go to stderr; the caller decides the exit code.
function gather(files: string[], ctx: ShellContext): { text: string; errors: string[] } {
  if (files.length === 0) return { text: ctx.stdin, errors: [] };
  let text = "";
  const errors: string[] = [];
  for (const f of files) {
    const abs = ctx.resolve(f);
    if (!ctx.vol.existsSync(abs) || ctx.vol.statSync(abs).isDirectory()) errors.push(f);
    else text += dec(ctx.vol.readFileSync(abs));
  }
  return { text, errors };
}

// Split into lines without a trailing empty element (a final "\n" doesn't add a line).
function lines(text: string): string[] {
  if (text === "") return [];
  const parts = text.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

const grep: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  if (positionals.length === 0) return fail("usage: grep PATTERN [FILE...]\n", 2);
  const pattern = positionals[0];
  const files = positionals.slice(1);
  const ignoreCase = flags.has("i");
  const invert = flags.has("v");
  const showNum = flags.has("n");
  const countOnly = flags.has("c");
  const listFiles = flags.has("l");
  const recursive = flags.has("r") || flags.has("R");
  const fixed = flags.has("F");
  const re = new RegExp(fixed ? pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : pattern, ignoreCase ? "i" : "");

  // Build the (filename, line) stream. -r walks directories.
  const sources: Array<{ name: string | null; text: string }> = [];
  const errors: string[] = [];
  if (recursive) {
    const walk = (abs: string, display: string) => {
      const st = ctx.vol.statSync(abs);
      if (st.isDirectory()) for (const n of ctx.vol.readdirSync(abs)) walk(`${abs}/${n}`, `${display}/${n}`);
      else sources.push({ name: display, text: dec(ctx.vol.readFileSync(abs)) });
    };
    for (const f of files.length ? files : ["."]) {
      const abs = ctx.resolve(f);
      if (!ctx.vol.existsSync(abs)) errors.push(f);
      else walk(abs, f);
    }
  } else if (files.length === 0) {
    sources.push({ name: null, text: ctx.stdin });
  } else {
    for (const f of files) {
      const abs = ctx.resolve(f);
      if (!ctx.vol.existsSync(abs) || ctx.vol.statSync(abs).isDirectory()) errors.push(f);
      else sources.push({ name: f, text: dec(ctx.vol.readFileSync(abs)) });
    }
  }

  const withName = sources.length > 1 || recursive;
  let out = "";
  let matched = false;
  for (const src of sources) {
    const matchedLines: Array<{ n: number; line: string }> = [];
    lines(src.text).forEach((line, idx) => {
      if (re.test(line) !== invert) matchedLines.push({ n: idx + 1, line });
    });
    if (matchedLines.length) matched = true;
    if (listFiles) {
      if (matchedLines.length) out += `${src.name}\n`;
    } else if (countOnly) {
      out += (withName ? `${src.name}:` : "") + matchedLines.length + "\n";
    } else {
      for (const m of matchedLines) {
        out += (withName ? `${src.name}:` : "") + (showNum ? `${m.n}:` : "") + m.line + "\n";
      }
    }
  }
  const stderr = errors.map((f) => `grep: ${f}: No such file or directory\n`).join("");
  return { stdout: out, stderr, exitCode: matched ? 0 : errors.length ? 2 : 1 };
};

const head: CommandHandler = (args, ctx) => {
  const { options, positionals } = parseArgs(args, ["n"]);
  const n = parseInt(options.get("n") ?? "10", 10);
  const { text, errors } = gather(positionals, ctx);
  const out = lines(text).slice(0, n).map((l) => l + "\n").join("");
  return { stdout: out, stderr: errors.map((f) => `head: cannot open '${f}'\n`).join(""), exitCode: errors.length ? 1 : 0 };
};

const tail: CommandHandler = (args, ctx) => {
  const { options, positionals } = parseArgs(args, ["n"]);
  const n = parseInt(options.get("n") ?? "10", 10);
  const { text, errors } = gather(positionals, ctx);
  const all = lines(text);
  const out = all.slice(Math.max(0, all.length - n)).map((l) => l + "\n").join("");
  return { stdout: out, stderr: errors.map((f) => `tail: cannot open '${f}'\n`).join(""), exitCode: errors.length ? 1 : 0 };
};

const wc: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  const only = { l: flags.has("l"), w: flags.has("w"), c: flags.has("c") };
  const none = !only.l && !only.w && !only.c;
  const fmt = (text: string) => {
    const ls = lines(text).length;
    const ws = text.split(/\s+/).filter(Boolean).length;
    const cs = new TextEncoder().encode(text).length;
    const cols: string[] = [];
    if (none || only.l) cols.push(String(ls).padStart(7));
    if (none || only.w) cols.push(String(ws).padStart(7));
    if (none || only.c) cols.push(String(cs).padStart(7));
    return cols.join("");
  };
  if (positionals.length === 0) return ok(fmt(ctx.stdin) + "\n");
  let out = "";
  let stderr = "";
  let code = 0;
  for (const f of positionals) {
    const abs = ctx.resolve(f);
    if (!ctx.vol.existsSync(abs) || ctx.vol.statSync(abs).isDirectory()) {
      stderr += `wc: ${f}: No such file or directory\n`;
      code = 1;
      continue;
    }
    out += `${fmt(dec(ctx.vol.readFileSync(abs)))} ${f}\n`;
  }
  return { stdout: out, stderr, exitCode: code };
};

const sort: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  const { text, errors } = gather(positionals, ctx);
  let ls = lines(text);
  if (flags.has("n")) ls = ls.sort((a, b) => parseFloat(a) - parseFloat(b) || a.localeCompare(b));
  else ls = ls.sort((a, b) => a.localeCompare(b));
  if (flags.has("r")) ls.reverse();
  if (flags.has("u")) ls = ls.filter((l, i) => i === 0 || l !== ls[i - 1]);
  return { stdout: ls.map((l) => l + "\n").join(""), stderr: errors.map((f) => `sort: cannot read: ${f}\n`).join(""), exitCode: errors.length ? 2 : 0 };
};

const uniq: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  const { text, errors } = gather(positionals, ctx);
  const ls = lines(text);
  const count = flags.has("c");
  const out: string[] = [];
  let i = 0;
  while (i < ls.length) {
    let j = i + 1;
    while (j < ls.length && ls[j] === ls[i]) j++;
    out.push(count ? `${String(j - i).padStart(7)} ${ls[i]}` : ls[i]);
    i = j;
  }
  return { stdout: out.map((l) => l + "\n").join(""), stderr: errors.join(""), exitCode: errors.length ? 1 : 0 };
};

const tr: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  if (flags.has("d")) {
    const set = positionals[0] ?? "";
    return ok([...ctx.stdin].filter((ch) => !set.includes(ch)).join(""));
  }
  if (positionals.length < 2) return fail("usage: tr SET1 SET2\n", 1);
  const [from, to] = positionals;
  const map = new Map<string, string>();
  for (let i = 0; i < from.length; i++) map.set(from[i], to[Math.min(i, to.length - 1)]);
  return ok([...ctx.stdin].map((ch) => map.get(ch) ?? ch).join(""));
};

const cut: CommandHandler = (args, ctx) => {
  const { options, positionals } = parseArgs(args, ["d", "f", "c"]);
  const { text, errors } = gather(positionals, ctx);
  const delim = options.get("d") ?? "\t";
  const parseList = (s: string) => s.split(",").map((n) => parseInt(n, 10)).filter((n) => n >= 1);
  const out = lines(text).map((line) => {
    if (options.has("c")) {
      const idx = parseList(options.get("c")!);
      return idx.map((i) => line[i - 1] ?? "").join("");
    }
    const fields = line.split(delim);
    const idx = parseList(options.get("f") ?? "1");
    return idx.map((i) => fields[i - 1] ?? "").join(delim);
  });
  return { stdout: out.map((l) => l + "\n").join(""), stderr: errors.join(""), exitCode: errors.length ? 1 : 0 };
};

// sed — supports the overwhelmingly-common `s/re/repl/[gi]` (and `-n` + `p`).
const sed: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  if (positionals.length === 0) return fail("usage: sed s/re/repl/flags [FILE...]\n", 1);
  const script = positionals[0];
  const { text, errors } = gather(positionals.slice(1), ctx);
  const m = /^s(.)(.*?)\1(.*?)\1([gip]*)$/.exec(script);
  if (!m) return fail(`sed: unsupported script: ${script} (only s/re/repl/flags)\n`, 1);
  const [, , pat, repl, sflags] = m;
  const re = new RegExp(pat, (sflags.includes("g") ? "g" : "") + (sflags.includes("i") ? "i" : ""));
  // JS uses $1; sed uses \1 — translate backrefs.
  const jsRepl = repl.replace(/\\(\d)/g, "$$$1");
  const out = lines(text).map((line) => line.replace(re, jsRepl));
  return { stdout: out.map((l) => l + "\n").join(""), stderr: errors.join(""), exitCode: errors.length ? 1 : 0 };
};

const rev: CommandHandler = (args, ctx) => {
  const { positionals } = parseArgs(args);
  const { text, errors } = gather(positionals, ctx);
  return { stdout: lines(text).map((l) => [...l].reverse().join("") + "\n").join(""), stderr: errors.join(""), exitCode: errors.length ? 1 : 0 };
};

const tac: CommandHandler = (args, ctx) => {
  const { positionals } = parseArgs(args);
  const { text, errors } = gather(positionals, ctx);
  return { stdout: lines(text).reverse().map((l) => l + "\n").join(""), stderr: errors.join(""), exitCode: errors.length ? 1 : 0 };
};

// nl — number lines (like `cat -n`), reading files or stdin.
const nl: CommandHandler = (args, ctx) => {
  const { positionals } = parseArgs(args);
  const { text, errors } = gather(positionals, ctx);
  let n = 0;
  const out = lines(text).map((l) => `${String(++n).padStart(6)}\t${l}`).join("\n");
  return { stdout: out + (out ? "\n" : ""), stderr: errors.map((f) => `nl: ${f}: No such file or directory\n`).join(""), exitCode: errors.length ? 1 : 0 };
};

// base64 — encode (default) or decode (`-d`) a file or stdin. Encoding wraps at
// 76 columns like coreutils; decoding tolerates whitespace.
const base64Cmd: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  const decode = flags.has("d");
  let inputBytes: Uint8Array;
  if (positionals.length) {
    const abs = ctx.resolve(positionals[0]);
    if (!ctx.vol.existsSync(abs) || ctx.vol.statSync(abs).isDirectory()) return fail(`base64: ${positionals[0]}: No such file or directory\n`, 1);
    inputBytes = ctx.vol.readFileSync(abs);
  } else {
    inputBytes = new TextEncoder().encode(ctx.stdin);
  }
  try {
    if (decode) return ok(dec(base64ToBytes(dec(inputBytes).replace(/\s+/g, ""))));
    const b64 = bytesToBase64(inputBytes).replace(/(.{76})/g, "$1\n");
    return ok(b64.endsWith("\n") ? b64 : b64 + "\n");
  } catch (e) {
    return fail(`base64: invalid input: ${(e as Error).message}\n`, 1);
  }
};

/** The text-processing command table. */
export const TEXT: Record<string, CommandHandler> = {
  grep, head, tail, wc, sort, uniq, tr, cut, sed, rev, tac, nl, base64: base64Cmd,
};
