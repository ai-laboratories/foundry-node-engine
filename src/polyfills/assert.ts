/**
 * assert — Node's `assert` for FoundryNodeEngine.
 * ========================================
 *
 * The assertion API tests + many packages use. Original implementation of the
 * full surface (ok/equal/strictEqual/deepStrictEqual/throws/rejects/match/…)
 * with a Node-shaped `AssertionError` carrying `actual`/`expected`/`operator`.
 * Deep equality reuses the structural compare we already wrote in `util`.
 */

import { isDeepStrictEqual } from "./util";

export class AssertionError extends Error {
  actual: unknown;
  expected: unknown;
  operator: string;
  code = "ERR_ASSERTION";
  constructor(opts: { message?: string; actual?: unknown; expected?: unknown; operator?: string }) {
    super(opts.message ?? `${stringify(opts.actual)} ${opts.operator ?? "=="} ${stringify(opts.expected)}`);
    this.name = "AssertionError";
    this.actual = opts.actual;
    this.expected = opts.expected;
    this.operator = opts.operator ?? "";
  }
}

function stringify(v: unknown): string {
  try {
    return typeof v === "string" ? `'${v}'` : JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

function fail(message?: string, actual?: unknown, expected?: unknown, operator?: string): never {
  throw new AssertionError({ message, actual, expected, operator });
}

/** The callable default: `assert(value[, message])`. */
function assert(value: unknown, message?: string): asserts value {
  if (!value) fail(message, value, true, "==");
}

function ok(value: unknown, message?: string): asserts value {
  if (!value) fail(message, value, true, "==");
}
function equal(actual: unknown, expected: unknown, message?: string): void {
  // eslint-disable-next-line eqeqeq
  if (actual != expected) fail(message, actual, expected, "==");
}
function notEqual(actual: unknown, expected: unknown, message?: string): void {
  // eslint-disable-next-line eqeqeq
  if (actual == expected) fail(message, actual, expected, "!=");
}
function strictEqual(actual: unknown, expected: unknown, message?: string): void {
  if (!Object.is(actual, expected)) fail(message, actual, expected, "strictEqual");
}
function notStrictEqual(actual: unknown, expected: unknown, message?: string): void {
  if (Object.is(actual, expected)) fail(message, actual, expected, "notStrictEqual");
}
function deepStrictEqual(actual: unknown, expected: unknown, message?: string): void {
  if (!isDeepStrictEqual(actual, expected)) fail(message, actual, expected, "deepStrictEqual");
}
function notDeepStrictEqual(actual: unknown, expected: unknown, message?: string): void {
  if (isDeepStrictEqual(actual, expected)) fail(message, actual, expected, "notDeepStrictEqual");
}
const deepEqual = deepStrictEqual;
const notDeepEqual = notDeepStrictEqual;

// Match a thrown error against a constructor / regex / validator / message.
function matchError(err: unknown, expected: unknown): boolean {
  if (expected === undefined) return true;
  if (typeof expected === "function") {
    // Constructor (Error subclass) or a validator predicate.
    if (expected.prototype instanceof Error || expected === Error) return err instanceof (expected as new () => Error);
    return !!(expected as (e: unknown) => boolean)(err);
  }
  if (expected instanceof RegExp) return expected.test(err instanceof Error ? err.message : String(err));
  if (expected instanceof Error) return err instanceof Error && err.message === expected.message;
  return false;
}

function throws(fn: () => void, expected?: unknown, message?: string): void {
  try {
    fn();
  } catch (err) {
    if (!matchError(err, expected)) fail(message ?? "thrown error did not match expectation", err, expected, "throws");
    return;
  }
  fail(message ?? "Missing expected exception", undefined, expected, "throws");
}
function doesNotThrow(fn: () => void, message?: string): void {
  try {
    fn();
  } catch (err) {
    fail(message ?? "Got unwanted exception", err, undefined, "doesNotThrow");
  }
}
async function rejects(fn: (() => Promise<unknown>) | Promise<unknown>, expected?: unknown, message?: string): Promise<void> {
  try {
    await (typeof fn === "function" ? fn() : fn);
  } catch (err) {
    if (!matchError(err, expected)) fail(message ?? "rejected error did not match", err, expected, "rejects");
    return;
  }
  fail(message ?? "Missing expected rejection", undefined, expected, "rejects");
}
async function doesNotReject(fn: (() => Promise<unknown>) | Promise<unknown>, message?: string): Promise<void> {
  try {
    await (typeof fn === "function" ? fn() : fn);
  } catch (err) {
    fail(message ?? "Got unwanted rejection", err, undefined, "doesNotReject");
  }
}
function ifError(value: unknown): void {
  if (value !== null && value !== undefined) fail(`ifError got unwanted exception: ${stringify(value)}`, value, null, "ifError");
}
function match(value: string, regexp: RegExp, message?: string): void {
  if (!regexp.test(value)) fail(message, value, regexp, "match");
}
function doesNotMatch(value: string, regexp: RegExp, message?: string): void {
  if (regexp.test(value)) fail(message, value, regexp, "doesNotMatch");
}

// Build the callable namespace: `assert(x)` plus `assert.equal`, etc., and
// `assert.strict` (where loose aliases point at the strict variants).
const api = Object.assign(assert, {
  ok,
  equal,
  notEqual,
  strictEqual,
  notStrictEqual,
  deepEqual,
  notDeepEqual,
  deepStrictEqual,
  notDeepStrictEqual,
  throws,
  doesNotThrow,
  rejects,
  doesNotReject,
  ifError,
  match,
  doesNotMatch,
  fail,
  AssertionError,
});
// `assert.strict` is a SEPARATE callable (don't mutate `assert` itself, or its
// loose `equal`/`notEqual`/`deepEqual` would be clobbered) where the loose
// aliases point at the strict variants.
const strict = Object.assign(((value: unknown, message?: string) => ok(value, message)) as typeof assert, api, {
  equal: strictEqual,
  notEqual: notStrictEqual,
  deepEqual: deepStrictEqual,
  notDeepEqual: notDeepStrictEqual,
});
(api as unknown as { strict: unknown }).strict = strict;

export { ok, equal, notEqual, strictEqual, notStrictEqual, deepEqual, deepStrictEqual, notDeepStrictEqual, throws, doesNotThrow, rejects, doesNotReject, ifError, match, doesNotMatch, fail };
export default api;
