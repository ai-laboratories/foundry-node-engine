/**
 * node — run a JS/TS file (or `-e` snippet) through the engine.
 * =============================================================
 *
 * The shell can't run JS itself — the ScriptEngine owns the module system. So
 * `node` delegates to an injected `runNode` (the engine wires it; see deps.ts).
 * Without it, `node` throws loudly (CR7) rather than pretend to run. `-v` is
 * answered locally so `node -v` works even before a runner is attached.
 */

import { type CommandHandler, fail } from "../shell-types";
import type { CommandDeps } from "./deps";

// Kept in step with the runtime's advertised Node compatibility line.
export const NODE_VERSION = "v22.0.0";

export function makeNode(deps: CommandDeps): CommandHandler {
  // Not `async`: `-v`/`--version` + the no-runner error return synchronously,
  // and `runNode` itself returns synchronously when the script completes
  // synchronously — so `execSync('node …')` works (the async `exec` path
  // transparently awaits a synchronous result).
  return (args, ctx) => {
    if (args[0] === "-v" || args[0] === "--version") return { stdout: NODE_VERSION + "\n", stderr: "", exitCode: 0 };
    if (!deps.runNode) {
      return fail("node: no engine runner attached (the runtime wires this)\n", 1);
    }
    return deps.runNode(args, ctx);
  };
}
