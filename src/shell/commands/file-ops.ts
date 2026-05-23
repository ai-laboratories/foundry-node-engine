/**
 * file-ops — the filesystem command set (ls/cat/cp/mv/rm/mkdir/…).
 * ================================================================
 *
 * Pure CommandHandlers over the VFS (via `ctx.vol` + `ctx.resolve`). They follow
 * the common coreutils behaviour + the most-used flags; unknown flags are
 * ignored (the parser keeps them, the command just doesn't act on them). Errors
 * are reported on stderr with a non-zero exit (no throw, no silent success).
 */

import * as posixPath from "../../polyfills/path";
import { type CommandHandler, ok, fail } from "../shell-types";
import { parseArgs } from "./arg-parse";

const dec = (b: Uint8Array) => new TextDecoder().decode(b);

// Format one rwx triad from mode bits.
function rwx(mode: number, shift: number): string {
  const bits = (mode >> shift) & 0b111;
  return (bits & 4 ? "r" : "-") + (bits & 2 ? "w" : "-") + (bits & 1 ? "x" : "-");
}

const ls: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  const long = flags.has("l");
  const all = flags.has("a");
  const targets = positionals.length ? positionals : ["."];
  let out = "";
  let stderr = "";
  let code = 0;
  const multi = targets.length > 1;

  for (const target of targets) {
    const abs = ctx.resolve(target);
    if (!ctx.vol.existsSync(abs)) {
      stderr += `ls: cannot access '${target}': No such file or directory\n`;
      code = 2;
      continue;
    }
    const stat = ctx.vol.statSync(abs);
    let names: string[];
    let base: string;
    if (stat.isDirectory()) {
      base = abs;
      names = ctx.vol.readdirSync(abs).sort();
      if (all) names = [".", "..", ...names];
      if (multi) out += `${target}:\n`;
    } else {
      base = posixPath.dirname(abs);
      names = [posixPath.basename(abs)];
    }
    const visible = names.filter((n) => all || !n.startsWith("."));
    if (long) {
      for (const name of visible) {
        const childAbs = name === "." ? base : name === ".." ? posixPath.dirname(base) : posixPath.join(base, name);
        const st = ctx.vol.statSync(childAbs);
        const type = st.isDirectory() ? "d" : st.isSymbolicLink() ? "l" : "-";
        const perms = type + rwx(st.mode, 6) + rwx(st.mode, 3) + rwx(st.mode, 0);
        out += `${perms} 1 user user ${String(st.size).padStart(6)} ${name}\n`;
      }
    } else {
      out += visible.join("\n") + (visible.length ? "\n" : "");
    }
    if (multi && target !== targets[targets.length - 1]) out += "\n";
  }
  return { stdout: out, stderr, exitCode: code };
};

const cat: CommandHandler = (args, ctx) => {
  const { positionals } = parseArgs(args);
  if (positionals.length === 0) return ok(ctx.stdin); // cat with no args echoes stdin
  let out = "";
  let stderr = "";
  let code = 0;
  for (const f of positionals) {
    const abs = ctx.resolve(f);
    if (!ctx.vol.existsSync(abs)) {
      stderr += `cat: ${f}: No such file or directory\n`;
      code = 1;
      continue;
    }
    if (ctx.vol.statSync(abs).isDirectory()) {
      stderr += `cat: ${f}: Is a directory\n`;
      code = 1;
      continue;
    }
    out += dec(ctx.vol.readFileSync(abs));
  }
  return { stdout: out, stderr, exitCode: code };
};

const touch: CommandHandler = (args, ctx) => {
  const { positionals } = parseArgs(args);
  for (const f of positionals) {
    const abs = ctx.resolve(f);
    if (ctx.vol.existsSync(abs)) ctx.vol.writeFileSync(abs, ctx.vol.readFileSync(abs)); // bump mtime
    else ctx.vol.writeFileSync(abs, new Uint8Array(0));
  }
  return ok();
};

const mkdir: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  const recursive = flags.has("p");
  let stderr = "";
  let code = 0;
  for (const d of positionals) {
    try {
      ctx.vol.mkdirSync(ctx.resolve(d), { recursive });
    } catch (e) {
      stderr += `mkdir: cannot create directory '${d}': ${(e as Error & { code?: string }).code === "EEXIST" ? "File exists" : (e as Error).message}\n`;
      code = 1;
    }
  }
  return { stdout: "", stderr, exitCode: code };
};

const rmdir: CommandHandler = (args, ctx) => {
  const { positionals } = parseArgs(args);
  let stderr = "";
  let code = 0;
  for (const d of positionals) {
    try {
      ctx.vol.rmdirSync(ctx.resolve(d));
    } catch (e) {
      stderr += `rmdir: failed to remove '${d}': ${(e as Error).message}\n`;
      code = 1;
    }
  }
  return { stdout: "", stderr, exitCode: code };
};

