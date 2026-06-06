/**
 * registry-client — the npm registry client.
 * ===========================================
 *
 * Talks the npm registry HTTP API over `fetch`: fetch a package's *packument*
 * (`GET {registry}/{name}` → all versions + `dist-tags`), resolve a range/tag to
 * a concrete version manifest (via the semver resolver), and download a
 * version's tarball (`dist.tarball`). Scoped names (`@scope/pkg`) are
 * URL-encoded. No caching policy here beyond a per-instance packument memo — the
 * installer owns the dependency graph + dedup.
 */

import { maxSatisfying, parse as parseSemver } from "./semver";
import { resolveFetch } from "../helpers/fetch";
import { sha512 } from "@noble/hashes/sha2.js";
import { sha1 } from "@noble/hashes/legacy.js";
import { bytesToHex } from "@noble/hashes/utils.js";

// Verify a downloaded tarball against the packument's integrity/shasum. A silent
// partial/truncated download otherwise extracts only the early tar entries
// (package.json) and drops later ones (dist/**) — yielding a package that
// "installs" but is missing files (e.g. `Cannot find module 'exsolve'`).
// Returns null when valid, else a human-readable mismatch reason.
function checkTarballIntegrity(bytes: Uint8Array, dist: { integrity?: string; shasum?: string }): string | null {
  if (dist.integrity && dist.integrity.startsWith("sha512-")) {
    const want = dist.integrity.slice("sha512-".length);
    const got = btoa(String.fromCharCode(...sha512(bytes)));
    return got === want ? null : `sha512 integrity mismatch (got ${got.slice(0, 12)}… want ${want.slice(0, 12)}…)`;
  }
  if (dist.shasum) {
    const got = bytesToHex(sha1(bytes));
    return got === dist.shasum ? null : `shasum mismatch (got ${got.slice(0, 12)}… want ${dist.shasum.slice(0, 12)}…)`;
  }
  return null; // no hash advertised — nothing to verify against
}

/** One published version's manifest (the fields the installer needs). */
export interface VersionManifest {
  name: string;
  version: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  dist: { tarball: string; integrity?: string; shasum?: string };
}

/** The registry's per-package document. */
export interface Packument {
  name: string;
  "dist-tags": Record<string, string>;
  versions: Record<string, VersionManifest>;
}

export interface RegistryOptions {
  /** Registry base URL (default the public npm registry). */
  registry?: string;
  /** Network transport (default platform `fetch`). */
  fetchImpl?: typeof fetch;
}

const DEFAULT_REGISTRY = "https://registry.npmjs.org";

export class RegistryClient {
  private registry: string;
  private fetchImpl?: typeof fetch;
  private packuments = new Map<string, Packument>();

  constructor(opts: RegistryOptions = {}) {
    this.registry = (opts.registry ?? DEFAULT_REGISTRY).replace(/\/$/, "");
    this.fetchImpl = opts.fetchImpl;
  }

  // Resolve the transport lazily so constructing a client (e.g. inside an
  // engine that may never install) doesn't require `fetch` to exist yet.
  private get fetcher(): typeof fetch {
    // `resolveFetch` returns a transport safe to call detached (binds the
    // platform `fetch` to its global so `this.fetcher(...)` never throws
    // "Illegal invocation" in a browser).
    return resolveFetch(this.fetchImpl);
  }

  // `@scope/name` → `@scope%2fname`; plain names pass through.
  private encodeName(name: string): string {
    return name.startsWith("@") ? "@" + encodeURIComponent(name.slice(1)) : encodeURIComponent(name);
  }

  /** Fetch (and memoise) a package's packument. */
  async packument(name: string): Promise<Packument> {
    const cached = this.packuments.get(name);
    if (cached) return cached;
    // Abbreviated packument (npm's install-v1 format): only the install-relevant
    // fields (versions → dependencies + dist.tarball, dist-tags), NOT the full
    // doc with every README/maintainer/etc. Often 10–50× smaller for big packages
    // — the single biggest lever on install speed for heavy trees (Nuxt, Next).
    // The registry falls back to the full doc if it doesn't support it.
    const res = await this.fetcher(`${this.registry}/${this.encodeName(name)}`, {
      headers: { Accept: "application/vnd.npm.install-v1+json, application/json" },
    });
    if (!res.ok) throw new Error(`npm: ${name} — registry returned ${res.status} ${res.statusText}`);
    const doc = (await res.json()) as Packument;
    this.packuments.set(name, doc);
    return doc;
  }

  /** Resolve a `name` + `range`/dist-tag to a concrete version manifest. */
  async resolve(name: string, range: string): Promise<VersionManifest> {
    const doc = await this.packument(name);
    const tags = doc["dist-tags"] ?? {};
    const wanted = range.trim() === "" ? "*" : range;

    // A dist-tag (e.g. `latest`, `next`) resolves directly to its version.
    if (tags[wanted]) return this.manifestFor(doc, tags[wanted]);

    const versions = Object.keys(doc.versions);
    let chosen = maxSatisfying(versions, wanted);
    // `*`/empty with only-prerelease published → fall to the latest tag.
    if (!chosen && (wanted === "*" || wanted === "")) chosen = tags.latest ?? null;
    if (!chosen) throw new Error(`npm: no version of ${name} satisfies '${range}'`);
    return this.manifestFor(doc, chosen);
  }

  private manifestFor(doc: Packument, version: string): VersionManifest {
    const m = doc.versions[version];
    if (!m) throw new Error(`npm: ${doc.name}@${version} not found in registry`);
    if (!parseSemver(version)) throw new Error(`npm: ${doc.name}@${version} is not a valid semver`);
    return m;
  }

  /** Download a version's tarball bytes (`dist.tarball`), verified against the
   *  packument's integrity/shasum. Retries once on a hash mismatch — a truncated
   *  download is transient and a partial extract corrupts the install silently. */
  async tarball(manifest: VersionManifest): Promise<Uint8Array> {
    const url = manifest.dist?.tarball;
    if (!url) throw new Error(`npm: ${manifest.name}@${manifest.version} has no tarball`);
    let lastReason = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.fetcher(url);
      if (!res.ok) throw new Error(`npm: tarball ${url} returned ${res.status} ${res.statusText}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const reason = manifest.dist ? checkTarballIntegrity(bytes, manifest.dist) : null;
      if (!reason) return bytes;
      lastReason = reason;
    }
    throw new Error(`npm: ${manifest.name}@${manifest.version} tarball ${lastReason} after retry — download corrupt`);
  }
}
