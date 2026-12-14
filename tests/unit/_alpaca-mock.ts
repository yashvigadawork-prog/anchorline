// Written by backend, to be reviewed. A recording fetch mock and sample replies shaped like the Alpaca reference examples.
import { createFakeClock } from "@/lib/market/clock";
import { AlpacaBroker } from "@/lib/broker/alpaca";

export const FAKE_KEY_ID = "PKTESTKEYID0123456789";
export const FAKE_SECRET = "fakeSecretValue0123456789abcdefABCDEF";
export const ENV = {
  ALPACA_BASE_URL: "https://paper-api.alpaca.markets",
  ALPACA_DATA_URL: "https://data.alpaca.markets",
  ALPACA_KEY_ID: FAKE_KEY_ID,
  ALPACA_SECRET_KEY: FAKE_SECRET,
};

export interface Call { method: string; url: URL; body: unknown; headers: Headers }
export type Handler = (call: Call, init: RequestInit) => Response | Promise<Response>;

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
/** Never answers; ends only when the adapter aborts the request. */
export const hang = (init: RequestInit) =>
  new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));

export function mockFetch(handler: Handler) {
  const calls: Call[] = [];
  const fn = (async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const call: Call = { method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : undefined, headers: new Headers(init.headers) };
    calls.push(call);
    return handler(call, init);
  }) as unknown as typeof fetch;
  return { fetch: fn, calls };
}

export function makeBroker(handler: Handler, extra: { timeoutMs?: number; env?: Record<string, string> } = {}) {
  const clock = createFakeClock(new Date("2026-12-14T15:00:00Z"));
  const m = mockFetch(handler);
  const broker = new AlpacaBroker({ clock, fetch: m.fetch, env: extra.env ?? ENV, timeoutMs: extra.timeoutMs ?? 50 });
  return { broker, clock, ...m };
}

export const ORDER = {
  id: "61e69015-8549-4bfd-b9c3-01e75843f47d", client_order_id: "ANCH-T7-B", symbol: "AAPL", side: "buy", type: "market",
  time_in_force: "day", qty: "10", filled_qty: "0", filled_avg_price: null, stop_price: null, status: "accepted",
  submitted_at: "2026-12-14T15:00:00.123Z", filled_at: null,
};
export const ACCOUNT = {
  id: "904837e3-3b76-47ec-b432-046db621571b", status: "ACTIVE", cash: "100000", equity: "100000", buying_power: "400000",
  trading_blocked: false, account_blocked: false, trade_suspended_by_user: false,
};
