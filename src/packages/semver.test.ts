/**
 * semver tests (P11a) — parse/compare + the npm range grammar + maxSatisfying.
 */
import { describe, it, expect } from "vitest";
import { parse, compare, satisfies, maxSatisfying, validRange } from "@/packages/semver";

describe("parse + compare", () => {
  it("parses core + prerelease", () => {
    expect(parse("1.2.3")).toEqual({ major: 1, minor: 2, patch: 3, prerelease: [] });
    expect(parse("v2.0.0-beta.1")).toEqual({ major: 2, minor: 0, patch: 0, prerelease: ["beta", 1] });
    expect(parse("not.a.version")).toBeNull();
  });
  it("orders by precedence (prerelease < release)", () => {
    expect(compare(parse("1.0.0")!, parse("1.0.1")!)).toBe(-1);
    expect(compare(parse("1.0.0")!, parse("1.0.0-rc.1")!)).toBe(1);
    expect(compare(parse("1.0.0-alpha")!, parse("1.0.0-beta")!)).toBe(-1);
    expect(compare(parse("1.0.0-1")!, parse("1.0.0-1.1")!)).toBe(-1);
  });
});

describe("satisfies — caret", () => {
  it("^1.2.3 → >=1.2.3 <2.0.0", () => {
    expect(satisfies("1.2.3", "^1.2.3")).toBe(true);
    expect(satisfies("1.9.9", "^1.2.3")).toBe(true);
    expect(satisfies("2.0.0", "^1.2.3")).toBe(false);
    expect(satisfies("1.2.2", "^1.2.3")).toBe(false);
  });
  it("^0.2.3 → >=0.2.3 <0.3.0", () => {
    expect(satisfies("0.2.9", "^0.2.3")).toBe(true);
    expect(satisfies("0.3.0", "^0.2.3")).toBe(false);
  });
  it("^0.0.3 → only 0.0.3", () => {
    expect(satisfies("0.0.3", "^0.0.3")).toBe(true);
    expect(satisfies("0.0.4", "^0.0.3")).toBe(false);
  });
});

describe("satisfies — tilde / x-range / comparators / hyphen / OR", () => {
  it("~1.2.3 → >=1.2.3 <1.3.0", () => {
    expect(satisfies("1.2.9", "~1.2.3")).toBe(true);
    expect(satisfies("1.3.0", "~1.2.3")).toBe(false);
  });
  it("x-ranges", () => {
    expect(satisfies("1.5.0", "1.x")).toBe(true);
    expect(satisfies("2.0.0", "1.x")).toBe(false);
    expect(satisfies("1.2.9", "1.2.x")).toBe(true);
    expect(satisfies("9.9.9", "*")).toBe(true);
  });
  it("comparators + AND", () => {
    expect(satisfies("1.5.0", ">=1.0.0 <2.0.0")).toBe(true);
    expect(satisfies("2.0.0", ">=1.0.0 <2.0.0")).toBe(false);
  });
  it("whitespace between operator and version (`>= 2.1.2 < 3.0.0`)", () => {
    // Real packages (e.g. a safer-buffer dependency seen via express) write the
    // operator and version with a space; npm/semver allow it.
    expect(satisfies("2.1.2", ">= 2.1.2 < 3.0.0")).toBe(true);
    expect(satisfies("2.5.0", ">= 2.1.2 < 3.0.0")).toBe(true);
    expect(satisfies("3.0.0", ">= 2.1.2 < 3.0.0")).toBe(false);
    expect(satisfies("2.1.1", ">= 2.1.2 < 3.0.0")).toBe(false);
    expect(maxSatisfying(["2.1.1", "2.1.2"], ">= 2.1.2 < 3.0.0")).toBe("2.1.2");
  });
  it("hyphen range", () => {
    expect(satisfies("1.5.0", "1.2.3 - 2.3.4")).toBe(true);
    expect(satisfies("2.3.5", "1.2.3 - 2.3.4")).toBe(false);
  });
  it("OR union", () => {
    expect(satisfies("1.0.0", "^1.0.0 || ^2.0.0")).toBe(true);
    expect(satisfies("2.5.0", "^1.0.0 || ^2.0.0")).toBe(true);
    expect(satisfies("3.0.0", "^1.0.0 || ^2.0.0")).toBe(false);
  });
});

describe("satisfies — prerelease rule", () => {
  it("a prerelease only matches a same-MMP prerelease comparator", () => {
    expect(satisfies("1.2.3-beta.1", "^1.0.0")).toBe(false); // no pre comparator
    expect(satisfies("1.2.3-beta.1", ">=1.2.3-beta.0 <1.3.0")).toBe(true);
  });
});

describe("maxSatisfying + validRange", () => {
  it("picks the highest match", () => {
    expect(maxSatisfying(["1.0.0", "1.2.0", "1.9.0", "2.0.0"], "^1.0.0")).toBe("1.9.0");
    expect(maxSatisfying(["1.0.0", "1.1.0"], "^2.0.0")).toBeNull();
  });
  it("validRange", () => {
    expect(validRange("^1.2.3")).toBe(true);
    expect(validRange(">=1.0.0 <2.0.0")).toBe(true);
  });
});
