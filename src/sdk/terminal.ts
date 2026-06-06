/**
 * sdk/terminal — a headless terminal session backed by the FoundryNodeEngine shell.
 * ==========================================================================
 *
 * `FoundryNodeEngine.createTerminal()` returns one of these. It owns the line
 * discipline — buffering keystrokes, echoing, backspace, history (↑/↓), Ctrl-C —
 * and runs each completed line through the engine's `Shell`. Output is pushed to
 * an `onData` sink. The React layer (P17) wires `onData` → `xterm.write` and
 * `xterm.onData` → `write`, so this stays framework-free + unit-testable: feed
 * input strings, assert the emitted output.
 *
 * Input is the xterm wire protocol (the bytes xterm emits): `\r` = Enter,
 * `\x7f`/`\b` = backspace, `\x03` = Ctrl-C, `\x1b[A`/`\x1b[B` = history up/down.
 * Commands run sequentially: while one runs, further input is queued (a real
 * terminal blocks the line until the foreground command returns).
 */

import type { Shell } from "../shell/shell";
import type { CommandHandler } from "../shell/shell-types";

export interface TerminalOptions {
  /** Prompt string drawn before each input line (default `"$ "`). */
  prompt?: string;
  /** Lines from a prior session to seed ↑-history with. */
  history?: string[];
}

const CRLF = "\r\n";

export class TerminalSession {
  private sink: ((data: string) => void) | null = null;
  private exitCb: (() => void) | null = null;
  private line = "";
  private pos = 0; // insertion cursor within `line` (0…line.length)
  private history: string[];
  private histIdx: number; // points one past the end (the live line) when idle
  private running = false;
  private queue: string[] = [];
  private disposed = false;

  constructor(
    private shell: Shell,
    private opts: TerminalOptions = {},
  ) {
    this.history = [...(opts.history ?? [])];
    this.histIdx = this.history.length;
  }

  private get prompt(): string {
    return this.opts.prompt ?? "$ ";
  }

  /** Register the output sink (xterm.write). Emits the first prompt immediately. */
  onData(cb: (data: string) => void): void {
    this.sink = cb;
    this.emit(this.prompt);
  }

  /** Fires when the user runs `exit` (the UI closes the tab). */
  onExit(cb: () => void): void {
    this.exitCb = cb;
  }

  /** Register a custom command on this session's shell. It composes with the
   *  built-ins (pipes `|`, redirects `> <`, `$(...)`) exactly like a native
   *  command. The handler receives `(argv, ctx)` and returns
   *  `{ stdout, stderr, exitCode }` — or a Promise of one, so async commands
   *  (e.g. a network `ping` that awaits `fetch`) are fully supported. */
  registerCommand(name: string, handler: CommandHandler): void {
    this.shell.registerCommand(name, handler);
  }

  /** Register several custom commands at once (see `registerCommand`). */
  registerCommands(handlers: Record<string, CommandHandler>): void {
    this.shell.registerCommands(handlers);
  }

  private emit(s: string): void {
    if (s) this.sink?.(s);
  }

  /** Feed input bytes from xterm. Handles the line discipline + dispatch. */
  write(data: string): void {
    if (this.disposed) return;
    if (this.running) {
      this.queue.push(data); // foreground command owns the line
      return;
    }
    for (const ch of splitKeys(data)) this.key(ch);
  }

  // Handle one logical key (a char or an escape sequence). The line keeps an
  // insertion cursor (`pos`), so ←/→, Home/End, Delete and mid-line typing work.
  private key(ch: string): void {
    switch (ch) {
      case "\r":
      case "\n":
        this.emit(CRLF);
        void this.run(this.line);
        this.line = "";
        this.pos = 0;
        return;
      case "\x7f": // Backspace (DEL — what most terminals send)
      case "\b": // Ctrl-H / \x08 (same byte, U+0008)
        this.backspace();
        return;
      case "\x1b[3~": // Delete (forward)
      case "\x04": // Ctrl-D (forward-delete; acts only when the line isn't empty)
        if (this.pos < this.line.length) this.deleteForward();
        return;
      case "\x03": // Ctrl-C — abandon the current line
        this.emit("^C" + CRLF + this.prompt);
        this.line = "";
        this.pos = 0;
        this.histIdx = this.history.length;
        return;
      case "\x1b[A": // ↑ history
      case "\x1bOA":
        this.recall(-1);
        return;
      case "\x1b[B": // ↓ history
      case "\x1bOB":
        this.recall(1);
        return;
      case "\x1b[D": // ← left
      case "\x1bOD":
      case "\x02": // Ctrl-B
        this.moveLeft();
        return;
      case "\x1b[C": // → right
      case "\x1bOC":
      case "\x06": // Ctrl-F
        this.moveRight();
        return;
      case "\x1b[H": // Home
      case "\x1bOH":
      case "\x1b[1~":
      case "\x01": // Ctrl-A
        this.moveTo(0);
        return;
      case "\x1b[F": // End
      case "\x1bOF":
      case "\x1b[4~":
      case "\x05": // Ctrl-E
        this.moveTo(this.line.length);
        return;
      case "\x0b": // Ctrl-K — kill from the cursor to end of line
        if (this.pos < this.line.length) {
          this.line = this.line.slice(0, this.pos);
          this.emit("\x1b[K");
        }
        return;
      case "\x15": // Ctrl-U — kill from start of line to the cursor
        if (this.pos > 0) {
          this.line = this.line.slice(this.pos);
          this.pos = 0;
          this.redraw();
        }
        return;
      case "\x17": // Ctrl-W — delete the word before the cursor
        this.deleteWord();
        return;
      default:
        if (ch.length === 1 && ch >= " " && ch !== "\x7f") this.insert(ch);
    }
  }

