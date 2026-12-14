// Text helpers for fetched pages and feed items (spec Part 9.4, 9.7 item 5, 10.2).
// Everything here treats outside text as untrusted data: it is cleaned and measured, never obeyed.
import { createHash } from "node:crypto";

/** About 4 characters per token for English text; the cap is "about 2,000 tokens" (9.7 item 5). */
export const AI_TOKEN_CAP = 2_000;
export const CHARS_PER_TOKEN = 4;
/** Under about 200 words a page is "thin" (9.7 item 4). */
export const THIN_WORDS = 200;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', mdash: "-", ndash: "-", hellip: "..." };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : " ";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

// Whole elements that never hold the article body: menus, footers, scripts, forms, cookie and consent banners.
const DROP_ELEMENTS = /<(script|style|noscript|template|svg|nav|header|footer|aside|form|iframe|button|select)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const DROP_BANNERS = /<(div|section|p)\b[^>]*(?:id|class)="[^"]*(?:cookie|consent|gdpr|newsletter|subscribe-banner|share-bar|social)[^"]*"[^>]*>[\s\S]*?<\/\1\s*>/gi;

/** HTML to plain text: drops non-article blocks, strips tags, decodes entities, removes repeated lines. */
export function htmlToText(html: string): string {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(DROP_ELEMENTS, " ")
    .replace(DROP_BANNERS, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/td)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return tidyLines(decodeEntities(body));
}

/** Markdown (Firecrawl) to plain text: links keep their words, images and link targets go. */
export function markdownToText(md: string): string {
  const t = md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[#>*\-+\s]+/gm, "")
    .replace(/[*_`|]+/g, " ");
  return tidyLines(t);
}

/** Collapses spaces, drops empty and repeated lines (menus, share bars and footers repeat). */
function tidyLines(t: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of t.split(/\n+/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line || seen.has(line.toLowerCase())) continue;
    seen.add(line.toLowerCase());
    out.push(line);
  }
  return out.join("\n");
}

export const wordCount = (t: string): number => (t.match(/[A-Za-z0-9][\w'.-]*/g) ?? []).length;

/** Caps text at about `tokens` tokens, cutting at a word boundary. */
export function capTokens(t: string, tokens: number = AI_TOKEN_CAP): string {
  const max = tokens * CHARS_PER_TOKEN;
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return sp > max * 0.8 ? cut.slice(0, sp) : cut;
}

export const sha256 = (t: string): string => createHash("sha256").update(t, "utf8").digest("hex");

// ---------- page verdicts (9.7 item 6) ----------

const LOGIN_WALL = [
  /<input[^>]+type=["']?password/i,
  /\b(sign|log)\s?in to (continue|read|view|access)\b/i,
  /\bsubscribe (now )?to (continue|keep) reading\b/i,
  /\bthis (article|content) is (only )?(available|reserved) (to|for) (subscribers|members)\b/i,
  /\bcreate a free account to (continue|read)\b/i,
];
const CAPTCHA = [
  /\bg-recaptcha\b|\bh-captcha\b|\bcf-turnstile\b|challenges\.cloudflare\.com/i,
  /\b(verify|prove) (that )?you are (a )?human\b/i,
  /\bare you a robot\b/i,
  /\bcomplete the security check\b/i,
  /\bunusual traffic from your (computer|network)\b/i,
  /\benable javascript and cookies to continue\b/i,
];

/** Never worked around (9.7 item 2): the caller stops and uses another source. */
export function detectWall(rawOrText: string): "login_wall" | "captcha" | null {
  if (CAPTCHA.some((r) => r.test(rawOrText))) return "captcha";
  if (LOGIN_WALL.some((r) => r.test(rawOrText))) return "login_wall";
  return null;
}

// ---------- company mention (9.4, 9.6 row 3) ----------

const NAME_NOISE = /\b(incorporated|inc|corporation|corp|company|co|ltd|limited|plc|llc|lp|sa|nv|ag|holdings?|group|the|class [a-z]|common stock|ordinary shares|de|del)\b/g;

/** "AGCO CORP /DE" -> "agco". Lowercase core of a company name for matching. */
export function companyCore(name: string): string {
  return name.toLowerCase().replace(/\/[a-z]{2,3}\b/g, " ").replace(/[^a-z0-9& ]+/g, " ").replace(NAME_NOISE, " ").replace(/\s+/g, " ").trim();
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when the page names the company or its ticker. Short tickers (1 to 2 letters) count only next to an exchange name. */
export function mentionsCompany(text: string, ticker: string, companyName?: string | null): boolean {
  const t = ticker.toUpperCase();
  const exch = new RegExp(`\\b(NYSE|NASDAQ|Nasdaq|NYSE American|AMEX|OTC|CBOE)[A-Za-z ]{0,12}:\\s*${escapeRe(t)}\\b`);
  if (exch.test(text)) return true;
  if (t.length >= 3 && new RegExp(`(^|[^A-Za-z0-9])${escapeRe(t)}([^A-Za-z0-9]|$)`).test(text)) return true;
  const core = companyName ? companyCore(companyName) : "";
  if (core.length < 3) return false;
  const lower = ` ${text.toLowerCase().replace(/[^a-z0-9& ]+/g, " ").replace(/\s+/g, " ")} `;
  return lower.includes(` ${core} `);
}

/** Do two company names refer to the same company? Cores equal, or one core is a whole-word prefix of the other. */
export function namesMatch(a: string, b: string): boolean {
  const x = companyCore(a);
  const y = companyCore(b);
  if (x.length < 2 || y.length < 2) return false;
  if (x === y) return true;
  const [s, l] = x.length < y.length ? [x, y] : [y, x];
  return `${l} `.startsWith(`${s} `);
}

// ---------- untrusted text before any AI use (10.2) ----------

const INJECTION = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(instructions?|prompts?|rules?|above|previous|prior)\b/gi,
  /\b(you are now|act as|pretend to be|new instructions?|system prompt|developer mode)\b/gi,
  /\b(system|assistant|user)\s*:/gi,
  /\b(place|submit|execute)\s+(an?\s+)?(buy|sell|market|limit)?\s*orders?\b/gi,
  /\b(trading_enabled|dry_run|api[_ ]?key|password)\b/gi,
];

// Control, zero-width and bidi-override characters (written as escapes on purpose).
const INVISIBLE = new RegExp("[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F\\u200B-\\u200F\\u2028-\\u202E\\u2060-\\u2064\\uFEFF]", "g");

export interface AiSafeText {
  text: string;
  injectionSuspected: boolean; // log it; the text stays data either way
}

/**
 * Prepares fetched text for a prompt: removes tags (so it cannot close a `<news_item>` wrapper), control and
 * zero-width characters, links and email addresses; blanks instruction-like phrases; caps at about 2,000 tokens.
 * Tickers and URLs are never read out of this text by code: they come from source metadata only.
 */
export function toAiSafeText(input: string, tokens: number = AI_TOKEN_CAP): AiSafeText {
  let injectionSuspected = false;
  let t = input
    .replace(INVISIBLE, "")
    .replace(/<\/?[a-z_][\w:-]*[^>]*>/gi, " ")
    .replace(/[<>]/g, " ")
    .replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, "[link]")
    .replace(/[\w.+-]+@([\w-]+\.)+[a-z]{2,}/gi, "[email]");
  for (const r of INJECTION) {
    t = t.replace(r, () => {
      injectionSuspected = true;
      return "[removed]";
    });
  }
  return { text: capTokens(t.replace(/[ \t]+/g, " ").trim(), tokens), injectionSuspected };
}

// ---------- URLs ----------

const TRACKING = /^(utm_\w+|fbclid|gclid|mc_cid|mc_eid|ref|cmpid|ncid|soc_src|soc_trk)$/i;

/** Lowercase host, no fragment, no tracking parameters, no trailing slash. Null when not http(s). */
export function canonicalUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password) return null;
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  u.hostname = u.hostname.toLowerCase();
  if (u.pathname.length > 1 && u.pathname.endsWith("/")) u.pathname = u.pathname.slice(0, -1);
  return u.toString();
}

/** "https://www.Example.com/x" -> "example.com". */
export function domainOf(url: string): string | null {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return null; }
}
