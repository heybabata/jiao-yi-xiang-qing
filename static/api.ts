// Browser data layer for the GitHub Pages static build.
//
// Same interface and return shapes as the space's server actions
// (server/src/actions.ts), but everything runs in the browser:
// - Primary source: same-origin JSON under ./data/ (quote-<SYM>.json,
//   klines15-<SYM>.json, klines1-<SYM>.json), refreshed every 5 minutes
//   by GitHub Actions (scripts/fetch-quotes.py). Anyone who can open the
//   github.io page can read these, even on networks where Yahoo and the
//   public CORS relays are unreachable.
// - If the same-origin quote is stale (>20 min) or missing, getQuote /
//   getKlines fall back to fetching Yahoo Finance's public chart API
//   directly (query1, then query2), then public CORS relays in order:
//   api.allorigins.win, then corsproxy.io. Only the public Yahoo chart
//   URL is ever relayed — no user data leaves the page. If that chain
//   also fails, a stale same-origin quote is still returned (old data
//   beats no data).
// - getTradeState / saveTradeState use localStorage (key "trade_symbol"),
//   the same key App.tsx already uses as its fallback.

const SYMBOLS = ["TSLA", "NVDA", "GOOGL", "AVGO", "SPCX"] as const;
export type Symbol = (typeof SYMBOLS)[number];

const YAHOO_HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

interface YahooChart {
  meta: Record<string, unknown>;
  timestamp: (number | null)[];
  open: (number | null)[];
  high: (number | null)[];
  low: (number | null)[];
  close: (number | null)[];
}

function parseChart(body: unknown): YahooChart | null {
  const chart = asRecord(asRecord(body)?.chart);
  const result = Array.isArray(chart?.result) ? chart.result[0] : null;
  const r = asRecord(result);
  if (!r) return null;
  const meta = asRecord(r.meta) ?? {};
  const indicators = asRecord(r.indicators);
  const quoteArr = Array.isArray(indicators?.quote) ? indicators.quote : [];
  const quote = asRecord(quoteArr[0]) ?? {};
  const col = (v: unknown): (number | null)[] =>
    Array.isArray(v) ? v.map((x) => numOrNull(x)) : [];
  return {
    meta,
    timestamp: col(r.timestamp),
    open: col(quote.open),
    high: col(quote.high),
    low: col(quote.low),
    close: col(quote.close),
  };
}

async function fetchJson(url: string): Promise<unknown | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchYahooChart(
  symbol: string,
  params: Record<string, string>,
): Promise<YahooChart | null> {
  const qs = new URLSearchParams({ ...params, includePrePost: "false" });
  const urls = YAHOO_HOSTS.map(
    (host) =>
      `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?${qs.toString()}`,
  );
  // Direct first (query1, then query2), then public CORS relays.
  const candidates = [
    ...urls,
    `https://api.allorigins.win/raw?url=${encodeURIComponent(urls[0]!)}`,
    `https://corsproxy.io/?url=${encodeURIComponent(urls[0]!)}`,
  ];
  for (const url of candidates) {
    const chart = parseChart(await fetchJson(url));
    if (chart) return chart;
  }
  return null;
}

export interface QuoteResult {
  ok: boolean;
  symbol: string;
  price: number | null;
  change: number | null;
  pct: number | null;
}

export interface KlinesResult {
  ok: boolean;
  rows: (number | string)[][];
}

// Same-origin data files published by GitHub Actions (docs/data/).
const QUOTE_MAX_AGE_MS = 20 * 60 * 1000;

interface SameOriginQuote extends QuoteResult {
  fetchedAt?: string;
}

