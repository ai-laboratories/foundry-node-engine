/**
 * path — POSIX `path` module for FoundryNodeEngine.
 * ==========================================
 *
 * The browser VFS is POSIX-only (forward slashes, no drive letters), so this
 * implements Node's `path.posix` surface and aliases `path.win32` to it
 * (Windows semantics never apply in-browser). It is pure (no I/O), which is
 * why the module resolver (P2d) and most polyfills can depend on it freely.
 *
 * Implemented from the Node `path` spec — original code, standard algorithm.
 */

export const sep = "/";
export const delimiter = ":";

/** True if `p` starts at the filesystem root. */
export function isAbsolute(p: string): boolean {
  return p.length > 0 && p.charCodeAt(0) === 47; // '/'
}

// Collapse '.', '..', and duplicate separators. `allowAboveRoot` keeps leading
// '..' segments (used by relative paths that escape their base).
function normalizeSegments(parts: string[], allowAboveRoot: boolean): string[] {
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (allowAboveRoot) out.push("..");
      continue;
    }
    out.push(part);
  }
  return out;
}

/** Normalise a path, collapsing `.`/`..`/duplicate slashes. Preserves a
 *  trailing slash and absolute/relative leading state. */
export function normalize(p: string): string {
  if (p.length === 0) return ".";
  const absolute = isAbsolute(p);
  const trailing = p.charCodeAt(p.length - 1) === 47;
  const segs = normalizeSegments(p.split("/"), !absolute);
  let joined = segs.join("/");
  if (joined.length === 0) joined = absolute ? "" : ".";
  if (trailing && !joined.endsWith("/")) joined += "/";
  return (absolute ? "/" : "") + joined;
}

/** Join segments with the separator, then normalise. */
export function join(...parts: string[]): string {
  const filtered = parts.filter((p) => typeof p === "string" && p.length > 0);
  if (filtered.length === 0) return ".";
  return normalize(filtered.join("/"));
}

/** Resolve to an absolute path, processing right-to-left until an absolute
 *  segment is found. With none, resolves against the root `/` (the VFS cwd). */
export function resolve(...parts: string[]): string {
  let resolved = "";
  let absolute = false;
  for (let i = parts.length - 1; i >= 0 && !absolute; i--) {
    const part = parts[i];
    if (typeof part !== "string" || part.length === 0) continue;
    resolved = part + "/" + resolved;
    absolute = isAbsolute(part);
  }
  const segs = normalizeSegments(resolved.split("/"), !absolute);
  const joined = segs.join("/");
  if (absolute) return "/" + joined;
  return joined.length > 0 ? "/" + joined : "/";
}

/** The directory portion of `p` (Node `path.dirname`). */
export function dirname(p: string): string {
  if (p.length === 0) return ".";
  const hasRoot = isAbsolute(p);
  let end = -1;
  let seenNonSep = false;
  for (let i = p.length - 1; i >= 1; i--) {
    if (p.charCodeAt(i) === 47) {
      if (seenNonSep) {
        end = i;
        break;
      }
    } else {
      seenNonSep = true;
    }
  }
  if (end === -1) return hasRoot ? "/" : ".";
  if (hasRoot && end === 0) return "/";
  return p.slice(0, end);
}

/** The last portion of `p`, optionally stripping a trailing `ext`. */
export function basename(p: string, ext?: string): string {
  let start = 0;
  let end = p.length;
  // Trim trailing separators.
  while (end > 0 && p.charCodeAt(end - 1) === 47) end--;
  for (let i = end - 1; i >= 0; i--) {
    if (p.charCodeAt(i) === 47) {
      start = i + 1;
      break;
    }
  }
  let base = p.slice(start, end);
  if (ext && base.endsWith(ext) && base !== ext) base = base.slice(0, base.length - ext.length);
  return base;
}

/** The file extension of `p`, including the leading dot (or ''). */
export function extname(p: string): string {
  const base = basename(p);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return ""; // no dot, or dotfile like '.gitignore'
  return base.slice(dot);
}

/** The relative path from `from` to `to` (both resolved to absolute first). */
export function relative(from: string, to: string): string {
  const fromAbs = resolve(from);
  const toAbs = resolve(to);
  if (fromAbs === toAbs) return "";
  const fromParts = fromAbs.split("/").filter(Boolean);
  const toParts = toAbs.split("/").filter(Boolean);
  let common = 0;
  while (common < fromParts.length && common < toParts.length && fromParts[common] === toParts[common]) {
    common++;
  }
  const up = fromParts.slice(common).map(() => "..");
  const down = toParts.slice(common);
  return [...up, ...down].join("/");
}

export interface ParsedPath {
  root: string;
  dir: string;
  base: string;
  ext: string;
  name: string;
}

/** Decompose a path into root/dir/base/ext/name (Node `path.parse`). */
export function parse(p: string): ParsedPath {
  const root = isAbsolute(p) ? "/" : "";
  const dir = dirname(p);
  const base = basename(p);
  const ext = extname(p);
  const name = ext ? base.slice(0, base.length - ext.length) : base;
  return { root, dir: isAbsolute(p) ? dir : dir === "." ? "" : dir, base, ext, name };
}

/** Inverse of `parse` — build a path from its components (Node `path.format`). */
export function format(obj: Partial<ParsedPath>): string {
  const dir = obj.dir || obj.root || "";
  const base = obj.base || (obj.name || "") + (obj.ext || "");
  if (!dir) return base;
  if (dir === obj.root) return dir + base;
  return dir + "/" + base;
}

/** POSIX no-op (Windows-only on Node). */
export function toNamespacedPath(p: string): string {
  return p;
}

// Node exposes `path.posix` and `path.win32`. In-browser everything is POSIX,
// so both point at this module's functions.
const api = {
  sep,
  delimiter,
  isAbsolute,
  normalize,
  join,
  resolve,
  dirname,
  basename,
  extname,
  relative,
  parse,
  format,
  toNamespacedPath,
};
export const posix = api;
export const win32 = api;

export default { ...api, posix: api, win32: api };
