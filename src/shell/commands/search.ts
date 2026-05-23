/**
 * search — path-oriented commands (find/which/basename/dirname/…).
 * ================================================================
 *
 * `find` walks the VFS tree with the common `-name`/`-type`/`-maxdepth` tests;
 * `which` reports whether a name is a known command; the path-fragment helpers
 * mirror coreutils. All operate over `ctx.vol` + the registered command list
 * (passed in so `which` can answer for external commands too).
 */

import * as posixPath from "../../polyfills/path";
import { type CommandHandler, ok } from "../shell-types";
import { parseArgs } from "./arg-parse";
import { BUILTIN_NAMES } from "../shell-builtins";

// Translate a shell glob (`*.js`) to a RegExp anchored to the whole name.
function globToRe(glob: string): RegExp {
  const body = glob.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp("^" + body + "$");
}

const find: CommandHandler = (args, ctx) => {
  // find [paths...] [-name glob] [-type f|d] [-maxdepth n]
  const paths: string[] = [];
  let nameRe: RegExp | null = null;
  let type: "f" | "d" | null = null;
  let maxDepth = Infinity;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-name") nameRe = globToRe(args[++i] ?? "");
    else if (a === "-type") type = (args[++i] as "f" | "d") ?? null;
    else if (a === "-maxdepth") maxDepth = parseInt(args[++i] ?? "0", 10);
    else if (a.startsWith("-")) { /* ignore unknown predicates */ }
    else paths.push(a);
  }
  const roots = paths.length ? paths : ["."];
  let out = "";
  let stderr = "";
  let code = 0;
  for (const root of roots) {
    const abs = ctx.resolve(root);
    if (!ctx.vol.existsSync(abs)) {
      stderr += `find: '${root}': No such file or directory\n`;
      code = 1;
      continue;
    }
    const walk = (curAbs: string, display: string, depth: number) => {
      const st = ctx.vol.statSync(curAbs);
      const isDir = st.isDirectory();
      const name = posixPath.basename(curAbs);
      const typeOk = !type || (type === "d" ? isDir : !isDir);
      const nameOk = !nameRe || nameRe.test(name);
      if (typeOk && nameOk) out += display + "\n";
      if (isDir && depth < maxDepth) {
        for (const child of ctx.vol.readdirSync(curAbs).sort()) {
          walk(posixPath.join(curAbs, child), display === "/" ? "/" + child : display + "/" + child, depth + 1);
        }
      }
    };
    walk(abs, root, 0);
  }
  return { stdout: out, stderr, exitCode: code };
};

// `which` needs the registered command names — bound by the registrar.
function makeWhich(commandNames: () => string[]): CommandHandler {
  return (args) => {
    const { positionals } = parseArgs(args);
    let out = "";
    let code = 0;
    const known = new Set([...BUILTIN_NAMES, ...commandNames()]);
    for (const name of positionals) {
      if (known.has(name)) out += `/usr/bin/${name}\n`;
      else code = 1;
    }
    return { stdout: out, stderr: "", exitCode: code };
  };
}

const basename: CommandHandler = (args) => {
  const { positionals } = parseArgs(args);
  let base = posixPath.basename(positionals[0] ?? "");
  const suffix = positionals[1];
  if (suffix && base.endsWith(suffix) && base !== suffix) base = base.slice(0, -suffix.length);
  return ok(base + "\n");
};

const dirname: CommandHandler = (args) => {
  const { positionals } = parseArgs(args);
  return ok(posixPath.dirname(positionals[0] ?? "") + "\n");
};

/** Build the search command table (which is bound to the live command list). */
export function searchCommands(commandNames: () => string[]): Record<string, CommandHandler> {
  return { find, which: makeWhich(commandNames), basename, dirname };
}
