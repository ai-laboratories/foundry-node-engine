/**
 * pkg — the npm / pnpm / yarn / bun command front-ends.
 * =====================================================
 *
 * One generic implementation, parameterised by the manager's name + its verb
 * spellings (npm `install` vs yarn `add`, `npm run x` vs `pnpm x`). What works
 * WITHOUT a registry — `run`/`init`/`ls`/version — is implemented here over the
 * package.json on the volume. `install`/`add` delegate to the P11 installer
 * seam (`deps.installer`); until P11 sets it, they fail loudly (CR7), they do
 * not silently no-op.
 *
 * `run <script>` executes the script's command line through the shell (honours
 * pre/post hooks), so a script of `node build.js` runs for real today.
 */

import * as posixPath from "../../polyfills/path";
import { type CommandHandler, type ShellContext, type ShellResult, ok, fail, syncAsyncError } from "../shell-types";
import type { CommandDeps } from "./deps";

const FRONTENDS = ["npm", "pnpm", "yarn", "bun"] as const;
type Frontend = (typeof FRONTENDS)[number];

const VERSIONS: Record<Frontend, string> = { npm: "10.8.0", pnpm: "9.6.0", yarn: "1.22.22", bun: "1.1.20" };

interface PkgJson {
  name?: string;
  version?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readPkg(ctx: ShellContext): { path: string; pkg: PkgJson } | null {
  const path = ctx.resolve("package.json");
  if (!ctx.vol.existsSync(path)) return null;
  try {
    return { path, pkg: JSON.parse(new TextDecoder().decode(ctx.vol.readFileSync(path))) as PkgJson };
  } catch {
    return null;
  }
}

// Run one script line + its pre/post hooks through the shell.
async function runScript(name: string, pkg: PkgJson, ctx: ShellContext): Promise<ShellResult> {
  const scripts = pkg.scripts ?? {};
  if (!scripts[name]) return fail(`Missing script: "${name}"\n`, 1);
  let out = "";
  let errOut = "";
  for (const stage of [`pre${name}`, name, `post${name}`]) {
    if (!scripts[stage]) continue;
    const r = await ctx.run(scripts[stage], ctx.stdin);
    out += r.stdout;
    errOut += r.stderr;
    if (r.exitCode !== 0) return { stdout: out, stderr: errOut, exitCode: r.exitCode };
  }
  return { stdout: out, stderr: errOut, exitCode: 0 };
}

function listDeps(pkg: PkgJson): string {
  const lines = [`${pkg.name ?? "(unnamed)"}@${pkg.version ?? "0.0.0"}`];
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const [n, v] of Object.entries(all).sort()) lines.push(`├── ${n}@${v}`);
  return lines.join("\n") + "\n";
}

function initPkg(ctx: ShellContext): ShellResult {
  const path = ctx.resolve("package.json");
  if (ctx.vol.existsSync(path)) return fail("package.json already exists\n", 1);
  const pkg: PkgJson = {
    name: posixPath.basename(ctx.cwd) || "app",
    version: "1.0.0",
    scripts: { test: 'echo "Error: no test specified" && exit 1' },
  };
  ctx.vol.writeFileSync(path, JSON.stringify(pkg, null, 2) + "\n");
  return ok(JSON.stringify(pkg, null, 2) + "\n");
}

async function doInstall(args: string[], dev: boolean, global: boolean, name: Frontend, deps: CommandDeps, ctx: ShellContext): Promise<ShellResult> {
  if (!deps.installer) {
    return fail(`${name}: package installer not available yet (lands at P11) — \`run\`/\`init\`/\`ls\` work without it\n`, 1);
  }
  let log = "";
  await deps.installer.install({ cwd: ctx.cwd, packages: args, dev, global, ctx, onLog: (l) => (log += l + "\n") });
  return ok(log);
}

/** Build one package-manager front-end command. */
export function makePackageManager(name: Frontend, deps: CommandDeps): CommandHandler {
  // Verb spellings differ per manager; normalise to canonical actions.
  const installVerbs = new Set(name === "npm" ? ["install", "i", "add"] : ["install", "i", "add"]);
  const isRunVerb = (v: string) => v === "run" || v === "run-script" || (name === "bun" && v === "run");

  // Not `async`: `--version`/`init`/`ls` return synchronously (usable from
  // `execSync`); `install`/`add`/`run` return a Promise (network / nested shell)
  // which `execSync` rejects with ERR_SYNC_ASYNC, and `exec` awaits.
  return (args, ctx) => {
    const [verb, ...rest] = args;

    if (verb === "--version" || verb === "-v") return ok(VERSIONS[name] + "\n");
    if (verb === undefined) return ok(`${name} <command>\n`);

    // Tier-1 sync path: install (network) + run (nested async shell) can't be
    // awaited here — fail fast before starting work, so no orphaned promise.
    if (ctx.sync && (installVerbs.has(verb) || isRunVerb(verb))) {
      throw syncAsyncError(`${name} ${verb}`);
    }

    if (verb === "init") return initPkg(ctx);
    if (verb === "ls" || verb === "list") {
      const found = readPkg(ctx);
      return found ? ok(listDeps(found.pkg)) : fail(`${name}: no package.json found\n`, 1);
    }
    if (installVerbs.has(verb)) {
      const flagless = rest.filter((a) => !a.startsWith("-"));
      const dev = rest.includes("-D") || rest.includes("--save-dev") || rest.includes("--dev");
      const global = rest.includes("-g") || rest.includes("--global");
      return doInstall(flagless, dev, global, name, deps, ctx);
    }
    if (isRunVerb(verb)) {
      const found = readPkg(ctx);
      if (!found) return fail(`${name}: no package.json found\n`, 1);
      const script = rest[0];
      if (!script) return ok(Object.keys(found.pkg.scripts ?? {}).map((s) => `  ${s}`).join("\n") + "\n");
      return runScript(script, found.pkg, ctx);
    }
    // `pnpm test` / `yarn build` / `bun start` — bare script name (not for npm,
    // which requires the explicit `run` verb except for the lifecycle aliases).
    const found = readPkg(ctx);
    const lifecycle = new Set(["test", "start", "stop", "restart"]);
    if (found?.pkg.scripts?.[verb] && (name !== "npm" || lifecycle.has(verb))) {
      return runScript(verb, found.pkg, ctx);
    }
    return fail(`Unknown ${name} command: ${verb}\n`, 1);
  };
}

/** All four front-ends, bound to the same deps. */
export function packageManagers(deps: CommandDeps): Record<string, CommandHandler> {
  const out: Record<string, CommandHandler> = {};
  for (const fe of FRONTENDS) out[fe] = makePackageManager(fe, deps);
  return out;
}
