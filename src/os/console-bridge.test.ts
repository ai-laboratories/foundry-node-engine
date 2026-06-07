/**
 * console-bridge — ConsoleSink fan-out + bindTerminal wiring.
 */
import { describe, it, expect } from "vitest";
import { ConsoleSink } from "@/os/console-bridge";
import type { TerminalLike } from "@/os/os-engine";

describe("ConsoleSink", () => {
  it("fans every chunk to all subscribers", () => {
    const sink = new ConsoleSink();
    const a: number[] = [];
    const b: number[] = [];
    sink.onData((c) => a.push(...c));
    sink.onData((c) => b.push(...c));
    sink.push(Uint8Array.of(1, 2, 3));
    expect(a).toEqual([1, 2, 3]);
    expect(b).toEqual([1, 2, 3]);
  });

  it("unsubscribe stops delivery", () => {
    const sink = new ConsoleSink();
    const seen: number[] = [];
    const off = sink.onData((c) => seen.push(...c));
    sink.push(Uint8Array.of(1));
    off();
    sink.push(Uint8Array.of(2));
    expect(seen).toEqual([1]);
  });

  it("bind wires output → term.write and term.onData → sendStdin (UTF-8)", () => {
    const sink = new ConsoleSink();
    const written: string[] = [];
    let dataCb: ((d: string) => void) | null = null;
    const term: TerminalLike = {
      write: (d) => written.push(typeof d === "string" ? d : new TextDecoder().decode(d)),
      onData: (cb) => {
        dataCb = cb;
      },
    };
    const stdin: number[] = [];
    sink.bind(term, (bytes) => stdin.push(...bytes));

    sink.push(new TextEncoder().encode("hi"));
    expect(written.join("")).toBe("hi");

    dataCb!("Aé"); // 'é' is 2 UTF-8 bytes → proves encoding
    expect(stdin).toEqual([...new TextEncoder().encode("Aé")]);
  });
});
