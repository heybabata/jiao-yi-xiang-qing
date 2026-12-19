# Data Plan

## Context provenance
- `https://221212.xyz/trade.html 把我韩国服务器上的股票模拟 源代码按照1:1完整创建一个空间` (verbatim build request; the page at that URL is the sole source of truth for layout, copy, defaults, formulas, and API endpoints)
- Reference screenshots captured with `web_artifacts.view_reference` on https://221212.xyz/trade.html (2 screens) confirm DOM order: topbar 交易详情 → company+logo → live price/change/flags → fillbar → detail rows → foot → dashed 编辑面板.

## Tested sources
### Original page source https://221212.xyz/trade.html
**Used by**: entire client (layout/CSS/copy/defaults/formulas ported 1:1)
**Test command**: `curl -sL -D /tmp/trade-headers.txt 'https://221212.xyz/trade.html' -o /tmp/trade.html; wc -c /tmp/trade.html; sha256sum /tmp/trade.html`
**Sample output**: HTTP 200, 108112 bytes, sha256 cc36b0a5b283f924111e15b2dc8318106e42d876a6da44c440b68097214a1602, Last-Modified Fri, 13 Nov 2026. Single-file HTML, 659 lines; 5 embedded base64 PNGs (Tesla logo crop 168x140, US flag 100x50, green check 109x108, GFIS 115x40, SPCX X logo 1000x1000) extracted byte-for-byte into client assets.
**Processing**: Port CSS verbatim (scoped class names unchanged), same copy/defaults: account U11865276, exchange IBKRATS (menu IBKRATS/BYX/DARK), companies TSLA/NVDA/GOOGL/AVGO/SPCX with exact display names, IBKR Tiered commission defaults (rate 0.0035, min 0.35, cap 1%, clearing 0.0002, exfee 0.000028725, TAF 0.000166, SEC 0, BYX addRate 0.0000115667), ID/code generators, contenteditable fields. Only forced adaptation: original `prompt()` for manual live-price entry does not work in the sandboxed iframe, replaced by an in-page inline editor with identical semantics (empty/恢复实时 clears manual mode; refresh button also restores live).

### Korea server quote API (same origin as source)
**Used by**: server action `getQuote` (client polls every 30s exactly as original `setInterval(fetchQuote, 30000)`; browser-direct fetch would hit CORS, so the action proxies server-side, same pattern as the earlier lending-calculator space)
**Test command**: `curl -sL 'https://221212.xyz/api/btc-groups/pub-quote?symbol=TSLA'` (also NVDA, SPCX) and `curl -sL 'https://221212.xyz/tsla.json'`
**Sample output**: TSLA `{"ok":true,"symbol":"TSLA","price":364.7,"change":-3.42,"pct":-0.929,"prevClose":368.12}`; NVDA 129.86 (-1.01, -0.7718%); SPCX 135.125 (+6.925, +5.4017%); tsla.json same TSLA fields plus open/high/low/t.
**Processing**: Preserve original logic: applyQuote ignores mismatched symbol, formats price 2dp, sign/class for change, liveNote timestamp; price auto-fills only when priceAuto and current price not >0; on pub-quote failure TSLA falls back to /tsla.json, other symbols show 原文案「实时股价暂时拉不到，可点击大字手动填写」. Action returns ok:false instead of throwing so client fallback logic runs unchanged.

### Korea server trade-state API (selected-company persistence)
**Used by**: server actions `getTradeState` / `saveTradeState`
**Test command**: `curl -sL 'https://221212.xyz/api/btc-groups/trade-state'`
**Sample output**: `{"ok":true,"symbol":"TSLA"}`
**Processing**: 1:1 semantics: on load GET (one retry after 800ms as original), fall back to localStorage `trade_symbol`, then TSLA; on company change PUT {symbol} so next open (here or on the original page) shows the same company, plus localStorage mirror. Added robustness only: space DB `trade_state` singleton mirrors the symbol as an extra fallback if the Korea server is unreachable; it never overrides a successful server read.

### Korea server Binance-futures proxy (klines / aggTrades)
**Used by**: server actions `getKlines` / `getAggTrades`, feeding the two original price menus
**Test command**: `curl -sL 'https://221212.xyz/api/fapi/klines?symbol=TSLAUSDT&interval=15m&limit=3'` and `curl -sL 'https://221212.xyz/api/fapi/aggTrades?symbol=TSLAUSDT&limit=2'`
**Sample output**: klines rows `[1796811300000,"357.38000","358.09000","357.26000","357.61000",...]`; aggTrades `[{"a":30424420,"p":"357.78000","q":"1.81","T":1796813123532,"m":false},...]`
**Processing**: Port original algorithms unchanged: (1) click price → 15m klines limit 1500, keep only America/New_York 9:30-16:00 weekdays, group by ET day, last 7 trading days' intraday low, refine time with 1m klines; (2) manual price + Enter/change → find last 15m bar per day (last 7 trading days) containing the price, 1m klines for the minute, aggTrades paging (max 6 pages of 1000) for exact second, minute-only fallback with 「·仅到分钟」 when aggTrades errors (Binance keeps ~2 days). Symbol mapping BRK.B→BRKB retained though unused by the 5 companies. Actions validate symbol/interval/limit and pass through raw rows (or an error marker) so client logic is identical.

