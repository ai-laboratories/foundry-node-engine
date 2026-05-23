/**
 * shell-completions — tab-completion for the terminal.
 * ====================================================
 *
 * Completes the FIRST token against command names (builtins + registered) and
 * any later token against filesystem paths in the VFS. Returns the candidate
 * list + the prefix being completed (the terminal renders/cycles them).
 */

import type { MemoryVolume } from "../memory-volume";
import * as posixPath from "../polyfills/path";
import { BUILTIN_NAMES } from "./shell-builtins";

export interface CompletionResult {
  /** The token fragment being completed (what gets replaced). */
  prefix: string;
  /** Matching candidates (command names or path basenames). */
  candidates: string[];
}

/** Compute completions for `line` with the cursor at the end. */
export function complete(line: string, cwd: string, vol: MemoryVolume, commandNames: string[]): CompletionResult {
  const tokens = line.split(/\s+/);
  const isFirst = tokens.length <= 1;
  const fragment = tokens[tokens.length - 1] ?? "";

  if (isFirst && !fragment.includes("/")) {
    // Complete a command name.
    const names = [...new Set([...BUILTIN_NAMES, ...commandNames])].sort();
    return { prefix: fragment, candidates: names.filter((n) => n.startsWith(fragment)) };
  }

  // Complete a path fragment against the VFS.
  const hasSlash = fragment.includes("/");
  const dirPart = hasSlash ? fragment.slice(0, fragment.lastIndexOf("/") + 1) : "";
  const basePart = hasSlash ? fragment.slice(fragment.lastIndexOf("/") + 1) : fragment;
  const dirAbs = posixPath.isAbsolute(dirPart || cwd) && dirPart ? posixPath.normalize(dirPart) : posixPath.resolve(cwd, dirPart);
  if (!vol.existsSync(dirAbs) || !vol.statSync(dirAbs).isDirectory()) return { prefix: basePart, candidates: [] };

  const candidates = vol
    .readdirSync(dirAbs)
    .filter((name) => name.startsWith(basePart))
    .sort()
    // Trailing slash on directories (a completion convenience).
    .map((name) => (vol.statSync(posixPath.join(dirAbs, name)).isDirectory() ? name + "/" : name));
  return { prefix: basePart, candidates };
}
