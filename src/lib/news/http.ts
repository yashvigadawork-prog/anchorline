// One HTTP call with a timeout and the shared error classes (spec Part 7.4, 7.7; ARCHITECTURE 3.1, 3.2).
// Errors carry the HTTP status only: never the URL query, headers, keys or the reply text.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { errorFromHttpStatus, RefusedError, TimeoutError, UpstreamServerError, type Service } from "@/lib/safety/errors";

/** Replies larger than this are cut (a news page or index file is far smaller). Protects memory and time. */
export const MAX_BODY_BYTES = 3_000_000;

export const MAX_REDIRECTS = 5;

/** Resolves a host to all its IP addresses. Injected in tests (no network). */
export type Resolver = (host: string) => Promise<string[]>;
const defaultResolver: Resolver = async (h) => (await lookup(h, { all: true })).map((a) => a.address);

function v4Public(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false; // this-net, private, loopback, multicast/reserved
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  return true;
}

/** True only for a public address. Unknown shapes are refused. */
export function isPublicIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return v4Public(ip);
  if (v !== 6) return false;
  const x = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
  if (mapped) return v4Public(mapped[1]);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(x); // URL() writes mapped v4 this way
  if (hex) { const n = (parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16); return v4Public([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".")); }
  const g = expandV6(x);
  if (!g) return false;
  if (g[0] === 0x2002) return v4Public([g[1] >> 8, g[1] & 255, g[2] >> 8, g[2] & 255].join(".")); // 6to4 embeds a v4 address
  if (g[0] === 0x2001 && g[1] === 0) return false; // Teredo
  return g[0] >= 0x2000 && g[0] <= 0x3fff; // only global unicast; refuses ::/96, ::ffff:0:x, 64:ff9b::/96, fc00::/7, fe80::/10, loopback
}

/** Eight 16-bit groups of an IPv6 address, or null if it cannot be read. */
function expandV6(x: string): number[] | null {
  let t = x;
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(t);
  if (dotted) { const [a, b, c, d] = dotted.slice(1).map(Number); t = t.slice(0, dotted.index) + ((a << 8) | b).toString(16) + ":" + ((c << 8) | d).toString(16); }
  const [head, tail, extra] = t.split("::");
  if (extra !== undefined) return null;
  const h = head ? head.split(":") : [];
  const l = tail === undefined ? [] : tail ? tail.split(":") : [];
  const fill = tail === undefined ? 0 : 8 - h.length - l.length;
  if (fill < 0 || (tail === undefined && h.length !== 8)) return null;
  const all = [...h, ...Array(fill).fill("0"), ...l].map((p) => parseInt(p, 16));
  return all.length === 8 && all.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? all : null;
}

/** Throws RefusedError unless the URL points at a public web host (spec 7.4; security finding S3-M1). */
export async function assertPublicUrl(raw: string, resolve: Resolver = defaultResolver): Promise<URL> {
  const refuse = (why: string) => new RefusedError("fetch", "link target refused", { code: `FETCH_BLOCKED_${why}` });
  let u: URL;
  try { u = new URL(raw); } catch { throw refuse("URL"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw refuse("SCHEME");
  if (u.username || u.password) throw refuse("USERINFO");
  if (u.port !== "" && u.port !== "80" && u.port !== "443") throw refuse("PORT");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) throw refuse("HOST");
  // shortcut: DNS is checked here, then fetch resolves again; a rebinding host could differ. Pin the IP if this ever matters.
  const ips = isIP(host) ? [host] : await resolve(host).catch(() => { throw refuse("DNS"); });
  if (ips.length === 0 || !ips.every(isPublicIp)) throw refuse("ADDRESS");
  return u;
}

/** Reads at most MAX_BODY_BYTES; cancels the stream once exceeded. */
async function readCapped(r: Response): Promise<Uint8Array> {
  if (!r.body) return new Uint8Array(0);
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.byteLength;
    if (n > MAX_BODY_BYTES) { await reader.cancel().catch(() => undefined); break; }
  }
  const out = new Uint8Array(Math.min(n, MAX_BODY_BYTES));
  let o = 0;
  for (const c of chunks) { const part = c.subarray(0, out.length - o); out.set(part, o); o += part.length; if (o >= out.length) break; }
  return out;
}

export interface HttpReply {
  status: number;
  text: string;
  finalUrl: string;
  contentType: string;
}

export interface HttpRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown; // sent as JSON
  timeoutMs: number;
  signal?: AbortSignal;
  /** API calls carrying a key use "error": a key is never sent on to another host. Page fetches follow. */
  redirect?: "follow" | "error";
  /** DNS resolver for the public-address check (follow mode). Tests inject one. */
  resolve?: Resolver;
}

/** Returns any HTTP status (the caller decides). Throws TimeoutError or UpstreamServerError on network failure. */
export async function httpRequest(f: typeof fetch, service: Service, req: HttpRequest): Promise<HttpReply> {
  const timeout = AbortSignal.timeout(req.timeoutMs);
  const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
  try {
    const follow = req.redirect === "follow";
    let url = req.url;
    let r: Response;
    for (let hop = 0; ; hop++) {
      if (follow) await assertPublicUrl(url, req.resolve); // every hop, before any request leaves
      r = await f(url, {
        method: req.method ?? "GET",
        headers: { ...(req.body === undefined ? {} : { "Content-Type": "application/json" }), ...req.headers },
        body: req.body === undefined ? undefined : JSON.stringify(req.body),
        redirect: follow ? "manual" : (req.redirect ?? "error"),
        signal,
      });
      const loc = r.headers.get("location");
      if (!follow || r.status < 300 || r.status >= 400 || !loc) break;
      await r.body?.cancel().catch(() => undefined);
      if (hop >= MAX_REDIRECTS) throw new RefusedError("fetch", "too many redirects", { code: "FETCH_TOO_MANY_REDIRECTS" });
      try { url = new URL(loc, url).toString(); } catch { throw new RefusedError("fetch", "bad redirect", { code: "FETCH_BLOCKED_URL" }); }
    }
    const text = new TextDecoder("utf-8", { fatal: false }).decode(await readCapped(r));
    return { status: r.status, text, finalUrl: url, contentType: r.headers.get("content-type") ?? "" };
  } catch (e) {
    if (e instanceof RefusedError) throw e;
    if (timeout.aborted || (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError"))) {
      throw new TimeoutError(service, `${service} request timed out`, { code: `${service.toUpperCase()}_TIMEOUT` });
    }
    throw new UpstreamServerError(service, `${service} request failed (network)`, { code: `${service.toUpperCase()}_NETWORK` });
  }
}

/** Like httpRequest but a non-2xx status becomes the matching error class (401/403 refused, 404 not found, 429 and 5xx temporary). */
export async function httpOk(f: typeof fetch, service: Service, req: HttpRequest): Promise<HttpReply> {
  const r = await httpRequest(f, service, req);
  if (r.status >= 200 && r.status < 300) return r;
  throw errorFromHttpStatus(service, r.status);
}
