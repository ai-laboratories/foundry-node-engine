/**
 * shell-interpreter — execute the parsed Script against the shell state + VFS.
 * ============================================================================
 *
 * Runs the AST: word expansion (`$VAR`/`${VAR}`/`$?`/`$$`, command substitution
 * `$(…)`/backticks, `~`, globbing + word-splitting), redirections (`>`/`>>`/`<`
 * against the VFS), pipelines (stdout → next stdin), `&&`/`||`/`;`, subshells
 * (run in a cloned state), and dispatch to builtins or registered commands.
 *
 * One execution path, no fallbacks: an unknown command is `command not found`
 * (exit 127). Command substitution + handlers can be async, so exec is async.
 */

import type { MemoryVolume } from "../memory-volume";
import * as posixPath from "../polyfills/path";
import { parse } from "./shell-parser";
import type { Script, AndOrList, Pipeline, Command, SimpleCommand, Word, Redirect, ShellResult, ShellContext, CommandHandler } from "./shell-types";
import { ok, syncAsyncError } from "./shell-types";
import { BUILTINS, BUILTIN_NAMES, ShellExit, type BuiltinContext } from "./shell-builtins";

export interface ShellState {
  cwd: string;
  env: Record<string, string>;
  aliases: Map<string, string>;
  lastExit: number;
}

export class Interpreter {
  constructor(
    private vol: MemoryVolume,
    private state: ShellState,
    // Look up an external (registered) command; builtins are handled here.
    private lookup: (name: string) => CommandHandler | undefined,
  ) {}

  /** Parse + run a command line with optional stdin. */
  async run(line: string, stdin = ""): Promise<ShellResult> {
    try {
      return await this.execScript(parse(line), stdin);
    } catch (e) {
      if (e instanceof ShellExit) {
        this.state.lastExit = e.code;
        return ok("", e.code);
      }
      throw e;
    }
  }

  // ===== synchronous execution (backs child_process.execSync/spawnSync) =====
  // A synchronous mirror of run/exec*. It runs the SYNCHRONOUS command set on
  // this thread — builtins, file-ops, text, search, git-local, `node`. A
  // command (or command-substitution) whose handler returns a Promise is
  // genuinely async (install / git-remote / `npm run`), so `assertSync` throws
  // a clear ERR_SYNC_ASYNC: a single thread cannot run async work synchronously
  // without deadlocking the event loop. The two paths are deliberately separate
  // (like Node's own sync vs async APIs), sharing every pure helper below.

  /** Parse + run a command line synchronously. */
  runSync(line: string, stdin = ""): ShellResult {
    try {
      return this.execScriptSync(parse(line), stdin);
    } catch (e) {
      if (e instanceof ShellExit) {
        this.state.lastExit = e.code;
        return ok("", e.code);
      }
      throw e;
    }
  }

  // Throw if a command result is a Promise (the command is non-trivially
  // async). Like NodePod, such commands run synchronously only via the
  // worker-mode SAB blocking path (the caller blocks on the sync-channel while
  // the shell-host thread runs them) — that path lands with the SDK worker
  // model (P14). On this thread, without that channel, it can't block, so we
  // throw loudly (CR7). The async child_process.exec/spawn handle it meanwhile.
  private assertSync(value: ShellResult | Promise<ShellResult>, what: string): ShellResult {
    if (value !== null && typeof value === "object" && typeof (value as { then?: unknown }).then === "function") {
      // The command turned out async (despite `ctx.sync`). It may have already
      // started I/O (a network fetch) before its first await; we can't await its
      // result here, so swallow the now-orphaned promise's eventual rejection —
      // otherwise it surfaces as an UNHANDLED rejection that intermittently fails
      // the process (the floating-rejection flake). Then throw loudly.
      void (value as Promise<unknown>).catch(() => {});
      throw syncAsyncError(what);
    }
    return value as ShellResult;
  }

  private execScriptSync(script: Script, stdin: string): ShellResult {
    let result = ok();
    for (const { list } of script.lists) {
      result = this.execAndOrSync(list, stdin);
      this.state.lastExit = result.exitCode;
    }
    return result;
  }

  private execAndOrSync(list: AndOrList, stdin: string): ShellResult {
    let result = this.execPipelineSync(list.first, stdin);
    for (const { op, pipeline } of list.rest) {
      if (op === "&&" && result.exitCode !== 0) break;
      if (op === "||" && result.exitCode === 0) break;
      result = this.execPipelineSync(pipeline, stdin);
    }
    return result;
  }

