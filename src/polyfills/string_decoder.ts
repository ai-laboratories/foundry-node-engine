/**
 * string_decoder — Node's `StringDecoder` for FoundryNodeEngine.
 * =======================================================
 *
 * Decodes byte chunks to strings while correctly handling multi-byte
 * characters that straddle a chunk boundary (the whole point of the module —
 * a naive `buf.toString()` per chunk would mangle a UTF-8 char split across
 * two reads). For utf8/utf16le we lean on the platform `TextDecoder`'s
 * streaming mode; other encodings have no boundary issue and decode per-chunk
 * through `Buffer`.
 */

import { Buffer, type Encoding } from "./buffer";

export class StringDecoder {
  private encoding: string;
  private td: TextDecoder | null = null;

  constructor(encoding = "utf8") {
    this.encoding = encoding.toLowerCase();
    if (this.encoding === "utf8" || this.encoding === "utf-8") this.td = new TextDecoder("utf-8");
    else if (["utf16le", "utf-16le", "ucs2", "ucs-2"].includes(this.encoding)) this.td = new TextDecoder("utf-16le");
  }

  /** Decode a chunk, buffering any incomplete trailing multi-byte sequence. */
  write(buffer: Uint8Array): string {
    if (this.td) return this.td.decode(buffer, { stream: true });
    return Buffer.from(buffer).toString(this.encoding as Encoding);
  }

  /** Flush: decode an optional final chunk and emit any buffered remainder. */
  end(buffer?: Uint8Array): string {
    if (this.td) {
      const tail = buffer ? this.td.decode(buffer) : this.td.decode(new Uint8Array(0));
      return tail;
    }
    return buffer ? Buffer.from(buffer).toString(this.encoding as Encoding) : "";
  }
}

export default { StringDecoder };
