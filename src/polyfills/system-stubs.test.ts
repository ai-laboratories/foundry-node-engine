/**
 * P8b tests — cluster/inspector/domain/diagnostics_channel/v8/trace_events/
 * sea/quic/test/sqlite. Functional ones are exercised; stubs assert the loud
 * "unavailable" throw (CR7).
 */
import { describe, it, expect, vi } from "vitest";
import {
  cluster, inspector, domain, diagnostics_channel, v8, trace_events, sea, quic, test, sqlite,
} from "@/polyfills/system-stubs";

describe("functional modules", () => {
  it("diagnostics_channel pub/sub", () => {
    const ch = diagnostics_channel.channel("my:event");
    const seen: unknown[] = [];
    expect(ch.hasSubscribers).toBe(false);
    ch.subscribe((m) => seen.push(m));
    expect(ch.hasSubscribers).toBe(true);
    ch.publish({ n: 1 });
    expect(seen).toEqual([{ n: 1 }]);
    // channel() returns the same instance for a name.
    diagnostics_channel.channel("my:event").publish({ n: 2 });
    expect(seen).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("domain.run captures thrown errors", () => {
    const d = domain.create();
    const errs: unknown[] = [];
    d.on("error", (e) => errs.push(e));
    const ok = d.run(() => 42);
    expect(ok).toBe(42);
    d.run(() => {
      throw new Error("boom");
    });
    expect((errs[0] as Error).message).toBe("boom");
  });

  it("v8 serialize/deserialize round-trips rich values", () => {
    const value = { d: new Date("2020-01-01T00:00:00.000Z"), m: new Map([["k", 1]]), s: new Set([1, 2]), n: 7 };
    const round = v8.deserialize(v8.serialize(value)) as typeof value;
    expect(round.d.toISOString()).toBe("2020-01-01T00:00:00.000Z");
    expect(round.m.get("k")).toBe(1);
    expect([...round.s]).toEqual([1, 2]);
    expect(round.n).toBe(7);
  });

  it("trace_events createTracing toggles", () => {
    const t = trace_events.createTracing({ categories: ["node"] });
    expect(t.enabled).toBe(false);
    t.enable();
    expect(t.enabled).toBe(true);
    expect(t.categories).toBe("node");
  });

  it("node:test runs a passing + failing test", async () => {
    await test("passes", () => {
      expect(1).toBe(1);
    });
    await test("fails", () => {
      throw new Error("nope");
    });
    const results = test._results;
    expect(results.find((r) => r.name === "passes")?.passed).toBe(true);
    expect(results.find((r) => r.name === "fails")?.passed).toBe(false);
  });
});

describe("cluster (single primary)", () => {
  it("isPrimary true; fork throws", () => {
    expect(cluster.isPrimary).toBe(true);
    expect(cluster.isWorker).toBe(false);
    expect(() => cluster.fork()).toThrow(/not available/);
  });
});

describe("stubs throw loudly (CR7)", () => {
  it("inspector.Session / sea / quic / sqlite", () => {
    expect(() => new inspector.Session().connect()).toThrow(/not available/);
    expect(sea.isSea()).toBe(false);
    expect(() => sea.getAsset()).toThrow(/not available/);
    expect(() => quic.connect()).toThrow(/not available/);
    expect(() => new sqlite.DatabaseSync()).toThrow(/sqlite/i);
  });
  it("inspector open/close are no-ops", () => {
    expect(() => inspector.open()).not.toThrow();
    expect(inspector.url()).toBeUndefined();
  });
});
