import { describe, it, expect } from "vitest";
import { resolveFetch } from "@/helpers/fetch";

describe("resolveFetch", () => {
  it("returns a caller-supplied transport unchanged", () => {
    const custom = (async () => new Response("")) as unknown as typeof fetch;
    expect(resolveFetch(custom)).toBe(custom);
  });

  it("returns the platform fetch bound so a DETACHED call doesn't throw", async () => {
    const f = resolveFetch();
    expect(typeof f).toBe("function");
    // The whole point: calling it detached (not as globalThis.fetch) must not
    // throw "Illegal invocation". We can't hit the network here, so just prove
    // invoking the bound reference enters fetch (a rejected promise is fine; an
    // "Illegal invocation" TypeError is not).
    await expect(Promise.resolve().then(() => f("http://127.0.0.1:0/__nope__"))).rejects.not.toThrow(/Illegal invocation/);
  });

  it("throws a clear error when no fetch is available", () => {
    const g = globalThis as { fetch?: typeof fetch };
    const orig = g.fetch;
    delete g.fetch;
    try {
      expect(() => resolveFetch()).toThrow(/no .fetch. transport/);
    } finally {
      g.fetch = orig;
    }
  });
});
