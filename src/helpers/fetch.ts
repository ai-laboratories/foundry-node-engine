/**
 * resolveFetch — get a usable `fetch`, safe to call detached.
 * ===========================================================
 *
 * The browser's native `fetch` is a method of `Window`/`WorkerGlobalScope`: it
 * MUST be invoked with that global as its `this`, or it throws
 * `TypeError: Illegal invocation`. Code that stashes the function and later
 * calls it through some other reference (`const f = fetch; f(url)`, or
 * `this.fetchImpl(url)`) trips this. (Node's `fetch` happens to tolerate a
 * detached call, so the bug hides in Node tests and only bites in a real
 * browser.)
 *
 * Every place the engine talks to the network — the npm registry client, the
 * preview CORS proxy, the git smart-HTTP transport — resolves its transport
 * through this single helper so a default `fetch` is always correctly bound.
 */
export function resolveFetch(fetchImpl?: typeof fetch): typeof fetch {
  // A caller-supplied transport is used as-is (it's their closure to bind).
  if (fetchImpl) return fetchImpl;
  const g: { fetch?: typeof fetch } | undefined = typeof globalThis !== "undefined" ? globalThis : undefined;
  if (g && typeof g.fetch === "function") return g.fetch.bind(g);
  throw new Error("FoundryNodeEngine: no `fetch` transport available for network operations");
}
