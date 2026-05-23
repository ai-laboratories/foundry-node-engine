/**
 * semver — the version-resolver (original, no `semver` npm package).
 * ==================================================================
 *
 * Just enough SemVer to drive `npm install`: parse, precedence-compare, and
 * `satisfies(version, range)` over the npm range grammar — caret `^`, tilde `~`,
 * comparators (`> >= < <= =`), x-ranges (`1`, `1.x`, `1.2.*`), the `*`/`""`
 * any-range, hyphen ranges (`a - b`), and `||` unions. `maxSatisfying` picks the
 * highest match (what the installer uses to resolve a dependency's range).
 *
 * Prerelease rule mirrors npm: a prerelease version (e.g. `1.2.3-beta.1`) only
 * satisfies a comparator set if some comparator in that SAME set pins the same
 * `major.minor.patch` and itself carries a prerelease — so a stray `^1.0.0`
 * never silently pulls in `2.0.0-rc.1`.
 */

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<string | number>;
}

type Op = ">" | ">=" | "<" | "<=" | "=";
interface Comparator {
  op: Op;
  v: SemVer;
}
// A range is a union (OR) of sets; each set is comparators ANDed together.
type ComparatorSet = Comparator[];

const NUMERIC = /^\d+$/;

/** Parse `1.2.3-beta.1` (the `v` prefix + build metadata are tolerated). */
export function parse(version: string): SemVer | null {
  const m = /^[v=\s]*(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-.]+))?(?:\+[0-9A-Za-z-.]+)?$/.exec(version.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split(".").map((id) => (NUMERIC.test(id) ? Number(id) : id)) : [],
  };
}

function comparePre(a: Array<string | number>, b: Array<string | number>): number {
  // No prerelease outranks a prerelease (1.0.0 > 1.0.0-rc).
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (i >= a.length) return -1;
    if (i >= b.length) return 1;
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    const xn = typeof x === "number";
    const yn = typeof y === "number";
    if (xn && yn) return (x as number) - (y as number) < 0 ? -1 : 1;
    if (xn) return -1; // numeric identifiers sort lower than alphanumeric
    if (yn) return 1;
    return (x as string) < (y as string) ? -1 : 1;
  }
  return 0;
}

/** SemVer precedence: -1 / 0 / 1. */
export function compare(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  return comparePre(a.prerelease, b.prerelease);
}

// --- range parsing ----------------------------------------------------------

const sv = (major: number, minor: number, patch: number, prerelease: Array<string | number> = []): SemVer => ({ major, minor, patch, prerelease });

// Expand one space-free range atom (`^1.2`, `~1`, `1.x`, `>=1.0.0`, `1.2.3`)
// into AND-ed comparators.
function parseAtom(atom: string): Comparator[] {
  if (atom === "" || atom === "*" || atom === "x" || atom === "X" || atom === "latest") return [{ op: ">=", v: sv(0, 0, 0) }];

  const opMatch = /^(>=|<=|>|<|=)\s*(.+)$/.exec(atom);
  if (opMatch) {
    const op = opMatch[1] as Op;
    const v = parse(opMatch[2]);
    if (!v) {
      // partial comparator like `>=1.2` — coerce missing parts to 0.
      const c = coercePartial(opMatch[2]);
      if (c) return [{ op, v: c }];
      throw new Error(`semver: invalid comparator '${atom}'`);
    }
    return [{ op, v }];
  }

  if (atom[0] === "^") return caret(atom.slice(1));
  if (atom[0] === "~") return tilde(atom.slice(1));
  return xrange(atom); // bare version or x-range
}

// Split `1.2.3` into numeric parts, allowing `x`/`*`/missing as wildcards.
function parts(str: string): { nums: number[]; wild: boolean; pre: Array<string | number> } {
  const [main, pre] = str.split("-");
  const segs = main.split(".");
  const nums: number[] = [];
  let wild = false;
  for (const s of segs) {
    if (s === "" || s === "x" || s === "X" || s === "*") {
      wild = true;
      break;
    }
    nums.push(Number(s));
  }
  return { nums, wild, pre: pre ? pre.split(".").map((id) => (NUMERIC.test(id) ? Number(id) : id)) : [] };
}

function coercePartial(str: string): SemVer | null {
  const { nums, pre } = parts(str);
  if (nums.length === 0) return null;
  return sv(nums[0], nums[1] ?? 0, nums[2] ?? 0, pre);
}

function caret(str: string): Comparator[] {
  const { nums, pre } = parts(str);
  const [maj = 0, min = 0, pat = 0] = nums;
  const lower: Comparator = { op: ">=", v: sv(maj, min, pat, pre) };
  let upper: SemVer;
  if (maj > 0 || nums.length === 1) upper = sv(maj + 1, 0, 0);
  else if (min > 0 || nums.length === 2) upper = sv(0, min + 1, 0);
  else upper = sv(0, 0, pat + 1);
  return [lower, { op: "<", v: upper }];
}

