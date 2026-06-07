/**
 * console-bridge — fan out the guest's console (UART) to host listeners + xterm.
 * ==============================================================================
 *
 * The OS worker posts raw console bytes (UART TX) to the main thread; keystrokes
 * (UART RX) go back. This is the host-side multiplexer: it fans every console
 * chunk to any number of `onStdout` subscribers and offers a convenience
 * `bind(term, …)` that wires a terminal both ways (the `setConsole` analog), while
 * the raw byte stream stays available (the `setCustomConsole` analog). Console is
 * intentionally low-bandwidth `postMessage` (no SAB) — only the disk needs the
 * synchronous channel (plan §3.6, decision #15).
 */

import type { TerminalLike } from "./os-engine";

export class ConsoleSink {
  private listeners = new Set<(chunk: Uint8Array) => void>();
  private enc = new TextEncoder();

  /** Deliver one console chunk to every subscriber. */
  push(chunk: Uint8Array): void {
    for (const cb of [...this.listeners]) cb(chunk);
  }

  /** Subscribe to console output. Returns an unsubscribe fn. */
  onData(cb: (chunk: Uint8Array) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /**
   * Bind a terminal: console output → `term.write`, and `term.onData` keystrokes
   * → `sendStdin` (UTF-8 encoded). Returns a fn that detaches the output side.
   * (xterm's `onData` has no unsubscribe through this minimal shape, so the input
   * wiring lives for the terminal's lifetime — the host is torn down with it.)
   */
  bind(term: TerminalLike, sendStdin: (bytes: Uint8Array) => void): () => void {
    const off = this.onData((chunk) => term.write(chunk));
    term.onData((data) => sendStdin(this.enc.encode(data)));
    return off;
  }

  /** Drop all subscribers (host teardown). */
  clear(): void {
    this.listeners.clear();
  }
}
