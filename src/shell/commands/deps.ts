/**
 * Command deps + the seams P10 wires.
 * ===================================
 *
 * External commands (ls/grep/git/…) are pure handlers over the VFS, but three
 * of them reach OUTSIDE the shell and need an injected capability:
 *   - `node`  → runs a JS file. The ScriptEngine injects `runNode` (it owns the
 *     module system); without it, `node` throws loudly (CR7).
 *   - `npm`/`pnpm`/`yarn`/`bun install` → needs the in-browser installer, which
 *     lands at P11. `deps.installer` is read at call-time so P11 can set it on
 *     the SAME deps object after the engine has already registered commands.
 *   - `git clone/push/pull` → needs network. `deps.fetchImpl` defaults to the
 *     platform `fetch`; tests inject a fake transport.
 *
 * `deps` is captured by reference by every command, so late-binding a seam
 * (`deps.installer = …`) lights up the relevant command without re-registering.
 */

import type { ShellContext, ShellResult } from "../shell-types";

/** Runs `node <file> [args]` against the engine's module system. Returns
 *  synchronously when the script completes synchronously (so `execSync('node …')`
 *  works); may return a Promise if a future runner needs to await. */
export type NodeRunner = (args: string[], ctx: ShellContext) => ShellResult | Promise<ShellResult>;

/** What a package-manager `install`/`add` delegates to (filled by P11). */
export interface PackageInstaller {
  /** Install `packages` (empty = install from package.json) into `cwd`'s
   *  `node_modules` on the volume. `dev`/`global` mirror the CLI flags. */
  install(opts: {
    cwd: string;
    packages: string[];
    dev: boolean;
    global: boolean;
    ctx: ShellContext;
    onLog: (line: string) => void;
  }): Promise<void>;
}

export interface CommandDeps {
  /** Injected by the ScriptEngine — runs the `node` command. */
  runNode?: NodeRunner;
  /** Injected by P11 — backs `npm/pnpm/yarn/bun install`. */
  installer?: PackageInstaller;
  /** Network transport for git remote (default: platform `fetch`). */
  fetchImpl?: typeof fetch;
  /** Clock for git author/committer timestamps (tests fix this). */
  now?: () => number;
}