function tilde(str: string): Comparator[] {
  const { nums, pre } = parts(str);
  const [maj = 0, min = 0, pat = 0] = nums;
  const lower: Comparator = { op: ">=", v: sv(maj, min, pat, pre) };
  // ~1 → <2.0.0 ; ~1.2 / ~1.2.3 → <1.3.0
  const upper = nums.length >= 2 ? sv(maj, min + 1, 0) : sv(maj + 1, 0, 0);
  return [lower, { op: "<", v: upper }];
}

function xrange(str: string): Comparator[] {
  const { nums, wild, pre } = parts(str);
  if (nums.length === 0) return [{ op: ">=", v: sv(0, 0, 0) }]; // `*`
  const [maj, min, pat] = nums;
  if (!wild && nums.length === 3) return [{ op: "=", v: sv(maj, min, pat, pre) }];
  // Partial: 1 → >=1.0.0 <2.0.0 ; 1.2 → >=1.2.0 <1.3.0
  const lower: Comparator = { op: ">=", v: sv(maj, min ?? 0, pat ?? 0) };
  const upper = nums.length === 1 ? sv(maj + 1, 0, 0) : sv(maj, (min ?? 0) + 1, 0);
  return [lower, { op: "<", v: upper }];
}

/** Parse a full range string into OR-ed comparator sets. */
export function parseRange(range: string): ComparatorSet[] {
  return range
    .trim()
    .split("||")
    .map((unionPart) => {
      // Collapse whitespace BETWEEN a comparator operator and its version
      // (`>= 2.1.2` ≡ `>=2.1.2`) — npm/semver permit it, and many real packages
      // write it that way. Without this, the whitespace split below tears `>=`
      // off its version and the range never matches. (Hyphen ranges `a - b` are
      // untouched: there's no operator before the spaces around `-`.)
      const tokens = unionPart.trim().replace(/(>=|<=|>|<|=|~|\^)\s+/g, "$1").split(/\s+/).filter(Boolean);
      const set: Comparator[] = [];
      for (let i = 0; i < tokens.length; i++) {
        if (tokens[i + 1] === "-") {
          // hyphen range: a - b
          const lo = coercePartial(tokens[i]);
          const hi = parts(tokens[i + 2] ?? "");
          if (!lo) throw new Error(`semver: invalid hyphen range '${unionPart}'`);
          set.push({ op: ">=", v: lo });
          // Upper bound: a full b is inclusive; a partial b widens (1.2 → <1.3.0).
          if (hi.nums.length === 3) set.push({ op: "<=", v: sv(hi.nums[0], hi.nums[1], hi.nums[2]) });
          else if (hi.nums.length === 2) set.push({ op: "<", v: sv(hi.nums[0], hi.nums[1] + 1, 0) });
          else set.push({ op: "<", v: sv(hi.nums[0] + 1, 0, 0) });
          i += 2;
        } else {
          set.push(...parseAtom(tokens[i]));
        }
      }
      return set.length ? set : [{ op: ">=", v: sv(0, 0, 0) } as Comparator];
    });
}

function satisfiesComparator(v: SemVer, c: Comparator): boolean {
  const cmp = compare(v, c.v);
  switch (c.op) {
    case ">": return cmp > 0;
    case ">=": return cmp >= 0;
    case "<": return cmp < 0;
    case "<=": return cmp <= 0;
    case "=": return cmp === 0;
  }
}

/** Does `version` satisfy `range`? */
export function satisfies(version: string, range: string): boolean {
  const v = parse(version);
  if (!v) return false;
  const sets = parseRange(range);
  return sets.some((set) => {
    if (!set.every((c) => satisfiesComparator(v, c))) return false;
    // npm prerelease rule: a prerelease version needs a same-MMP prerelease
    // comparator in this set, else it doesn't count.
    if (v.prerelease.length > 0) {
      const allowed = set.some(
        (c) => c.v.prerelease.length > 0 && c.v.major === v.major && c.v.minor === v.minor && c.v.patch === v.patch,
      );
      if (!allowed) return false;
    }
    return true;
  });
}

/** Highest version in `versions` that satisfies `range`, or null. */
export function maxSatisfying(versions: string[], range: string): string | null {
  let best: { raw: string; v: SemVer } | null = null;
  for (const raw of versions) {
    if (!satisfies(raw, range)) continue;
    const v = parse(raw)!;
    if (!best || compare(v, best.v) > 0) best = { raw, v };
  }
  return best ? best.raw : null;
}

/** True if `range` is a valid range string. */
export function validRange(range: string): boolean {
  try {
    parseRange(range);
    return true;
  } catch {
    return false;
  }
}