  private execPipelineSync(pipeline: Pipeline, stdin: string): ShellResult {
    let input = stdin;
    let stderr = "";
    let last = ok();
    for (const command of pipeline.commands) {
      last = this.execCommandSync(command, input);
      stderr += last.stderr;
      input = last.stdout;
    }
    return { stdout: last.stdout, stderr, exitCode: last.exitCode };
  }

  private execCommandSync(command: Command, stdin: string): ShellResult {
    if (command.type === "subshell") {
      const child = new Interpreter(this.vol, { ...this.state, env: { ...this.state.env }, aliases: new Map(this.state.aliases) }, this.lookup);
      const result = child.execScriptSync(command.body, this.applyInputRedirectsSync(command.redirects, stdin));
      return this.applyOutputRedirectsSync(command.redirects, result);
    }
    const cmd = command;
    const assignEnv: Record<string, string> = {};
    for (const a of cmd.assignments) assignEnv[a.name] = this.expandWordSync(a.value).join(" ");
    if (!cmd.name) {
      Object.assign(this.state.env, assignEnv);
      return ok();
    }
    let nameParts = this.expandWordSync(cmd.name);
    let argv = cmd.args.map((w) => this.expandWordSync(w)).flat();
    [nameParts, argv] = this.applyAlias(nameParts, argv);
    const name = nameParts[0];
    const args = [...nameParts.slice(1), ...argv];
    const input = this.applyInputRedirectsSync(cmd.redirects, stdin);
    const ctx = this.makeContext({ ...this.state.env, ...assignEnv }, input, true); // sync path
    const handler = BUILTINS[name] ?? this.lookup(name);
    const result = handler
      ? this.assertSync(handler(args, ctx), name)
      : { stdout: "", stderr: `${name}: command not found\n`, exitCode: 127 };
    return this.applyOutputRedirectsSync(cmd.redirects, result);
  }

  private applyInputRedirectsSync(redirects: Redirect[], stdin: string): string {
    let input = stdin;
    for (const r of redirects) {
      if (r.op === "<") {
        const path = this.resolve(this.expandWordSync(r.target).join(""));
        input = this.vol.existsSync(path) ? new TextDecoder().decode(this.vol.readFileSync(path)) : "";
      }
    }
    return input;
  }

  private applyOutputRedirectsSync(redirects: Redirect[], result: ShellResult): ShellResult {
    let stdout = result.stdout;
    for (const r of redirects) {
      if (r.op === ">" || r.op === ">>") {
        const path = this.resolve(this.expandWordSync(r.target).join(""));
        const prev = r.op === ">>" && this.vol.existsSync(path) ? new TextDecoder().decode(this.vol.readFileSync(path)) : "";
        this.vol.writeFileSync(path, prev + stdout);
        stdout = "";
      }
    }
    return { ...result, stdout };
  }

