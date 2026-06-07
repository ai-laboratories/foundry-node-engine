/**
 * stub-machine — the M0 throwaway "OS" oracle (NOT the real CPU).
 * ==============================================================
 *
 * The plan's M0 gate is: prove the host↔worker↔block↔console↔persistence plumbing
 * end-to-end BEFORE the clean-room RV64 CPU exists (M1). This deterministic stub is
 * that oracle. It is a real `Machine` backend, but instead of executing
 * instructions it runs a fixed script that touches EVERY data path the real
 * machine will use:
 *
 *   - synchronous block READS over the SAB channel (`sec0=`, `counter=`, `read16=`),
 *   - a block WRITE + read-back (`counter-now=`) — proves the copy-on-write overlay,
 *   - a *persistent counter* in sector 7 — proves the overlay survives a reboot
 *     (boot N prints `counter=N`),
 *   - console OUTPUT (UART TX) and the `ready` signal,
 *   - console INPUT (UART RX): it echoes lines and halts on `halt`/`exit`.
 *
 * A green M0 integration test against this stub means the real RV64 backend (M1)
 * can be dropped into the same seam (`os-worker.ts`'s `makeMachine`) with zero
 * changes to the host, channels, device, or persistence. This file is replaced
 * (or kept only as a diagnostic) once the real machine lands.
 */

import type { Machine, MachineHost, MachineConfig } from "../os-engine";
import { OS_SECTOR_SIZE } from "../os-engine";

const COUNTER_LBA = 7;

export function createStubMachine(host: MachineHost, config: MachineConfig): Machine {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const out = (s: string): void => host.writeConsole(enc.encode(s));
  let lineBuf = "";
  let halted = false;

  return {
    boot(): void {
      out(`FoundryOS stub backend — mem=${config.memMiB}MiB, cmdline="${config.cmdline}"\r\n`);

      // base read (proves immutable-base reads through the channel)
      const sec0 = host.readSectors(0, 1);
      out(`sec0=${sec0[0]}\r\n`);

      // persistent counter (proves write + overlay + cross-reboot persistence)
      const c = host.readSectors(COUNTER_LBA, 1)[0];
      out(`counter=${c}\r\n`);
      const next = new Uint8Array(OS_SECTOR_SIZE);
      next[0] = (c + 1) & 0xff;
      host.writeSectors(COUNTER_LBA, next);
      out(`counter-now=${host.readSectors(COUNTER_LBA, 1)[0]}\r\n`); // read-back of the write

      // multi-sector read (proves count handling / buffer sizing)
      out(`read16=${host.readSectors(0, 16).length}\r\n`);

      host.ready();
      out("login: ");
    },

    writeStdin(bytes: Uint8Array): void {
      if (halted) return;
      lineBuf += dec.decode(bytes);
      let nl: number;
      while ((nl = lineBuf.indexOf("\n")) >= 0) {
        const line = lineBuf.slice(0, nl).replace(/\r$/, "");
        lineBuf = lineBuf.slice(nl + 1);
        if (line === "halt" || line === "exit") {
          out("\r\nhalting\r\n");
          host.flushBlocks();
          halted = true;
          host.halt(0);
          return;
        }
        out(`echo:${line}\r\n`);
      }
    },
  };
}
