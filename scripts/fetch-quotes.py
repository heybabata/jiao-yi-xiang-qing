#!/usr/bin/env python3
"""Fetch Yahoo Finance chart data server-side and write same-origin JSON
files under docs/data/ for the GitHub Pages static build.

Run by .github/workflows/update-quotes.yml every 5 minutes (and manually
via workflow_dispatch). The page reads these JSON files from its own
origin, so it works on networks where the browser cannot reach Yahoo or
public CORS relays directly.

Calculation/filtering mirrors server/src/actions.ts (getQuote/getKlines).
Standard library only.

Per-symbol failures keep the previous file (if any) and are reported;
the script exits non-zero only if every fetch failed.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

SYMBOLS = ["TSLA", "NVDA", "GOOGL", "AVGO", "SPCX"]
YAHOO_HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)
TIMEOUT = 15
RETRIES = 2  # extra attempts per URL

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(REPO_ROOT, "docs", "data")


def fetch_json(url):
    """GET url and parse JSON; retry on transient errors. None on failure."""
    last_err = None
    for attempt in range(RETRIES + 1):
        try:
            req = urllib.request.Request(
                url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}
            )
            with urllib.request.urlopen(req, timeout=TIMEOUT) as res:
                if res.status != 200:
                    raise urllib.error.HTTPError(url, res.status, "non-200", None, None)
                return json.loads(res.read().decode("utf-8"))
        except Exception as err:  # noqa: BLE001 - report and fall through
            last_err = err
            if attempt < RETRIES:
                time.sleep(2 * (attempt + 1))
    print(f"  fetch failed: {url.split('?')[0]} -> {last_err}", file=sys.stderr)
    return None


def parse_chart(body):
    """Mirror parseChart/fetchYahooChart in server/src/actions.ts."""
    if not isinstance(body, dict):
        return None
    chart = body.get("chart")
    if not isinstance(chart, dict):
        return None
    result = chart.get("result")
    if not isinstance(result, list) or not result:
        return None
    r = result[0]
    if not isinstance(r, dict):
        return None
    meta = r.get("meta") if isinstance(r.get("meta"), dict) else {}
    indicators = r.get("indicators") if isinstance(r.get("indicators"), dict) else {}
    quote_arr = indicators.get("quote")
    quote = quote_arr[0] if isinstance(quote_arr, list) and quote_arr else {}
    if not isinstance(quote, dict):
        quote = {}

    def col(v):
        if not isinstance(v, list):
            return []
        return [x if isinstance(x, (int, float)) and x == x else None for x in v]

    return {
        "meta": meta,
        "timestamp": col(r.get("timestamp")),
        "open": col(quote.get("open")),
        "high": col(quote.get("high")),
        "low": col(quote.get("low")),
        "close": col(quote.get("close")),
    }


def fetch_yahoo_chart(symbol, params):
    qs = urllib.parse.urlencode({**params, "includePrePost": "false"})
    urls = [
        f"https://{host}/v8/finance/chart/{urllib.parse.quote(symbol)}?{qs}"
        for host in YAHOO_HOSTS
    ]
    # Direct first (query1, then query2); allorigins relay only as a last
    # resort (e.g. local runs behind a rate-limited egress). In GitHub
    # Actions the direct fetch is expected to succeed.
    candidates = urls + [
        "https://api.allorigins.win/raw?url=" + urllib.parse.quote(urls[0], safe="")
    ]
    for url in candidates:
        chart = parse_chart(fetch_json(url))
        if chart is not None:
            return chart
    return None


def num_or_none(v):
    return v if isinstance(v, (int, float)) and v == v else None


def build_quote(symbol, fetched_at):
    """Mirror getQuote in server/src/actions.ts."""
    chart = fetch_yahoo_chart(symbol, {"interval": "1m", "range": "1d"})
    if chart is None:
        return None
    price = num_or_none(chart["meta"].get("regularMarketPrice"))
    if price is None or price <= 0:
        return None
    prev_close = num_or_none(chart["meta"].get("previousClose"))
    change = None
    pct = None
    if prev_close is not None and prev_close > 0:
        change = price - prev_close
        pct = (change / prev_close) * 100
    else:
        pct = num_or_none(chart["meta"].get("regularMarketChangePercent"))
    return {
        "ok": True,
        "symbol": symbol,
        "price": price,
        "change": change,
        "pct": pct,
        "fetchedAt": fetched_at,
    }


def build_klines(symbol, interval, range_, fetched_at):
    """Mirror getKlines filtering in server/src/actions.ts."""
    chart = fetch_yahoo_chart(symbol, {"interval": interval, "range": range_})
    if chart is None:
        return None
    step_sec = 900 if interval == "15m" else 60
    rows = []
    for i, ts in enumerate(chart["timestamp"]):
        def at(col):
            return col[i] if i < len(col) else None

        o, h, l, c = at(chart["open"]), at(chart["high"]), at(chart["low"]), at(chart["close"])
        if (
            ts is None
            # Yahoo appends a trailing "current price" pseudo-bar whose
            # timestamp is not aligned to the interval; drop it.
            or int(ts) % step_sec != 0
            or o is None
            or h is None
            or l is None
            or c is None
        ):
            continue
        rows.append([int(ts) * 1000, str(o), str(h), str(l), str(c)])
    if not rows:
        return None
    return {"ok": True, "rows": rows, "fetchedAt": fetched_at}


def write_json(path, payload):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")
    os.replace(tmp, path)


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    fetched_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    jobs = []
    for sym in SYMBOLS:
        jobs.append((f"quote-{sym}.json", lambda s=sym: build_quote(s, fetched_at)))
        jobs.append(
            (f"klines15-{sym}.json", lambda s=sym: build_klines(s, "15m", "1mo", fetched_at))
        )
        jobs.append(
            (f"klines1-{sym}.json", lambda s=sym: build_klines(s, "1m", "5d", fetched_at))
        )

    ok_count = 0
    failures = []
    for filename, build in jobs:
        path = os.path.join(DATA_DIR, filename)
        try:
            payload = build()
        except Exception as err:  # noqa: BLE001 - never crash the whole run
            payload = None
            print(f"{filename}: error {err}", file=sys.stderr)
        if payload is None:
            kept = "kept previous file" if os.path.exists(path) else "no previous file"
            failures.append(filename)
            print(f"{filename}: FAILED ({kept})")
            continue
        write_json(path, payload)
        ok_count += 1
        if filename.startswith("quote-"):
            print(f"{filename}: ok price={payload['price']}")
        else:
            print(f"{filename}: ok rows={len(payload['rows'])}")

    print(f"done: {ok_count}/{len(jobs)} succeeded, fetchedAt={fetched_at}")
    if failures:
        print(f"failed: {', '.join(failures)}", file=sys.stderr)
    # Non-zero only when everything failed (nothing fresh to publish).
    return 0 if ok_count > 0 else 1


if __name__ == "__main__":
    sys.exit(main())
