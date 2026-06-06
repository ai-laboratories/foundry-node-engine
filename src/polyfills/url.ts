/**
 * url — Node's `url` for FoundryNodeEngine.
 * ==================================
 *
 * The modern `URL`/`URLSearchParams` are platform globals (reused, §1.5). This
 * adds Node's legacy `url.parse`/`format`/`resolve` (still used by older
 * packages) and the file-URL helpers `fileURLToPath`/`pathToFileURL` (used by
 * ESM + native-addon loaders).
 */

// Re-export the platform globals under the module's names (must alias to a
// local binding — you can't `export { URL }` a global directly).
const _URL = globalThis.URL;
const _URLSearchParams = globalThis.URLSearchParams;
export { _URL as URL, _URLSearchParams as URLSearchParams };

export interface LegacyUrl {
  protocol: string | null;
  host: string | null;
  hostname: string | null;
  port: string | null;
  pathname: string | null;
  search: string | null;
  query: string | Record<string, string | string[]> | null;
  hash: string | null;
  href: string;
  path: string | null;
}

/** Legacy `url.parse`. Uses the WHATWG `URL` then reshapes to Node's old
 *  object; falls back to a path-only parse for relative inputs. */
export function parse(urlStr: string, parseQueryString = false): LegacyUrl {
  try {
    const u = new URL(urlStr);
    return {
      protocol: u.protocol,
      host: u.host,
      hostname: u.hostname,
      port: u.port,
      pathname: u.pathname,
      search: u.search || null,
      query: parseQueryString ? Object.fromEntries(u.searchParams) : u.search.replace(/^\?/, "") || null,
      hash: u.hash || null,
      href: u.href,
      path: u.pathname + u.search,
    };
  } catch {
    // Relative URL — only path/search/hash are meaningful.
    const hashIdx = urlStr.indexOf("#");
    const hash = hashIdx >= 0 ? urlStr.slice(hashIdx) : null;
    const rest = hashIdx >= 0 ? urlStr.slice(0, hashIdx) : urlStr;
    const qIdx = rest.indexOf("?");
    const search = qIdx >= 0 ? rest.slice(qIdx) : null;
    const pathname = qIdx >= 0 ? rest.slice(0, qIdx) : rest;
    return {
      protocol: null,
      host: null,
      hostname: null,
      port: null,
      pathname,
      search,
      query: parseQueryString && search ? Object.fromEntries(new URLSearchParams(search)) : search?.replace(/^\?/, "") ?? null,
      hash,
      href: urlStr,
      path: pathname + (search ?? ""),
    };
  }
}

/** Legacy `url.format` — accepts a WHATWG URL or a legacy-shaped object. */
export function format(urlObj: URL | Partial<LegacyUrl>): string {
  if (urlObj instanceof URL) return urlObj.href;
  const o = urlObj;
  let out = "";
  if (o.protocol) out += o.protocol.endsWith(":") ? o.protocol : o.protocol + ":";
  if (o.host) out += "//" + o.host;
  else if (o.hostname) out += "//" + o.hostname + (o.port ? ":" + o.port : "");
  if (o.pathname) out += o.pathname;
  if (o.search) out += o.search.startsWith("?") ? o.search : "?" + o.search;
  if (o.hash) out += o.hash.startsWith("#") ? o.hash : "#" + o.hash;
  return out;
}

/** Legacy `url.resolve(from, to)`. */
export function resolve(from: string, to: string): string {
  try {
    return new URL(to, from).href;
  } catch {
    return to;
  }
}

/** Convert a `file://` URL to a filesystem path. */
export function fileURLToPath(url: string | URL): string {
  const u = typeof url === "string" ? new URL(url) : url;
  if (u.protocol !== "file:") throw new Error("The URL must be of scheme file");
  return decodeURIComponent(u.pathname);
}

/** Convert a filesystem path to a `file://` URL.
 *
 * Builds the URL by assigning `.pathname` on an empty-host `file:///` base
 * rather than concatenating `"file://" + path`. Concatenation reparses the
 * first path segment as the URL authority, so any path containing a `:` —
 * e.g. the `virtual:nuxt:…` / Rollup virtual ids that exsolve feeds in as the
 * resolution base during a Nuxt SSR build — gets read as `host:port`, and a
 * non-numeric "port" makes V8/ada (Chrome, Node) throw `Invalid URL`. (Gecko
 * is laxer about file-URL ports, which is why this only broke in Chrome.)
 * Assigning `.pathname` keeps the host empty and matches Node's `pathToFileURL`
 * byte-for-byte for real paths. */
export function pathToFileURL(path: string): URL {
  const u = new URL("file:///");
  u.pathname = encodeURI(String(path).replace(/\\/g, "/")).replace(/[?#]/g, (c) => (c === "?" ? "%3F" : "%23"));
  return u;
}

export function domainToASCII(domain: string): string {
  try {
    return new URL("http://" + domain).hostname;
  } catch {
    return "";
  }
}
export const domainToUnicode = domainToASCII;

export default {
  URL,
  URLSearchParams,
  parse,
  format,
  resolve,
  fileURLToPath,
  pathToFileURL,
  domainToASCII,
  domainToUnicode,
};