  // Insert a character at the cursor (fast path when appending at the end).
  private insert(ch: string): void {
    const tail = this.line.slice(this.pos);
    this.line = this.line.slice(0, this.pos) + ch + tail;
    this.pos++;
    this.emit(tail.length === 0 ? ch : ch + tail + `\x1b[${tail.length}D`);
  }

  // Delete the character before the cursor.
  private backspace(): void {
    if (this.pos === 0) return;
    const tail = this.line.slice(this.pos);
    this.line = this.line.slice(0, this.pos - 1) + tail;
    this.pos--;
    this.emit(tail.length === 0 ? "\b \b" : "\b" + tail + " " + `\x1b[${tail.length + 1}D`);
  }

  // Delete the character at the cursor (forward delete).
  private deleteForward(): void {
    const tail = this.line.slice(this.pos + 1);
    this.line = this.line.slice(0, this.pos) + tail;
    this.emit(tail + " " + `\x1b[${tail.length + 1}D`);
  }

  // Delete the whitespace-delimited word before the cursor (Ctrl-W).
  private deleteWord(): void {
    if (this.pos === 0) return;
    let start = this.pos;
    while (start > 0 && this.line[start - 1] === " ") start--; // skip spaces
    while (start > 0 && this.line[start - 1] !== " ") start--; // skip the word
    this.line = this.line.slice(0, start) + this.line.slice(this.pos);
    this.pos = start;
    this.redraw();
  }

  private moveLeft(): void {
    if (this.pos > 0) {
      this.pos--;
      this.emit("\x1b[D");
    }
  }

  private moveRight(): void {
    if (this.pos < this.line.length) {
      this.pos++;
      this.emit("\x1b[C");
    }
  }

  // Jump the cursor to an absolute column within the line (Home/End).
  private moveTo(target: number): void {
    if (target < this.pos) this.emit(`\x1b[${this.pos - target}D`);
    else if (target > this.pos) this.emit(`\x1b[${target - this.pos}C`);
    this.pos = target;
  }

  // Repaint the whole line (after a kill / word-delete) + restore the cursor.
  private redraw(): void {
    this.emit("\r\x1b[K" + this.prompt + this.line);
    const back = this.line.length - this.pos;
    if (back > 0) this.emit(`\x1b[${back}D`);
  }

  // Replace the visible line with a history entry (↑/↓).
  private recall(dir: -1 | 1): void {
    const next = this.histIdx + dir;
    if (next < 0 || next > this.history.length) return;
    this.histIdx = next;
    const recalled = next === this.history.length ? "" : this.history[next];
    // Erase the current line, then redraw the prompt + recalled text.
    this.emit("\r\x1b[K" + this.prompt + recalled);
    this.line = recalled;
    this.pos = recalled.length;
  }

  // Run a completed command line through the shell, then redraw the prompt.
  private async run(raw: string): Promise<void> {
    const line = raw.trim();
    if (line === "") {
      this.emit(this.prompt);
      return;
    }
    this.history.push(line);
    this.histIdx = this.history.length;
    if (line === "exit") {
      this.exitCb?.();
      return;
    }
    this.running = true;
    try {
      const result = await this.shell.exec(line);
      if (result.stdout) this.emit(toCrlf(result.stdout));
      if (result.stderr) this.emit(toCrlf(result.stderr));
    } catch (e) {
      this.emit(toCrlf(`${(e as Error).message}\n`));
    } finally {
      this.running = false;
      this.emit(this.prompt);
      // Drain any input typed while the command ran.
      const pending = this.queue;
      this.queue = [];
      for (const d of pending) this.write(d);
    }
  }

  /** The command history (for persisting across sessions). */
  getHistory(): string[] {
    return [...this.history];
  }

  dispose(): void {
    this.disposed = true;
    this.sink = null;
    this.exitCb = null;
  }
}

// Split a chunk into logical keys, keeping ANSI escape sequences intact: CSI
// (`ESC [ … final`) and SS3 (`ESC O final`) — so arrows, Home/End and Delete
// (e.g. `ESC [ 3 ~`) each arrive as a single key rather than loose characters.
function splitKeys(data: string): string[] {
  const keys: string[] = [];
  let i = 0;
  while (i < data.length) {
    if (data[i] === "\x1b" && (data[i + 1] === "[" || data[i + 1] === "O")) {
      let j = i + 2;
      while (j < data.length && /[0-9;]/.test(data[j])) j++; // parameter bytes
      if (j < data.length) j++; // the final byte (a letter or `~`)
      keys.push(data.slice(i, j));
      i = j;
    } else {
      keys.push(data[i]);
      i++;
    }
  }
  return keys;
}

// Terminals expect CRLF line endings; shell output uses LF.
function toCrlf(s: string): string {
  return s.replace(/\r?\n/g, CRLF);
}
