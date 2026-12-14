// SSRF guard and streamed size cap (security findings S3-M1, S3-L1).
import { describe, expect, it } from "vitest";
import { assertPublicUrl, httpRequest, MAX_BODY_BYTES, type Resolver } from "@/lib/news/http";
import { RefusedError } from "@/lib/safety/errors";

const pub: Resolver = async () => ["93.184.216.34"];
const priv = (ip: string): Resolver => async () => [ip];

describe("assertPublicUrl", () => {
  it.each([
    "http://127.0.0.1/", "http://localhost/", "http://foo.localhost/", "http://10.1.2.3/", "http://172.16.0.1/", "http://172.31.255.1/",
    "http://192.168.1.1/", "http://169.254.169.254/latest", "http://0.0.0.0/", "http://[::1]/", "http://[fc00::1]/", "http://[fd12::1]/",
    "http://[fe80::1]/", "http://2130706433/", "http://0x7f000001/", "http://[::ffff:127.0.0.1]/",
    "http://user:pw@example.com/", "ftp://example.com/", "http://example.com:8080/", "https://example.com:22/",
  ])("blocks %s", async (u) => {
    await expect(assertPublicUrl(u, pub)).rejects.toBeInstanceOf(RefusedError);
  });
  it.each(["127.0.0.1", "10.0.0.5", "192.168.0.9", "169.254.1.1", "::1", "fc00::5", "fe80::2"])("blocks a name that resolves to %s", async (ip) => {
    await expect(assertPublicUrl("https://evil.example.com/", priv(ip))).rejects.toBeInstanceOf(RefusedError);
  });
  it("blocks when any resolved address is private", async () => {
    await expect(assertPublicUrl("https://a.example.com/", async () => ["93.184.216.34", "10.0.0.1"])).rejects.toBeInstanceOf(RefusedError);
  });
  it("allows public http, https and ports 80/443", async () => {
    for (const u of ["http://example.com/", "https://example.com/a?b=1", "https://example.com:443/", "http://example.com:80/", "http://93.184.216.34/"]) {
      await expect(assertPublicUrl(u, pub)).resolves.toBeInstanceOf(URL);
    }
  });
});

const redirectTo = (loc: string) => new Response(null, { status: 302, headers: { location: loc } });
const run = (f: typeof fetch, resolve: Resolver = pub) =>
  httpRequest(f, "fetch", { url: "https://example.com/start", timeoutMs: 5000, redirect: "follow", resolve });

describe("httpRequest guard", () => {
  it("fetches a normal public page", async () => {
    const f = (async () => new Response("<p>hello</p>", { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch;
    const r = await run(f);
    expect(r.status).toBe(200);
    expect(r.text).toBe("<p>hello</p>");
    expect(r.finalUrl).toBe("https://example.com/start");
  });
  it("follows a redirect to another public page", async () => {
    const f = (async (u: RequestInfo | URL) => String(u).endsWith("/start") ? redirectTo("/next") : new Response("ok")) as typeof fetch;
    expect((await run(f)).finalUrl).toBe("https://example.com/next");
  });
  it("blocks a redirect to a private IP and never requests it", async () => {
    const calls: string[] = [];
    const f = (async (u: RequestInfo | URL) => { calls.push(String(u)); return redirectTo("http://169.254.169.254/latest/meta-data"); }) as typeof fetch;
    await expect(run(f)).rejects.toBeInstanceOf(RefusedError);
    expect(calls).toEqual(["https://example.com/start"]);
  });
  it("blocks a redirect to a host that resolves to a private IP", async () => {
    const res: Resolver = async (h) => (h === "internal.example.org" ? ["10.0.0.7"] : ["93.184.216.34"]);
    const f = (async () => redirectTo("https://internal.example.org/")) as typeof fetch;
    await expect(run(f, res)).rejects.toBeInstanceOf(RefusedError);
  });
  it("stops a redirect chain longer than 5", async () => {
    let n = 0;
    const f = (async () => redirectTo(`/r${++n}`)) as typeof fetch;
    await expect(run(f)).rejects.toMatchObject({ code: "FETCH_TOO_MANY_REDIRECTS" });
    expect(n).toBe(6);
  });
  it("allows exactly 5 redirects", async () => {
    let n = 0;
    const f = (async () => (++n <= 5 ? redirectTo(`/r${n}`) : new Response("done"))) as typeof fetch;
    expect((await run(f)).text).toBe("done");
  });
  it("aborts an oversize stream once the cap is passed", async () => {
    let sent = 0, cancelled = false;
    const chunk = new Uint8Array(1_000_000).fill(97);
    const body = new ReadableStream<Uint8Array>({
      pull(c) { sent++; c.enqueue(chunk); },
      cancel() { cancelled = true; },
    });
    const f = (async () => new Response(body, { status: 200 })) as typeof fetch;
    const r = await run(f);
    expect(r.text.length).toBe(MAX_BODY_BYTES);
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(10);
  });
});
