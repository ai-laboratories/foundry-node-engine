/**
 * registry-client tests (P11b) — packument fetch + range/tag resolution +
 * tarball download, over a fake `fetch`. Asserts scoped-name URL encoding too.
 */
import { describe, it, expect } from "vitest";
import { RegistryClient } from "@/packages/registry-client";

function fakeFetch(map: Record<string, unknown>): typeof fetch {
  return (async (url: string | URL) => {
    const key = String(url);
    if (!(key in map)) return new Response("not found", { status: 404 });
    const val = map[key];
    if (val instanceof Uint8Array) return new Response(val as BodyInit, { status: 200 });
    return new Response(JSON.stringify(val), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
}

const REG = "https://registry.test";

const leftpad = {
  name: "leftpad",
  "dist-tags": { latest: "1.2.0" },
  versions: {
    "1.0.0": { name: "leftpad", version: "1.0.0", dist: { tarball: `${REG}/leftpad/-/leftpad-1.0.0.tgz` } },
    "1.1.0": { name: "leftpad", version: "1.1.0", dist: { tarball: `${REG}/leftpad/-/leftpad-1.1.0.tgz` } },
    "1.2.0": { name: "leftpad", version: "1.2.0", dist: { tarball: `${REG}/leftpad/-/leftpad-1.2.0.tgz` } },
    "2.0.0": { name: "leftpad", version: "2.0.0", dist: { tarball: `${REG}/leftpad/-/leftpad-2.0.0.tgz` } },
  },
};

describe("RegistryClient", () => {
  it("fetches a packument (and memoises)", async () => {
    let calls = 0;
    const f = ((async (u: string) => {
      calls++;
      return new Response(JSON.stringify(leftpad), { status: 200 });
    }) as unknown) as typeof fetch;
    const rc = new RegistryClient({ registry: REG, fetchImpl: f });
    await rc.packument("leftpad");
    await rc.packument("leftpad");
    expect(calls).toBe(1); // memoised
  });

  it("resolves a caret range to the highest match", async () => {
    const rc = new RegistryClient({ registry: REG, fetchImpl: fakeFetch({ [`${REG}/leftpad`]: leftpad }) });
    const m = await rc.resolve("leftpad", "^1.0.0");
    expect(m.version).toBe("1.2.0");
  });

  it("resolves the `latest` dist-tag", async () => {
    const rc = new RegistryClient({ registry: REG, fetchImpl: fakeFetch({ [`${REG}/leftpad`]: leftpad }) });
    expect((await rc.resolve("leftpad", "latest")).version).toBe("1.2.0");
    expect((await rc.resolve("leftpad", "")).version).toBe("2.0.0"); // "" → highest overall
  });

  it("throws when no version satisfies", async () => {
    const rc = new RegistryClient({ registry: REG, fetchImpl: fakeFetch({ [`${REG}/leftpad`]: leftpad }) });
    await expect(rc.resolve("leftpad", "^9.0.0")).rejects.toThrow(/satisfies/);
  });

  it("downloads a tarball", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const rc = new RegistryClient({
      registry: REG,
      fetchImpl: fakeFetch({ [`${REG}/leftpad/-/leftpad-1.2.0.tgz`]: bytes }),
    });
    const m = leftpad.versions["1.2.0"];
    expect(await rc.tarball(m)).toEqual(bytes);
  });

  it("verifies a tarball against dist.integrity (sha512)", async () => {
    const { sha512 } = await import("@noble/hashes/sha2.js");
    const bytes = new Uint8Array([9, 8, 7, 6, 5]);
    const integrity = "sha512-" + btoa(String.fromCharCode(...sha512(bytes)));
    const url = `${REG}/p/-/p-1.0.0.tgz`;
    const rc = new RegistryClient({ registry: REG, fetchImpl: fakeFetch({ [url]: bytes }) });
    expect(await rc.tarball({ name: "p", version: "1.0.0", dist: { tarball: url, integrity } } as never)).toEqual(bytes);
  });

  it("throws on a corrupt tarball (integrity mismatch) after retry", async () => {
    const url = `${REG}/p/-/p-1.0.0.tgz`;
    const rc = new RegistryClient({ registry: REG, fetchImpl: fakeFetch({ [url]: new Uint8Array([1, 2, 3]) }) });
    const m = { name: "p", version: "1.0.0", dist: { tarball: url, integrity: "sha512-AAAAwrongAAAA" } } as never;
    await expect(rc.tarball(m)).rejects.toThrow(/integrity mismatch|download corrupt/);
  });

  it("retries once and heals a transient truncated download", async () => {
    const { sha512 } = await import("@noble/hashes/sha2.js");
    const full = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const integrity = "sha512-" + btoa(String.fromCharCode(...sha512(full)));
    const url = `${REG}/p/-/p-1.0.0.tgz`;
    let n = 0;
    const f = ((async () => new Response((n++ === 0 ? full.slice(0, 3) : full) as BodyInit, { status: 200 })) as unknown) as typeof fetch;
    const rc = new RegistryClient({ registry: REG, fetchImpl: f });
    expect(await rc.tarball({ name: "p", version: "1.0.0", dist: { tarball: url, integrity } } as never)).toEqual(full);
    expect(n).toBe(2); // first (truncated) failed, retry succeeded
  });

  it("URL-encodes a scoped package name", async () => {
    let seen = "";
    const f = ((async (u: string) => {
      seen = u;
      return new Response(JSON.stringify({ name: "@scope/pkg", "dist-tags": {}, versions: {} }), { status: 200 });
    }) as unknown) as typeof fetch;
    const rc = new RegistryClient({ registry: REG, fetchImpl: f });
    await rc.packument("@scope/pkg");
    expect(seen).toBe(`${REG}/@scope%2Fpkg`);
  });
});
