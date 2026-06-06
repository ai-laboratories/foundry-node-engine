/**
 * installer — `install()`: real npm install in the browser.
 * ==========================================================
 *
 * Orchestrates registry-client + semver + archive-extractor into a working
 * `npm install` over the VFS. It resolves the dependency tree breadth-first and
 * lays packages out the npm way: **first version wins the top-level
 * `node_modules`; a conflicting version nests under the package that needs it**
 * — exactly what the engine's Node resolver (walks `node_modules` upward) then
 * resolves at `require()` time. Explicit installs are written back into
 * `package.json` as `^version`.
 *
 * Implements the `PackageInstaller` seam P10 left wired on the shell, so once
 * the engine sets it, `npm/pnpm/yarn/bun install` light up unchanged.
 */

import { RegistryClient, type RegistryOptions, type VersionManifest } from "./registry-client";
import { extractTarball } from "./archive-extractor";
import { satisfies } from "./semver";
import type { PackageInstaller as PackageInstallerSeam } from "../shell/commands/deps";
import type { ShellContext } from "../shell/shell-types";

const dec = new TextDecoder();

// How many registry round-trips (resolves / tarball downloads) run at once. The
// slow part of a big install (Nuxt, Next) is hundreds of serial requests; a
// bounded pool overlaps them without flooding the connection.
const CONCURRENCY = 12;

// Run `fn` over `items` with at most `limit` in flight; results keep input order
// (so the layout decision downstream stays deterministic / FIFO).
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const run = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

interface Job { name: string; range: string; parentDir: string; optional?: boolean }

// Native-binding packages (oxc-parser, @node-rs/*, @napi-rs/*) publish their
// per-platform builds as optionalDependencies: `<pkg>-darwin-arm64`,
// `<pkg>-linux-x64-gnu`, …, and `<pkg>-wasm32-wasi`. The engine can run ONLY the
// WASM/WASI build (via its napi-wasm host) — the rest are native `.node` binaries
// it can't load (and would waste bandwidth). So we install just the wasm32-wasi
// optional deps and skip the platform binaries.
function isWasmBinding(name: string): boolean {
  return name.includes("wasm32-wasi");
}

interface PkgJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [k: string]: unknown;
}

// Split `name`, `name@range`, `@scope/name`, `@scope/name@range`.
function parseSpec(spec: string): { name: string; range: string } {
  const at = spec.startsWith("@") ? spec.indexOf("@", 1) : spec.indexOf("@");
  if (at > 0) return { name: spec.slice(0, at), range: spec.slice(at + 1) || "latest" };
  return { name: spec, range: "latest" };
}

// The REAL package + range to fetch for a dependency value. An npm-ALIAS value
// is `npm:<realname>@<range>` (e.g. cliui's `"wrap-ansi-cjs": "npm:wrap-ansi@^7.0.0"`):
// the dependency KEY stays the node_modules directory name, but we resolve and
// download <realname>@<range>. Non-alias ranges pass through unchanged.
function resolveTarget(range: string): { name: string; range: string } | null {
  if (!range.startsWith("npm:")) return null;
  return parseSpec(range.slice(4));
}

function readPkgJson(ctx: ShellContext, path: string): PkgJson {
  if (!ctx.vol.existsSync(path)) return {};
  try {
    return JSON.parse(dec.decode(ctx.vol.readFileSync(path))) as PkgJson;
  } catch {
    return {};
  }
}

export class PackageInstaller implements PackageInstallerSeam {
  private registry: RegistryClient;

  constructor(opts: RegistryOptions = {}) {
    this.registry = new RegistryClient(opts);
  }

