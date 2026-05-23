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

import { RegistryClient, type RegistryOptions } from "./registry-client";
import { extractTarball } from "./archive-extractor";
import { satisfies } from "./semver";
import type { PackageInstaller as PackageInstallerSeam } from "../shell/commands/deps";
import type { ShellContext } from "../shell/shell-types";

const dec = new TextDecoder();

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

    // BFS the dependency graph. `topInstalled` is the hoisted top-level layout;
    // `seen` dedupes re-processing the same (dir, version).
    const topInstalled = new Map<string, string>();
    const seen = new Set<string>();
    const queue: Array<{ name: string; range: string; parentDir: string }> = direct.map((d) => ({ ...d, parentDir: root }));

    while (queue.length > 0) {
      const job = queue.shift()!;
      const manifest = await this.registry.resolve(job.name, job.range);

      const existing = topInstalled.get(job.name);
      let installDir: string;
      if (existing && satisfies(existing, job.range === "latest" ? "*" : job.range)) {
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

      onLog(`+ ${job.name}@${manifest.version}`);
      const tgz = await this.registry.tarball(manifest);
      extractTarball(tgz, installDir, vol);

      // Only runtime `dependencies` are transitive (not dev/peer/optional).
      for (const [dn, dr] of Object.entries(manifest.dependencies ?? {})) {
        queue.push({ name: dn, range: dr, parentDir: installDir });
      }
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
