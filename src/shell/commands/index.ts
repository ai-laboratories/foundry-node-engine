/**
 * commands — register the full external command set onto a Shell.
 * ===============================================================
 *
 * The single entry point the engine (and tests) call to light up ls/grep/find/
 * node/npm/git/… on a Shell. `deps` carries the three outward seams (runNode,
 * installer, fetchImpl); commands capture it by reference so late-binding the
 * installer at P11 works without re-registering.
 */

import type { Shell } from "../shell";
import type { CommandDeps } from "./deps";
import { FILE_OPS } from "./file-ops";
import { TEXT } from "./text";
import { searchCommands } from "./search";
import { miscCommands } from "./misc";
import { makeNode } from "./node-cmd";
import { packageManagers } from "./pkg";
import { makeGit } from "../git/git-command";

/** Register every P10 command onto `shell`, bound to `deps`. */
export function registerShellCommands(shell: Shell, deps: CommandDeps): void {
  shell.registerCommands(FILE_OPS);
  shell.registerCommands(TEXT);
  shell.registerCommands(searchCommands(() => shell.commandNames()));
  shell.registerCommands(miscCommands(deps, () => shell.commandNames()));
  shell.registerCommand("node", makeNode(deps));
  shell.registerCommands(packageManagers(deps));
  shell.registerCommand("git", makeGit(deps));
}

export { FILE_OPS } from "./file-ops";
export { TEXT } from "./text";
export { searchCommands } from "./search";
export { miscCommands } from "./misc";
export { makeNode, NODE_VERSION } from "./node-cmd";
export { packageManagers, makePackageManager } from "./pkg";
export type { CommandDeps, PackageInstaller, NodeRunner } from "./deps";
