/**
 * querystring — Node's legacy `querystring` for FoundryNodeEngine.
 * =========================================================
 *
 * Original implementation of parse/stringify/escape/unescape. (The modern
 * `URLSearchParams` lives in `url`; `querystring` is still required by older
 * packages.) Repeated keys collapse to arrays on parse, exactly like Node.
 */

export function escape(str: string): string {
  return encodeURIComponent(str);
}
export function unescape(str: string): string {
  return decodeURIComponent(str);
}

/** Parse `a=1&b=2&a=3` → `{ a: ['1','3'], b: '2' }`. */
export function parse(str: string, sep = "&", eq = "="): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  if (!str) return out;
  for (const pair of str.split(sep)) {
    if (!pair) continue;
    const idx = pair.indexOf(eq);
    const key = unescape(idx >= 0 ? pair.slice(0, idx) : pair);
    const val = idx >= 0 ? unescape(pair.slice(idx + eq.length)) : "";
    if (key in out) {
      const existing = out[key];
      if (Array.isArray(existing)) existing.push(val);
      else out[key] = [existing, val];
    } else {
      out[key] = val;
    }
  }
  return out;
}

/** Stringify `{ a: 1, b: ['x','y'] }` → `a=1&b=x&b=y`. */
export function stringify(obj: Record<string, unknown>, sep = "&", eq = "="): string {
  if (!obj) return "";
  const parts: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const k = escape(key);
    if (Array.isArray(value)) {
      for (const v of value) parts.push(`${k}${eq}${escape(String(v))}`);
    } else {
      parts.push(`${k}${eq}${escape(String(value))}`);
    }
  }
  return parts.join(sep);
}

// Node aliases decode=parse, encode=stringify.
export const decode = parse;
export const encode = stringify;

export default { parse, stringify, escape, unescape, decode, encode };
