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

// Human-readable byte size (1.0K / 2.3M / …), coreutils `-h` style.
function humanSize(n: number): string {
  if (n < 1024) return `${n}`;
  const units = ["K", "M", "G", "T"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)}${units[i]}`;
}

const stat: CommandHandler = (args, ctx) => {
  const { positionals } = parseArgs(args);
  if (positionals.length === 0) return fail("usage: stat FILE...\n", 1);
  let out = "";
  let stderr = "";
  let code = 0;
  for (const f of positionals) {
    const abs = ctx.resolve(f);
    if (!ctx.vol.existsSync(abs)) {
      stderr += `stat: cannot stat '${f}': No such file or directory\n`;
      code = 1;
      continue;
    }
    const st = ctx.vol.statSync(abs);
    const type = st.isDirectory() ? "directory" : st.isSymbolicLink() ? "symbolic link" : "regular file";
    out += `  File: ${f}\n  Size: ${st.size}\tType: ${type}\n  Mode: 0${(st.mode & 0o7777).toString(8)}\n`;
  }
  return { stdout: out, stderr, exitCode: code };
};

// Recursively sum file sizes under a path (the bytes the VFS holds).
function sizeOf(ctx: Parameters<CommandHandler>[1], abs: string): number {
  const st = ctx.vol.statSync(abs);
  if (!st.isDirectory()) return st.size;
  let total = 0;
  for (const name of ctx.vol.readdirSync(abs)) total += sizeOf(ctx, `${abs}/${name}`);
  return total;
}

const du: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  const human = flags.has("h");
  const targets = positionals.length ? positionals : ["."];
  const fmt = (n: number) => (human ? humanSize(n) : String(n));
  let out = "";
  let stderr = "";
  let code = 0;
  for (const t of targets) {
    const abs = ctx.resolve(t);
    if (!ctx.vol.existsSync(abs)) {
      stderr += `du: cannot access '${t}': No such file or directory\n`;
      code = 1;
      continue;
    }
    out += `${fmt(sizeOf(ctx, abs))}\t${t}\n`;
  }
  return { stdout: out, stderr, exitCode: code };
};

const truncate: CommandHandler = (args, ctx) => {
  const { options, positionals } = parseArgs(args, ["s"]);
  const sizeStr = options.get("s");
  if (sizeStr == null || positionals.length === 0) return fail("usage: truncate -s SIZE FILE...\n", 1);
  const size = parseInt(sizeStr, 10);
  if (Number.isNaN(size) || size < 0) return fail(`truncate: invalid size: '${sizeStr}'\n`, 1);
  for (const f of positionals) {
    const abs = ctx.resolve(f);
    const cur = ctx.vol.existsSync(abs) ? ctx.vol.readFileSync(abs) : new Uint8Array(0);
    const next = new Uint8Array(size); // zero-extends, or cuts to `size`
    next.set(cur.subarray(0, size));
    ctx.vol.writeFileSync(abs, next);
  }
  return ok();
};

const cmp: CommandHandler = (args, ctx) => {
  const { positionals } = parseArgs(args);
  if (positionals.length < 2) return fail("usage: cmp FILE1 FILE2\n", 2);
  const [a, b] = positionals;
  const absA = ctx.resolve(a);
  const absB = ctx.resolve(b);
  if (!ctx.vol.existsSync(absA)) return fail(`cmp: ${a}: No such file or directory\n`, 2);
  if (!ctx.vol.existsSync(absB)) return fail(`cmp: ${b}: No such file or directory\n`, 2);
  const da = ctx.vol.readFileSync(absA);
  const db = ctx.vol.readFileSync(absB);
  const n = Math.min(da.length, db.length);
  for (let i = 0; i < n; i++) {
    if (da[i] !== db[i]) return { stdout: "", stderr: `${a} ${b} differ: byte ${i + 1}\n`, exitCode: 1 };
  }
  if (da.length !== db.length) return { stdout: "", stderr: `cmp: EOF on ${da.length < db.length ? a : b}\n`, exitCode: 1 };
  return ok(); // identical
};

const tee: CommandHandler = (args, ctx) => {
  const { flags, positionals } = parseArgs(args);
  const append = flags.has("a");
  const data = ctx.stdin;
  let stderr = "";
  let code = 0;
  for (const f of positionals) {
    const abs = ctx.resolve(f);
    try {
      const prev = append && ctx.vol.existsSync(abs) ? dec(ctx.vol.readFileSync(abs)) : "";
      ctx.vol.writeFileSync(abs, prev + data);
    } catch (e) {
      stderr += `tee: ${f}: ${(e as Error).message}\n`;
      code = 1;
    }
  }
  return { stdout: data, stderr, exitCode: code }; // also passes stdin through
};

const tree: CommandHandler = (args, ctx) => {
  const { positionals } = parseArgs(args);
  const display = positionals[0] ?? ".";
  const root = ctx.resolve(display);
  if (!ctx.vol.existsSync(root)) return fail(`tree: ${display}: No such file or directory\n`, 1);
  let dirs = 0;
  let files = 0;
  let out = display + "\n";
  const walk = (abs: string, prefix: string) => {
    const names = ctx.vol.readdirSync(abs).filter((n) => !n.startsWith(".")).sort();
    names.forEach((name, i) => {
      const last = i === names.length - 1;
      const childAbs = `${abs}/${name}`;
      const isDir = ctx.vol.statSync(childAbs).isDirectory();
      out += `${prefix}${last ? "└── " : "├── "}${name}\n`;
      if (isDir) {
        dirs++;
        walk(childAbs, prefix + (last ? "    " : "│   "));
      } else {
        files++;
      }
    });
  };
  if (ctx.vol.statSync(root).isDirectory()) walk(root, "");
  out += `\n${dirs} ${dirs === 1 ? "directory" : "directories"}, ${files} ${files === 1 ? "file" : "files"}\n`;
  return ok(out);
};

/** The file-ops command table. */
export const FILE_OPS: Record<string, CommandHandler> = {
  ls, cat, touch, mkdir, rmdir, rm, cp, mv, ln, chmod, realpath,
  stat, du, truncate, cmp, tee, tree,
};
