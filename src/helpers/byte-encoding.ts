/**
 * byte-encoding — portable base64 <-> bytes for FoundryNodeEngine.
 * =========================================================
 *
 * Used by the VFS snapshot format (CR9) and anywhere we need to move binary
 * file content through a JSON-safe channel (snapshots persisted to R2,
 * postMessage to workers, IndexedDB). Implemented by hand (no `Buffer`, no
 * `btoa`/`atob`) so it behaves identically in the browser, in a Web Worker,
 * and in the vitest/Node test runner — and is binary-safe (btoa throws on
 * bytes > 0xff via latin1 strings).
 */

// Standard base64 alphabet (RFC 4648). Index = 6-bit value.
const ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// Reverse lookup: char code -> 6-bit value. Built once. 255 marks "not a
// base64 char" so the decoder can skip whitespace/newlines defensively.
const LOOKUP = (() => {
  const table = new Uint8Array(256).fill(255);
  for (let i = 0; i < ALPHABET.length; i++) {
    table[ALPHABET.charCodeAt(i)] = i;
  }
  table["=".charCodeAt(0)] = 0; // padding decodes to 0 bits, trimmed by length
  return table;
})();

/** Encode raw bytes to a base64 string. */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  // Process 3 input bytes -> 4 base64 chars at a time.
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      ALPHABET[(n >> 18) & 63] +
      ALPHABET[(n >> 12) & 63] +
      ALPHABET[(n >> 6) & 63] +
      ALPHABET[n & 63];
  }
  // Tail: 1 or 2 leftover bytes get padded with '='.
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + "==";
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out +=
      ALPHABET[(n >> 18) & 63] +
      ALPHABET[(n >> 12) & 63] +
      ALPHABET[(n >> 6) & 63] +
      "=";
  }
  return out;
}

/** Decode a base64 string back to raw bytes. Skips non-base64 characters. */
export function base64ToBytes(b64: string): Uint8Array {
  // Count real (non-padding, in-alphabet) symbols to size the output exactly.
  let symbols = 0;
  let padding = 0;
  for (let i = 0; i < b64.length; i++) {
    const c = b64.charCodeAt(i);
    if (c === 61 /* '=' */) padding++;
    else if (LOOKUP[c] !== 255) symbols++;
  }
  const totalSextets = symbols + padding;
  const byteLen = Math.floor((totalSextets * 6) / 8) - padding;
  const out = new Uint8Array(Math.max(0, byteLen));

  let acc = 0;
  let bits = 0;
  let outIdx = 0;
  for (let i = 0; i < b64.length; i++) {
    const c = b64.charCodeAt(i);
    if (c === 61) break; // padding marks the end of data
    const v = LOOKUP[c];
    if (v === 255) continue; // skip whitespace/newlines
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIdx++] = (acc >> bits) & 0xff;
    }
  }
  return out;
}