async function fetchSameOrigin(path: string): Promise<unknown | null> {
  try {
    const res = await fetch(path, {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchSameOriginQuote(
  symbol: Symbol,
): Promise<SameOriginQuote | null> {
  const body = asRecord(await fetchSameOrigin(`./data/quote-${symbol}.json`));
  if (!body || body.ok !== true) return null;
  const price = numOrNull(body.price);
  if (price === null || price <= 0) return null;
  return {
    ok: true,
    symbol,
    price,
    change: numOrNull(body.change),
    pct: numOrNull(body.pct),
    fetchedAt: typeof body.fetchedAt === "string" ? body.fetchedAt : undefined,
  };
}

function isFresh(fetchedAt: string | undefined): boolean {
  if (!fetchedAt) return false;
  const t = Date.parse(fetchedAt);
  return Number.isFinite(t) && Date.now() - t <= QUOTE_MAX_AGE_MS;
}

async function fetchSameOriginKlines(
  symbol: Symbol,
  interval: "15m" | "1m",
): Promise<(number | string)[][] | null> {
  const file = interval === "15m" ? "klines15" : "klines1";
  const body = asRecord(
    await fetchSameOrigin(`./data/${file}-${symbol}.json`),
  );
  if (!body || body.ok !== true || !Array.isArray(body.rows)) return null;
  const rows = body.rows.filter(
    (r): r is (number | string)[] => Array.isArray(r) && r.length >= 5,
  );
  return rows.length > 0 ? rows : null;
}

export const api = {
  async getQuote(args: { symbol: Symbol }): Promise<QuoteResult> {
    const fail: QuoteResult = {
      ok: false,
      symbol: args.symbol,
      price: null,
      change: null,
      pct: null,
    };
    // Same-origin JSON first; use it directly while it is fresh.
    const sameOrigin = await fetchSameOriginQuote(args.symbol);
    if (sameOrigin && isFresh(sameOrigin.fetchedAt)) {
      const { fetchedAt: _fetchedAt, ...quote } = sameOrigin;
      return quote;
    }
    const chart = await fetchYahooChart(args.symbol, {
      interval: "1m",
      range: "1d",
    });
    if (!chart) {
      // Direct/relay chain failed: stale same-origin data beats nothing.
      if (sameOrigin) {
        const { fetchedAt: _fetchedAt, ...quote } = sameOrigin;
        return quote;
      }
      return fail;
    }
    const price = numOrNull(chart.meta.regularMarketPrice);
    if (price === null || price <= 0) {
      if (sameOrigin) {
        const { fetchedAt: _fetchedAt, ...quote } = sameOrigin;
        return quote;
      }
      return fail;
    }
    const prevClose = numOrNull(chart.meta.previousClose);
    let change: number | null = null;
    let pct: number | null = null;
    if (prevClose !== null && prevClose > 0) {
      change = price - prevClose;
      pct = (change / prevClose) * 100;
    } else {
      pct = numOrNull(chart.meta.regularMarketChangePercent);
    }
    return { ok: true, symbol: args.symbol, price, change, pct };
  },

  async getTradeState(
    _args: Record<string, never>,
  ): Promise<{ ok: boolean; symbol: string | null }> {
    try {
      const s = localStorage.getItem("trade_symbol");
      if (s && (SYMBOLS as readonly string[]).includes(s)) {
        return { ok: true, symbol: s };
      }
    } catch {
      // localStorage unavailable
    }
    return { ok: false, symbol: null };
  },

  async saveTradeState(args: { symbol: Symbol }): Promise<{ ok: boolean }> {
    try {
      localStorage.setItem("trade_symbol", args.symbol);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  },

  async getKlines(args: {
    symbol: Symbol;
    interval: "15m" | "1m";
    limit?: number;
    startTime?: number;
    endTime?: number;
  }): Promise<KlinesResult> {
    // Same-origin JSON first; filter the full series locally the way the
    // Yahoo period1/period2 window + limit would have.
    const sameOriginRows = await fetchSameOriginKlines(
      args.symbol,
      args.interval,
    );
    if (sameOriginRows) {
      let rows = sameOriginRows;
      if (args.startTime !== undefined && args.endTime !== undefined) {
        rows = rows.filter((r) => {
          const openMs = Number(r[0]);
          return openMs >= args.startTime! && openMs <= args.endTime!;
        });
      }
      const limited =
        args.limit !== undefined ? rows.slice(-args.limit) : rows;
      if (limited.length > 0) return { ok: true, rows: limited };
      // Window not covered by the same-origin file: fall through to the
      // direct/relay chain below.
    }
    const params: Record<string, string> = { interval: args.interval };
    if (args.startTime !== undefined && args.endTime !== undefined) {
      params.period1 = String(Math.floor(args.startTime / 1000));
      params.period2 = String(Math.ceil(args.endTime / 1000));
    } else {
      // A month of 15m bars comfortably covers the last 7 trading days.
      params.range = "1mo";
    }
    const chart = await fetchYahooChart(args.symbol, params);
    if (!chart) return { ok: false, rows: [] };
    const rows: (number | string)[][] = [];
    const stepSec = args.interval === "15m" ? 900 : 60;
    for (let i = 0; i < chart.timestamp.length; i++) {
      const ts = chart.timestamp[i];
      const o = chart.open[i];
      const h = chart.high[i];
      const l = chart.low[i];
      const c = chart.close[i];
      if (
        ts === null || ts === undefined ||
        // Yahoo appends a trailing "current price" pseudo-bar whose
        // timestamp is not aligned to the interval; drop it.
        ts % stepSec !== 0 ||
        o === null || o === undefined ||
        h === null || h === undefined ||
        l === null || l === undefined ||
        c === null || c === undefined
      ) {
        continue;
      }
      rows.push([ts * 1000, String(o), String(h), String(l), String(c)]);
    }
    const limited = args.limit !== undefined ? rows.slice(-args.limit) : rows;
    return { ok: limited.length > 0, rows: limited };
  },
};