  private expandWordSync(word: Word): string[] {
    let value = "";
    let splittable = true;
    let globbable = true;
    for (const seg of word) {
      if (seg.quote === "single") {
        value += seg.text;
        splittable = false;
        globbable = false;
      } else {
        value += this.expandTextSync(seg.text);
        if (seg.quote === "double") {
          splittable = false;
          globbable = false;
        }
      }
    }
    if (globbable && value.startsWith("~")) value = (this.state.env.HOME ?? "/home/user") + value.slice(1);
    const fields = splittable ? value.split(/\s+/).filter((f) => f.length > 0) : [value];
    if (!globbable) return fields.length ? fields : [value];
    const out: string[] = [];
    for (const field of fields) {
      if (/[*?[]/.test(field)) {
        const matches = this.glob(field);
        out.push(...(matches.length ? matches : [field]));
      } else {
        out.push(field);
      }
    }
    return out;
  }

  private expandTextSync(text: string): string {
    let out = "";
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === "$") {
        if (text[i + 1] === "(") {
          const end = matchParen(text, i + 1);
          out += this.runSync(text.slice(i + 2, end)).stdout.replace(/\n+$/, "");
          i = end + 1;
        } else if (text[i + 1] === "{") {
          const end = text.indexOf("}", i + 2);
          if (end === -1) {
            out += text.slice(i);
            break;
          }
          out += this.lookupVar(text.slice(i + 2, end));
          i = end + 1;
        } else if (text[i + 1] === "?") {
          out += String(this.state.lastExit);
          i += 2;
        } else if (text[i + 1] === "$") {
          out += "1";
          i += 2;
        } else {
          const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i + 1));
          if (m) {
            out += this.lookupVar(m[0]);
            i += 1 + m[0].length;
          } else {
            out += c;
            i++;
          }
        }
      } else if (c === "`") {
        const end = text.indexOf("`", i + 1);
        if (end === -1) {
          out += text.slice(i);
          break;
        }
        out += this.runSync(text.slice(i + 1, end)).stdout.replace(/\n+$/, "");
        i = end + 1;
      } else {
        out += c;
        i++;
      }
    }
    return out;
  }

  private async execScript(script: Script, stdin: string): Promise<ShellResult> {
    let result = ok();
    for (const { list } of script.lists) {
      result = await this.execAndOr(list, stdin);
      this.state.lastExit = result.exitCode;
    }
    return result;
  }

  private async execAndOr(list: AndOrList, stdin: string): Promise<ShellResult> {
    let result = await this.execPipeline(list.first, stdin);
    for (const { op, pipeline } of list.rest) {
      if (op === "&&" && result.exitCode !== 0) break;
      if (op === "||" && result.exitCode === 0) break;
      result = await this.execPipeline(pipeline, stdin);
    }
    return result;
  }

  private async execPipeline(pipeline: Pipeline, stdin: string): Promise<ShellResult> {
    let input = stdin;
    let stderr = "";
    let last = ok();
    for (const command of pipeline.commands) {
      last = await this.execCommand(command, input);
      stderr += last.stderr;
      input = last.stdout; // pipe stdout → next command's stdin
    }
    return { stdout: last.stdout, stderr, exitCode: last.exitCode };
  }

  private async execCommand(command: Command, stdin: string): Promise<ShellResult> {
    if (command.type === "subshell") {
      // Subshell: run in a CLONED state so cwd/env changes don't leak out.
      const child = new Interpreter(this.vol, { ...this.state, env: { ...this.state.env }, aliases: new Map(this.state.aliases) }, this.lookup);
      const result = await child.execScript(command.body, await this.applyInputRedirects(command.redirects, stdin));
      return this.applyOutputRedirects(command.redirects, result);
    }
    const cmd = command;
    // Assignments first (their expansion can use earlier ones).
    const assignEnv: Record<string, string> = {};
    for (const a of cmd.assignments) assignEnv[a.name] = (await this.expandWord(a.value)).join(" ");
    if (!cmd.name) {
      // Assignment-only → mutate the shell env.
      Object.assign(this.state.env, assignEnv);
      return ok();
    }
    // Expand the command name + args (name may alias-expand).
    let nameParts = await this.expandWord(cmd.name);
    let argv = (await Promise.all(cmd.args.map((w) => this.expandWord(w)))).flat();
    [nameParts, argv] = this.applyAlias(nameParts, argv);
    const name = nameParts[0];
    const args = [...nameParts.slice(1), ...argv];

    const input = await this.applyInputRedirects(cmd.redirects, stdin);
    const ctx = this.makeContext({ ...this.state.env, ...assignEnv }, input);
    const handler = BUILTINS[name] ?? this.lookup(name);
    let result: ShellResult;
    if (handler) {
      result = await handler(args, ctx);
    } else {
      result = { stdout: "", stderr: `${name}: command not found\n`, exitCode: 127 };
    }
    return this.applyOutputRedirects(cmd.redirects, result);
  }

  // Alias-expand the command name once (non-recursive, to avoid loops).
  private applyAlias(nameParts: string[], argv: string[]): [string[], string[]] {
    const alias = this.state.aliases.get(nameParts[0]);
    if (!alias) return [nameParts, argv];
    const expanded = alias.split(/\s+/).filter(Boolean);
    return [expanded, [...nameParts.slice(1), ...argv]];
  }

  // < file → its contents become stdin (overrides the piped stdin).
  private async applyInputRedirects(redirects: Redirect[], stdin: string): Promise<string> {
    let input = stdin;
    for (const r of redirects) {
      if (r.op === "<") {
        const path = this.resolve((await this.expandWord(r.target)).join(""));
        input = this.vol.existsSync(path) ? new TextDecoder().decode(this.vol.readFileSync(path)) : "";
      }
    }
    return input;
  }

  // > / >> file → the command's stdout is written to the file (and removed from
  // the pipeline's stdout, like a real shell).
  private async applyOutputRedirects(redirects: Redirect[], result: ShellResult): Promise<ShellResult> {
    let stdout = result.stdout;
    for (const r of redirects) {
      if (r.op === ">" || r.op === ">>") {
        const path = this.resolve((await this.expandWord(r.target)).join(""));
        const prev = r.op === ">>" && this.vol.existsSync(path) ? new TextDecoder().decode(this.vol.readFileSync(path)) : "";
        this.vol.writeFileSync(path, prev + stdout);
        stdout = ""; // redirected away
      }
    }
    return { ...result, stdout };
  }

  // ---- expansion ---------------------------------------------------------

  private resolve(p: string): string {
    return posixPath.isAbsolute(p) ? posixPath.normalize(p) : posixPath.resolve(this.state.cwd, p);
  }

  /** Expand a word into argv strings (may be >1 via glob / word-splitting). */
  private async expandWord(word: Word): Promise<string[]> {
    let value = "";
    let splittable = true; // becomes false if any segment is quoted
    let globbable = true;
    for (const seg of word) {
      if (seg.quote === "single") {
        value += seg.text;
        splittable = false;
        globbable = false;
      } else {
        value += await this.expandText(seg.text);
        if (seg.quote === "double") {
          splittable = false;
          globbable = false;
        }
      }
    }
    // Tilde at the very start (unquoted) → HOME.
    if (globbable && value.startsWith("~")) value = (this.state.env.HOME ?? "/home/user") + value.slice(1);

    const fields = splittable ? value.split(/\s+/).filter((f) => f.length > 0) : [value];
    if (!globbable) return fields.length ? fields : [value];
    // Glob each field that contains magic chars.
    const out: string[] = [];
    for (const field of fields) {
      if (/[*?[]/.test(field)) {
        const matches = this.glob(field);
        out.push(...(matches.length ? matches : [field]));
      } else {
        out.push(field);
      }
    }
    return out;
  }

  // Expand $VAR / ${VAR} / $? / $$ / $(cmd) / `cmd` inside a string.
  private async expandText(text: string): Promise<string> {
    let out = "";
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === "$") {
        if (text[i + 1] === "(") {
          const end = matchParen(text, i + 1);
          const inner = text.slice(i + 2, end);
          out += (await this.run(inner)).stdout.replace(/\n+$/, "");
          i = end + 1;
        } else if (text[i + 1] === "{") {
          const end = text.indexOf("}", i + 2);
          if (end === -1) {
            out += text.slice(i);
            break;
          }
          out += this.lookupVar(text.slice(i + 2, end));
          i = end + 1;
        } else if (text[i + 1] === "?") {
          out += String(this.state.lastExit);
          i += 2;
        } else if (text[i + 1] === "$") {
          out += "1"; // $$ = pid (the runtime's single pid)
          i += 2;
        } else {
          const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i + 1));
          if (m) {
            out += this.lookupVar(m[0]);
            i += 1 + m[0].length;
          } else {
            out += c;
            i++;
          }
        }
      } else if (c === "`") {
        const end = text.indexOf("`", i + 1);
        if (end === -1) {
          out += text.slice(i);
          break;
        }
        out += (await this.run(text.slice(i + 1, end))).stdout.replace(/\n+$/, "");
        i = end + 1;
      } else {
        out += c;
        i++;
      }
    }
    return out;
  }

  private lookupVar(name: string): string {
    return this.state.env[name] ?? "";
  }

  // Glob the last path component of `pattern` against the VFS.
  private glob(pattern: string): string[] {
    const abs = this.resolve(pattern);
    const dir = posixPath.dirname(abs);
    const base = posixPath.basename(abs);
    if (!this.vol.existsSync(dir) || !this.vol.statSync(dir).isDirectory()) return [];
    const re = new RegExp("^" + base.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\[!/g, "[^") + "$");
    const dirPrefix = pattern.includes("/") ? pattern.slice(0, pattern.lastIndexOf("/") + 1) : "";
    return this.vol
      .readdirSync(dir)
      .filter((name) => re.test(name) && !(name.startsWith(".") && !base.startsWith(".")))
      .sort()
      .map((name) => dirPrefix + name);
  }

  // Build the ShellContext handed to a command handler.
  private makeContext(env: Record<string, string>, stdin: string, sync = false): BuiltinContext {
    const self = this;
    return {
      cwd: this.state.cwd,
      env,
      stdin,
      sync, // tier-1 single-thread? async commands fail fast (no orphaned I/O)
      vol: this.vol,
      aliases: this.state.aliases,
      readFile: (p) => self.vol.readFileSync(self.resolve(p)),
      writeFile: (p, data) => self.vol.writeFileSync(self.resolve(p), data),
      exists: (p) => self.vol.existsSync(self.resolve(p)),
      resolve: (p) => self.resolve(p),
      setCwd: (dir) => {
        self.state.cwd = self.resolve(dir);
      },
      setEnv: (name, value) => {
        self.state.env[name] = value;
      },
      unsetEnv: (name) => {
        delete self.state.env[name];
      },
      run: (line, nestedStdin) => self.run(line, nestedStdin),
    };
  }
}

// Find the matching ')' for the '(' at `open`, respecting nesting.
function matchParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i;
  }
  throw new Error("shell: unmatched $(");
}
