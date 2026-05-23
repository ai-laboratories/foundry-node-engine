/**
 * punycode — Node's `punycode` for FoundryNodeEngine (RFC 3492 + IDNA `toASCII`).
 * ========================================================================
 *
 * Used by URL/IDNA handling and a few packages. Original implementation of the
 * Bootstring algorithm with the Punycode parameters. `toASCII` adds the `xn--`
 * prefix to non-ASCII labels; `toUnicode` reverses it.
 */

const BASE = 36;
const TMIN = 1;
const TMAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 128;
const DELIMITER = "-";

function adapt(delta: number, numPoints: number, firstTime: boolean): number {
  delta = firstTime ? Math.floor(delta / DAMP) : delta >> 1;
  delta += Math.floor(delta / numPoints);
  let k = 0;
  while (delta > ((BASE - TMIN) * TMAX) >> 1) {
    delta = Math.floor(delta / (BASE - TMIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - TMIN + 1) * delta) / (delta + SKEW));
}

const digitToBasic = (d: number): number => (d < 26 ? d + 97 : d - 26 + 48); // a-z then 0-9
const basicToDigit = (c: number): number => {
  if (c >= 48 && c <= 57) return c - 48 + 26; // 0-9
  if (c >= 65 && c <= 90) return c - 65; // A-Z
  if (c >= 97 && c <= 122) return c - 97; // a-z
  return BASE;
};

/** Encode a Unicode string to a Punycode (basic-ASCII) string. */
export function encode(input: string): string {
  const codePoints = [...input].map((c) => c.codePointAt(0)!);
  let n = INITIAL_N;
  let delta = 0;
  let bias = INITIAL_BIAS;
  const output: string[] = [];

  for (const cp of codePoints) if (cp < 128) output.push(String.fromCharCode(cp));
  const basicLength = output.length;
  let handled = basicLength;
  if (basicLength > 0) output.push(DELIMITER);

  while (handled < codePoints.length) {
    let m = Infinity;
    for (const cp of codePoints) if (cp >= n && cp < m) m = cp;
    delta += (m - n) * (handled + 1);
    n = m;
    for (const cp of codePoints) {
      if (cp < n) delta++;
      else if (cp === n) {
        let q = delta;
        for (let k = BASE; ; k += BASE) {
          const t = k <= bias ? TMIN : k >= bias + TMAX ? TMAX : k - bias;
          if (q < t) break;
          output.push(String.fromCharCode(digitToBasic(t + ((q - t) % (BASE - t)))));
          q = Math.floor((q - t) / (BASE - t));
        }
        output.push(String.fromCharCode(digitToBasic(q)));
        bias = adapt(delta, handled + 1, handled === basicLength);
        delta = 0;
        handled++;
      }
    }
    delta++;
    n++;
  }
  return output.join("");
}

/** Decode a Punycode (basic-ASCII) string back to Unicode. */
export function decode(input: string): string {
  const output: number[] = [];
  let n = INITIAL_N;
  let bias = INITIAL_BIAS;
  let i = 0;
  const delim = input.lastIndexOf(DELIMITER);
  if (delim > 0) {
    for (let j = 0; j < delim; j++) output.push(input.charCodeAt(j));
  }
  let idx = delim > 0 ? delim + 1 : 0;
  while (idx < input.length) {
    const oldi = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      const digit = basicToDigit(input.charCodeAt(idx++));
      i += digit * w;
      const t = k <= bias ? TMIN : k >= bias + TMAX ? TMAX : k - bias;
      if (digit < t) break;
      w *= BASE - t;
    }
    const outLen = output.length + 1;
    bias = adapt(i - oldi, outLen, oldi === 0);
    n += Math.floor(i / outLen);
    i %= outLen;
    output.splice(i++, 0, n);
  }
  return String.fromCodePoint(...output);
}

const hasNonAscii = (s: string): boolean => [...s].some((c) => c.codePointAt(0)! >= 128);

/** IDNA `toASCII` — prefix non-ASCII labels with `xn--`. */
export function toASCII(domain: string): string {
  return domain.split(".").map((label) => (hasNonAscii(label) ? "xn--" + encode(label) : label)).join(".");
}
/** IDNA `toUnicode` — decode `xn--` labels back to Unicode. */
export function toUnicode(domain: string): string {
  return domain.split(".").map((label) => (label.startsWith("xn--") ? decode(label.slice(4)) : label)).join(".");
}

export const ucs2 = {
  decode: (s: string): number[] => [...s].map((c) => c.codePointAt(0)!),
  encode: (cps: number[]): string => String.fromCodePoint(...cps),
};

export default { encode, decode, toASCII, toUnicode, ucs2, version: "2.3.1" };
