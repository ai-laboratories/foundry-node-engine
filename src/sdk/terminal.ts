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

  // Handle one logical key (a char or an escape sequence).
  private key(ch: string): void {
    switch (ch) {
      case "\r":
      case "\n":
        this.emit(CRLF);
        void this.run(this.line);
        this.line = "";
        return;
      case "\x7f":
      case "\b":
        if (this.line.length > 0) {
          this.line = this.line.slice(0, -1);
          this.emit("\b \b"); // erase the glyph on screen
        }
        return;
      case "\x03": // Ctrl-C — abandon the current line
        this.emit("^C" + CRLF + this.prompt);
        this.line = "";
        this.histIdx = this.history.length;
        return;
      case "\x1b[A": // ↑
        this.recall(-1);
        return;
      case "\x1b[B": // ↓
        this.recall(1);
        return;
      default:
        if (ch >= " ") {
          this.line += ch;
          this.emit(ch); // echo
        }
    }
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

// Split a chunk into logical keys, keeping CSI escape sequences (↑/↓) intact.
function splitKeys(data: string): string[] {
  const keys: string[] = [];
  for (let i = 0; i < data.length; i++) {
    if (data[i] === "\x1b" && data[i + 1] === "[" && i + 2 < data.length) {
      keys.push(data.slice(i, i + 3));
      i += 2;
    } else {
      keys.push(data[i]);
    }
  }
  return keys;
}

// Terminals expect CRLF line endings; shell output uses LF.
function toCrlf(s: string): string {
  return s.replace(/\r?\n/g, CRLF);
}