const rm: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  const recursive = flags.has("r") || flags.has("R");
  const force = flags.has("f");
  let stderr = "";
  let code = 0;
  for (const f of positionals) {
    const abs = ctx.resolve(f);
    try {
      if (!ctx.vol.existsSync(abs)) {
        if (!force) {
          stderr += `rm: cannot remove '${f}': No such file or directory\n`;
          code = 1;
        }
        continue;
      }
      if (ctx.vol.statSync(abs).isDirectory() && !recursive) {
        stderr += `rm: cannot remove '${f}': Is a directory\n`;
        code = 1;
        continue;
      }
      ctx.vol.rmSync(abs, { recursive, force });
    } catch (e) {
      if (!force) {
        stderr += `rm: cannot remove '${f}': ${(e as Error).message}\n`;
        code = 1;
      }
    }
  }
  return { stdout: "", stderr, exitCode: code };
};

// Recursively copy a file or directory tree.
function copyTree(ctx: Parameters<CommandHandler>[1], src: string, dest: string): void {
  const st = ctx.vol.statSync(src);
  if (st.isDirectory()) {
    ctx.vol.mkdirSync(dest, { recursive: true });
    for (const name of ctx.vol.readdirSync(src)) copyTree(ctx, posixPath.join(src, name), posixPath.join(dest, name));
  } else {
    ctx.vol.writeFileSync(dest, ctx.vol.readFileSync(src));
  }
}

const cp: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  const recursive = flags.has("r") || flags.has("R");
  if (positionals.length < 2) return fail("cp: missing destination file operand\n", 1);
  const dest = ctx.resolve(positionals[positionals.length - 1]);
  const sources = positionals.slice(0, -1);
  const destIsDir = ctx.vol.existsSync(dest) && ctx.vol.statSync(dest).isDirectory();
  let stderr = "";
  let code = 0;
  for (const s of sources) {
    const srcAbs = ctx.resolve(s);
    if (!ctx.vol.existsSync(srcAbs)) {
      stderr += `cp: cannot stat '${s}': No such file or directory\n`;
      code = 1;
      continue;
    }
    const isDir = ctx.vol.statSync(srcAbs).isDirectory();
    if (isDir && !recursive) {
      stderr += `cp: -r not specified; omitting directory '${s}'\n`;
      code = 1;
      continue;
    }
    const target = destIsDir ? posixPath.join(dest, posixPath.basename(srcAbs)) : dest;
    copyTree(ctx, srcAbs, target);
  }
  return { stdout: "", stderr, exitCode: code };
};

const mv: CommandHandler = (args, ctx) => {
  const { positionals } = parseArgs(args);
  if (positionals.length < 2) return fail("mv: missing destination file operand\n", 1);
  const dest = ctx.resolve(positionals[positionals.length - 1]);
  const sources = positionals.slice(0, -1);
  const destIsDir = ctx.vol.existsSync(dest) && ctx.vol.statSync(dest).isDirectory();
  let stderr = "";
  let code = 0;
  for (const s of sources) {
    const srcAbs = ctx.resolve(s);
    if (!ctx.vol.existsSync(srcAbs)) {
      stderr += `mv: cannot stat '${s}': No such file or directory\n`;
      code = 1;
      continue;
    }
    const target = destIsDir ? posixPath.join(dest, posixPath.basename(srcAbs)) : dest;
    ctx.vol.renameSync(srcAbs, target);
  }
  return { stdout: "", stderr, exitCode: code };
};

const ln: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  const symbolic = flags.has("s");
  if (positionals.length < 2) return fail("ln: missing file operand\n", 1);
  const [target, linkName] = positionals;
  const linkAbs = ctx.resolve(linkName);
  try {
    if (symbolic) ctx.vol.symlinkSync(target, linkAbs);
    else ctx.vol.linkSync(ctx.resolve(target), linkAbs);
  } catch (e) {
    return fail(`ln: failed to create link '${linkName}': ${(e as Error).message}\n`, 1);
  }
  return ok();
};

const chmod: CommandHandler = (args, ctx) => {
  const { positionals } = parseArgs(args);
  if (positionals.length < 2) return fail("chmod: missing operand\n", 1);
  const [modeStr, ...files] = positionals;
  const mode = /^[0-7]+$/.test(modeStr) ? parseInt(modeStr, 8) : NaN;
  if (Number.isNaN(mode)) return fail(`chmod: invalid mode: '${modeStr}'\n`, 1); // symbolic modes not supported (loud)
  let stderr = "";
  let code = 0;
  for (const f of files) {
    try {
      ctx.vol.chmodSync(ctx.resolve(f), 0o100000 | mode);
    } catch (e) {
      stderr += `chmod: cannot access '${f}': ${(e as Error).message}\n`;
      code = 1;
    }
  }
  return { stdout: "", stderr, exitCode: code };
};

const realpath: CommandHandler = (args, ctx) => {
  const { positionals } = parseArgs(args);
  let out = "";
  let stderr = "";
  let code = 0;
  for (const p of positionals) {
    try {
      out += ctx.vol.realpathSync(ctx.resolve(p)) + "\n";
    } catch {
      stderr += `realpath: ${p}: No such file or directory\n`;
      code = 1;
    }
  }
  return { stdout: out, stderr, exitCode: code };
};

/** The file-ops command table. */
export const FILE_OPS: Record<string, CommandHandler> = {
  ls, cat, touch, mkdir, rmdir, rm, cp, mv, ln, chmod, realpath,
};