  async install({
    cwd,
    packages,
    dev,
    global,
    ctx,
    onLog,
  }: {
    cwd: string;
    packages: string[];
    dev: boolean;
    global: boolean;
    ctx: ShellContext;
    onLog: (line: string) => void;
  }): Promise<void> {
    const vol = ctx.vol;
    const root = global ? "/usr/local/lib" : cwd.replace(/\/$/, "");
    const pkgJsonPath = `${cwd.replace(/\/$/, "")}/package.json`;
    const pkgJson = readPkgJson(ctx, pkgJsonPath);

    // Direct deps: the listed packages, else everything in package.json.
    const direct =
      packages.length > 0
        ? packages.map(parseSpec)
        : Object.entries({ ...pkgJson.dependencies, ...pkgJson.devDependencies }).map(([name, range]) => ({ name, range }));

    if (direct.length === 0) {
      onLog("up to date, 0 packages installed");
      return;
    }

    // BFS the dependency graph one LEVEL at a time. The slow part of a big
    // install is hundreds of serial registry round-trips, so within a level the
    // I/O (packument resolves + tarball downloads/extraction) runs CONCURRENTLY.
    // The hoist/nest DECISION stays sequential in FIFO order, so the layout is
    // byte-identical to a serial install (a FIFO BFS already processes level by
    // level). `topInstalled` is the hoisted top-level layout; `seen` dedupes.
    const topInstalled = new Map<string, string>();
    const seen = new Set<string>();
    let wave: Job[] = direct.map((d) => ({ ...d, parentDir: root }));

    while (wave.length > 0) {
      // Phase 1 — resolve every job in the level concurrently (packuments memoise
      // by name, so a package referenced twice is fetched once).
      const resolved = (await mapLimit(wave, CONCURRENCY, async (job) => {
        // npm-alias dep: resolve the REAL package; the alias (`job.name`) stays
        // the install-dir + dedup key so the node_modules layout matches it.
        const target = resolveTarget(job.range) ?? { name: job.name, range: job.range };
        try {
          const manifest = await this.registry.resolve(target.name, target.range);
          return { job, target, manifest };
        } catch (e) {
          if (job.optional) return null; // an optional dep that won't resolve → skip (npm does too)
          throw e;
        }
      })).filter((r): r is { job: Job; target: { name: string; range: string }; manifest: VersionManifest } => r !== null);

      // Phase 2 — decide layout SEQUENTIALLY in FIFO order (no I/O; identical to
      // a serial install).
      const installs: Array<{ job: Job; manifest: VersionManifest; installDir: string }> = [];
      for (const { job, target, manifest } of resolved) {
        const existing = topInstalled.get(job.name);
        let installDir: string;
        if (existing && satisfies(existing, target.range === "latest" ? "*" : target.range)) {
          continue; // hoisted version already satisfies — resolution will find it
        } else if (!existing) {
          installDir = `${root}/node_modules/${job.name}`;
          topInstalled.set(job.name, manifest.version);
        } else {
          installDir = `${job.parentDir}/node_modules/${job.name}`; // conflict → nest
        }
        const key = `${installDir}@${manifest.version}`;
        if (seen.has(key)) continue;
        seen.add(key);
        installs.push({ job, manifest, installDir });
      }

      // Phase 3 — download + extract concurrently.
      await mapLimit(installs, CONCURRENCY, async ({ job, manifest, installDir }) => {
        try {
          onLog(`+ ${job.name}@${manifest.version}`);
          const tgz = await this.registry.tarball(manifest);
          extractTarball(tgz, installDir, vol);
        } catch (e) {
          if (!job.optional) throw e; // optional binding that won't download → skip
        }
      });

      // Phase 4 — next level: transitive runtime `dependencies`, plus the
      // `wasm32-wasi` optionalDependencies (the native-binding build the engine
      // can run — see isWasmBinding). FIFO order keeps the layout deterministic.
      const next: Job[] = [];
      for (const { manifest, installDir } of installs) {
        for (const [dn, dr] of Object.entries(manifest.dependencies ?? {})) {
          next.push({ name: dn, range: dr, parentDir: installDir });
        }
        for (const [dn, dr] of Object.entries(manifest.optionalDependencies ?? {})) {
          if (isWasmBinding(dn)) next.push({ name: dn, range: dr, parentDir: installDir, optional: true });
        }
      }
      wave = next;
    }

    // Record explicit installs in package.json.
    if (packages.length > 0) {
      const field = dev ? "devDependencies" : "dependencies";
      const bucket = (pkgJson[field] as Record<string, string>) ?? {};
      for (const d of direct) {
        const ver = topInstalled.get(d.name);
        if (ver) bucket[d.name] = `^${ver}`;
      }
      pkgJson[field] = bucket;
      vol.writeFileSync(pkgJsonPath, JSON.stringify(pkgJson, null, 2) + "\n");
    }

    onLog(`added ${seen.size} package(s)`);
  }
}