### Company logos for NVDA/GOOGL/AVGO via pub-logo
**Used by**: build-time assets in client/src/assets (runtime renders owned bytes, not remote URLs)
**Test command**: `curl -sL 'https://221212.xyz/api/btc-groups/pub-logo?symbol=NVDA'` (also GOOGL/AVGO/TSLA/SPCX), then downloaded each returned logo URL and ran `file`
**Sample output**: NVDA → https://static2.finnhub.io/file/publicdatany/finnhubimage/stock_logo/942959144056.png (PNG 1000x1000, 61706 B); GOOGL → .../GOOG.png (1000x1000, 25810 B); AVGO → .../AVGO.png (1000x1000, 29336 B). TSLA/SPCX keep their embedded originals exactly as the source does (source intercepts SPCX because Parqet returns another company's logo).
**Processing**: Bundle the three downloaded PNGs as assets; logo switching is then instant and identical visually. The source's Parqet fallback chain is unnecessary once the verified logos are owned.

## Long-term data behavior
- **Refresh policy**: Quote polls every 30s while open (original cadence), manual-price mode pauses polling, 立即刷新股价 button forces a fetch and clears manual mode. No cron/schedule: data is live-at-open from the Korea server, nothing to pre-refresh.
- **Growth**: No user records accumulate; only the singleton selected symbol mirrors in DB. IDs/codes regenerate per open exactly as original.
- **Ordering**: Fixed original order everywhere (companies, rows, menus newest day first).
- **Time semantics**: Fill time defaults to viewer-local now formatted `Mon D HH:MM:SS` (original nowStr); historical menu times formatted from epoch ms in viewer-local time (original fmtHistTime); trading-session filtering in America/New_York (original etParts). No date is invented.

## Rejected approaches
- **Tried**: Browser-direct fetch to 221212.xyz APIs from the client.
  **Why rejected**: Those endpoints serve no CORS headers for cross-origin browser reads (same issue the lending space hit with rate.json); server-action proxy keeps the exact same upstream data and logic.
- **Tried**: Embedding the original HTML in an iframe/srcDoc.
  **Why rejected**: prompt() is dead in the sandbox, relative API paths would break, and audit/probe cannot drive it; a faithful React port keeps every behavior testable.
- **Tried**: Storing selected company only in space DB.
  **Why rejected**: Original saves to the Korea server so the choice persists across devices and matches the original page; DB-only would silently diverge. DB is kept as fallback mirror only.

## Update 2026-12-09 — Korea server reinstalled, switched to public source
The Korea server (168.107.28.24) was wiped/reinstalled 2026-12-09; all
221212.xyz endpoints above (pub-quote, tsla.json, trade-state, fapi proxy)
are gone, which left the page showing `---.--` / 加载中 forever. Per the
user's fix request, market data now comes from a public source and the
selected company is stored only in this space's DB.

### Yahoo Finance chart API (public)
**Used by**: server actions `getQuote` / `getKlines` (query1 host, query2 fallback)
**Test command**: `curl -s -A "Mozilla/5.0" "https://query1.finance.yahoo.com/v8/finance/chart/TSLA?interval=1m&range=1d"` (repeated for NVDA/GOOGL/AVGO/SPCX), plus `interval=15m&range=1mo&includePrePost=false` and `interval=1m&period1=…&period2=…` window queries
**Sample output**: all five symbols return meta with `regularMarketPrice` and `previousClose` (e.g. TSLA 358.595, prevClose 364.7; SPCX 133.439, prevClose ~135.125); 15m/1mo = 537 bars aligned to ET session (09:30–15:45 starts); 1m window queries work at least 20 days back (30 days → HTTP 422), covering the last 7 trading days. Trailing current bar may carry null OHLC and is filtered server-side.
**Processing**: quote price = `regularMarketPrice`, change/pct computed vs `previousClose`; klines mapped to the same `[openMs, open, high, low, close]` rows the client algorithms already consumed (15m last month → ET 9:30–16:00 weekday filter → last 7 trading days; 1m window refines low/price-appearance time to the minute). No per-trade feed exists in this source, so the old Binance aggTrades exact-second lookup was removed and the UI now says 精确到分钟. Quote still polls every 30s; on failure the page shows 加载失败 / 无法获取实时股价 explicitly (keeping the last good price, labeled as such, if one was already shown) instead of `---.--`.
**Rejected**: Binance public futures API (`fapi.binance.com/fapi/v1/klines|aggTrades`) — tested 2026-12-09, returns "Service unavailable from a restricted location" for all five symbols from this egress.

### Selected company storage
**Used by**: server actions `getTradeState` / `saveTradeState`
**Processing**: space-local DB `trade_state` singleton only (existing row preserved); nothing is read from or written to the Korea server. Client localStorage `trade_symbol` remains a fallback if the action fails.
