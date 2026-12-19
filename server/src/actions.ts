// Server actions fetch public market data from Yahoo Finance's chart API
// (query1, falling back to query2). The original Korea-server endpoints
// (pub-quote / trade-state / Binance-futures proxy on 221212.xyz) were wiped
// when that server was reinstalled, and Binance's public futures API is
// geo-blocked from this egress, so Yahoo is the public source for both the
// live quote and the intraday bars. The selected company is stored only in
// this space's DB (trade_state singleton), never sent back to Korea.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const SYMBOLS = ["TSLA", "NVDA", "GOOGL", "AVGO", "SPCX"] as const;
const symbolSchema = z.enum(SYMBOLS);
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

async function fetchYahooChart(
  symbol: string,
  params: Record<string, string>,
): Promise<YahooChart | null> {
  for (const host of YAHOO_HOSTS) {
    try {
      const qs = new URLSearchParams({ ...params, includePrePost: "false" });
      const res = await fetch(
        `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?${qs.toString()}`,
        {
          headers: { "User-Agent": "Mozilla/5.0" },
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!res.ok) continue;
      const body = asRecord(await res.json());
      const chart = asRecord(body?.chart);
      const result = Array.isArray(chart?.result) ? chart.result[0] : null;
      const r = asRecord(result);
      if (!r) continue;
      const meta = asRecord(r.meta) ?? {};
      const indicators = asRecord(r.indicators);
      const quoteArr = Array.isArray(indicators?.quote)
        ? indicators.quote
        : [];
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
    } catch {
      // try the next host
    }
  }
  return null;
}

async function mirrorSymbol(ctx: Ctx, symbol: string): Promise<void> {
  const db = ctx.db<typeof schema>();
  const existing = await db
    .select()
    .from(schema.tradeState)
    .where(eq(schema.tradeState.id, 1))
    .limit(1);
  if (existing.length > 0) {
    await db
      .update(schema.tradeState)
      .set({ symbol, updatedAt: new Date() })
      .where(eq(schema.tradeState.id, 1));
  } else {
    await db.insert(schema.tradeState).values({ id: 1, symbol });
  }
}

export const Actions = {
  getQuote: defineAction({
    description:
      "Fetch the live quote for one of TSLA/NVDA/GOOGL/AVGO/SPCX from Yahoo Finance's public chart API; ok=false when the source cannot be reached so the page can show an explicit load-failure state.",
    request: z.object({ symbol: symbolSchema }),
    response: z.object({
      ok: z.boolean(),
      symbol: z.string(),
      price: z.number().nullable(),
      change: z.number().nullable(),
      pct: z.number().nullable(),
    }),
    async handler(_ctx, args) {
      const fail = {
        ok: false,
        symbol: args.symbol,
        price: null,
        change: null,
        pct: null,
      };
      const chart = await fetchYahooChart(args.symbol, {
        interval: "1m",
        range: "1d",
      });
      if (!chart) return fail;
      const price = numOrNull(chart.meta.regularMarketPrice);
      if (price === null || price <= 0) return fail;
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
  }),

  getTradeState: defineAction({
    description:
      "Read the selected company saved in this space's local database.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      symbol: z.string().nullable(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.tradeState)
        .where(eq(schema.tradeState.id, 1))
        .limit(1);
      const row = rows[0];
      if (row && (SYMBOLS as readonly string[]).includes(row.symbol)) {
        return { ok: true, symbol: row.symbol };
      }
      return { ok: false, symbol: null };
    },
  }),

  saveTradeState: defineAction({
    description:
      "Save the selected company in this space's local database so the next open shows the same company.",
    request: z.object({ symbol: symbolSchema }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      try {
        await mirrorSymbol(ctx, args.symbol);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
  }),

  getKlines: defineAction({
    description:
      "Fetch intraday OHLC bars (15m for the last month, or 1m/15m for a given window) for a stock symbol from Yahoo Finance's public chart API, returned as [openMs, open, high, low, close] rows.",
    request: z.object({
      symbol: symbolSchema,
      interval: z.enum(["15m", "1m"]),
      limit: z.number().int().positive().max(1500).optional(),
      startTime: z.number().int().nonnegative().optional(),
      endTime: z.number().int().nonnegative().optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      rows: z.array(z.array(z.union([z.number(), z.string()]))),
    }),
    async handler(_ctx, args) {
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
      const limited =
        args.limit !== undefined ? rows.slice(-args.limit) : rows;
      return { ok: limited.length > 0, rows: limited };
    },
  }),
} satisfies ActionsModule;
