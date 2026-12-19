// Port of the original 股票模拟交易详情页 (trade.html, formerly on the
// user's Korea server). Layout, defaults, commission formula, menu
// algorithms and the 30s refresh cadence follow the source. The Korea
// server was reinstalled and its quote/K-line/trade-state endpoints are
// gone, so market data now comes from a public source (Yahoo Finance via
// server actions), the selected company is stored in this space only, and
// the price-time lookup is precise to the minute (1m bars) instead of the
// old Binance per-trade second. The original prompt() for manual live-price
// entry is an in-page editor with the same semantics.

import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import teslaLogo from "./assets/tesla-logo.png";
import nvdaLogo from "./assets/nvda-logo.png";
import googlLogo from "./assets/googl-logo.png";
import avgoLogo from "./assets/avgo-logo.png";
import spcxLogo from "./assets/spcx-logo.png";
import usFlag from "./assets/us-flag.png";
import checkImg from "./assets/check.png";
import gfisImg from "./assets/gfis.png";

type Symbol = "TSLA" | "NVDA" | "GOOGL" | "AVGO" | "SPCX";
type Side = "buy" | "sell";

interface Company {
  s: Symbol;
  cn: string;
  disp: string;
  logo: string;
}

const COMPANIES: Company[] = [
  { s: "TSLA", cn: "特斯拉", disp: "特斯拉公司-TESLA INC", logo: teslaLogo },
  { s: "NVDA", cn: "英伟达", disp: "英伟达公司-NVIDIA CORP", logo: nvdaLogo },
  { s: "GOOGL", cn: "谷歌", disp: "谷歌公司-ALPHABET INC", logo: googlLogo },
  { s: "AVGO", cn: "博通", disp: "博通公司-BROADCOM INC", logo: avgoLogo },
  {
    s: "SPCX",
    cn: "太空探索技术公司",
    disp: "太空探索技术公司-SPACE EXPLORATION TECHN-CL A",
    logo: spcxLogo,
  },
];

const EXCHANGES = ["IBKRATS", "BYX", "DARK"];

interface DayLow {
  low: number;
  time: number;
  label: string;
}

interface PriceTimeRow {
  label: string;
  time: number;
}

type KlineRow = (number | string)[];

function fmtNet(x: number): string {
  if (!Number.isFinite(x)) return "--";
  return x.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function hex(n: number): string {
  let s = "";
  const c = "0123456789abcdef";
  for (let i = 0; i < n; i++) s += c[Math.floor(Math.random() * 16)];
  return s;
}

function digits(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 10);
  return s;
}

function genIds(): { oid: string; exec: string } {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return {
    oid: `${hex(8)}.${hex(8)}.${hex(8)}.0001`,
    exec: digits(13) + letters[Math.floor(Math.random() * 26)],
  };
}

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function p2(n: number): string {
  return (n < 10 ? "0" : "") + n;
}

function nowStr(): string {
  const d = new Date();
  return `${MONTHS[d.getMonth()]} ${d.getDate()} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

function fmtHistTime(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS[d.getMonth()]} ${d.getDate()} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

function makeEtParts(): (ms: number) => Record<string, string> {
  const etFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour12: false,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  });
  return (ms: number) => {
    const p: Record<string, string> = {};
    etFmt.formatToParts(new Date(ms)).forEach((x) => {
      p[x.type] = x.value;
    });
    return p;
  };
}

const WK_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function Editable(props: {
  value: string;
  onCommit: (v: string) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <span
      key={props.value}
      className={props.className}
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      role="textbox"
      aria-label={props.ariaLabel}
      tabIndex={0}
      onBlur={(e) => props.onCommit(e.currentTarget.textContent ?? "")}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    >
      {props.value}
    </span>
  );
}

export function App() {
  const [symbol, setSymbol] = useState<Symbol>("TSLA");
  const [symName, setSymName] = useState("特斯拉公司-TESLA INC");
  const [hSym, setHSym] = useState("TSLA");
  const [livePrice, setLivePrice] = useState("加载中…");
  const [liveChg, setLiveChg] = useState<{ text: string; cls: string }>({
    text: "加载中…",
    cls: "neg",
  });
  const [liveNote, setLiveNote] = useState("实时股价加载中…");
  const [side, setSide] = useState<Side>("buy");
  const [actionText, setActionText] = useState("买入");
  const [qty, setQty] = useState("1");
  const [price, setPriceState] = useState("0");
  const [exch, setExch] = useState("IBKRATS");
  const [exchMenuOpen, setExchMenuOpen] = useState(false);
  const [timeText, setTimeText] = useState(() => nowStr());
  const [acct, setAcct] = useState("U11865276");
  const [ids, setIds] = useState(() => genIds());
  const [exoid, setExoid] = useState("N/A");
  const [params, setParams] = useState({
    rate: "0.0035",
    min: "0.35",
    cap: "1",
    clear: "0.0002",
    exfee: "0.000028725",
    taf: "0.000166",
    sec: "0",
  });
  const [dayMenu, setDayMenu] = useState<{
    open: boolean;
    loading: boolean;
    days: DayLow[] | null;
    sym: Symbol | null;
  }>({ open: false, loading: false, days: null, sym: null });
  const [priceMenu, setPriceMenu] = useState<{
    open: boolean;
    kind: "loading" | "error" | "rows";
    price: number;
    rows: PriceTimeRow[];
  }>({ open: false, kind: "rows", price: 0, rows: [] });
  const [manualEditor, setManualEditor] = useState<{
    open: boolean;
    value: string;
  }>({ open: false, value: "" });

  const symbolRef = useRef<Symbol>("TSLA");
  const priceRef = useRef("0");
  const manualPriceRef = useRef(false);
  const liveOkRef = useRef(false);
  const priceAutoRef = useRef(true);
  const userEditedPriceRef = useRef(false);
  const priceFromMenuRef = useRef(false);
  const lastLookupKeyRef = useRef<string | null>(null);
  const lookupSeqRef = useRef(0);
  const dayDataRef = useRef<{
    sym: Symbol | null;
    days: DayLow[] | null;
    loading: boolean;
  }>({ sym: null, days: null, loading: false });
  const priceInputRef = useRef<HTMLInputElement | null>(null);
  const priceWrapRef = useRef<HTMLSpanElement | null>(null);
  const exchWrapRef = useRef<HTMLSpanElement | null>(null);
  const startedRef = useRef(false);

  const sideLabel = side === "sell" ? "卖出" : "买入";
  const company = COMPANIES.find((c) => c.s === symbol) ?? COMPANIES[0]!;

  function setPrice(v: string) {
    priceRef.current = v;
    setPriceState(v);
  }

  const { commText, netText } = useMemo(() => {
    const num = (v: string, def: number) => {
      const n = parseFloat(v);
      return Number.isFinite(n) ? n : def;
    };
    const q = parseFloat(qty) || 0;
    const pr = parseFloat(price) || 0;
    const value = q * pr;
    const rate = num(params.rate, 0.0035);
    const minC = num(params.min, 0.35);
    const capPct = num(params.cap, 1);
    const clear = num(params.clear, 0.0002);
    const exfee = num(params.exfee, 0);
    let base = q * rate;
    if (base < minC) base = minC;
    const cap = (value * capPct) / 100;
    if (cap > 0 && base > cap) base = cap;
    let addRate = clear + exfee;
    /* BYX 按 IBKR 实单校准：30股@131.14 实收 0.350347，即每股附加 0.0000115667；其余交易所按面板参数 */
    if (exch.trim() === "BYX") addRate = 0.0000115667;
    let comm = base + q * addRate;
    if (side === "sell") {
      const taf = Math.min(q * num(params.taf, 0.000166), 8.3);
      const sec = value * num(params.sec, 0);
      comm += taf + sec;
    }
    if (q <= 0) comm = 0;
    return {
      commText: comm.toFixed(8).replace(/0+$/, "").replace(/\.$/, ""),
      netText: fmtNet(value),
    };
  }, [qty, price, params, exch, side]);

  const hQty = useMemo(() => {
    const q = parseFloat(qty);
    return Number.isFinite(q)
      ? Math.round(q) === q
        ? String(Math.round(q))
        : String(q)
      : "0";
  }, [qty]);
  const hAvg = useMemo(() => {
    const pr = parseFloat(price);
    return Number.isFinite(pr) ? pr.toFixed(2) : "0.00";
  }, [price]);

  function applyQuote(d: {
    symbol: string;
    price: number | null;
    change: number | null;
    pct: number | null;
  }) {
    if (!d || !(d.price !== null && d.price > 0)) return;
    if (d.symbol && d.symbol !== symbolRef.current) return;
    liveOkRef.current = true;
    setLivePrice(d.price.toFixed(2));
    const chg = d.change;
    const pct = d.pct;
    if (typeof chg === "number" && typeof pct === "number") {
      const sign = chg > 0 ? "+" : "";
      setLiveChg({
        text: `${sign}${chg.toFixed(2)} (${sign}${pct.toFixed(2)}%)`,
        cls: chg < 0 ? "neg" : chg > 0 ? "pos" : "neg",
      });
    }
    setLiveNote(
      `实时股价 · ${symbolRef.current} · 更新于 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`,
    );
    if (priceAutoRef.current && !(parseFloat(priceRef.current) > 0)) {
      setPrice(d.price.toFixed(2));
    }
  }

  function quoteFailed(sym: Symbol) {
    if (sym !== symbolRef.current || manualPriceRef.current) return;
    if (liveOkRef.current) {
      setLiveNote(
        "实时股价加载失败（显示的是上次成功获取的股价），可点「立即刷新股价」重试",
      );
    } else {
      setLivePrice("加载失败");
      setLiveChg({ text: "无法获取实时股价", cls: "neg" });
      setLiveNote(
        "实时股价加载失败，可点击大字手动填写，或点「立即刷新股价」重试",
      );
    }
  }

  function fetchQuote(sym: Symbol) {
    if (manualPriceRef.current) return;
    api
      .getQuote({ symbol: sym })
      .then((d) => {
        if (d && d.ok) {
          applyQuote(d);
          return;
        }
        quoteFailed(sym);
      })
      .catch(() => quoteFailed(sym));
  }
  const fetchQuoteRef = useRef(fetchQuote);
  fetchQuoteRef.current = fetchQuote;

  function saveTradeState(sym: Symbol) {
    try {
      localStorage.setItem("trade_symbol", sym);
    } catch {
      // localStorage may be unavailable; the space-local save still runs
    }
    api.saveTradeState({ symbol: sym }).catch(() => {});
  }

  function resetDayMenu() {
    dayDataRef.current = { sym: null, days: null, loading: false };
    setDayMenu({ open: false, loading: false, days: null, sym: null });
    setPriceMenu((m) => ({ ...m, open: false }));
  }

  function selectCompany(it: Company, skipSave: boolean) {
    symbolRef.current = it.s;
    setSymbol(it.s);
    setSymName(it.disp);
    setHSym(it.s);
    manualPriceRef.current = false;
    liveOkRef.current = false;
    setLivePrice("加载中…");
    setLiveChg({ text: "加载中…", cls: "neg" });
    setManualEditor({ open: false, value: "" });
    setQty("1");
    setPrice("0");
    priceAutoRef.current = true;
    setLiveNote(`正在加载 ${it.s} 实时价…`);
    setTimeText(nowStr());
    resetDayMenu();
    lastLookupKeyRef.current = null;
    userEditedPriceRef.current = false;
    priceFromMenuRef.current = false;
    lookupSeqRef.current++;
    if (!skipSave) saveTradeState(it.s);
    setActionText(sideLabel);
    fetchQuote(it.s);
  }

  /* 当前公司存在空间本地：下次打开还是它（localStorage 只作兜底） */
  async function loadSavedSymbol(): Promise<string> {
    try {
      const d = await api.getTradeState({});
      if (d && d.symbol) return d.symbol;
    } catch {
      // fall through to the local fallback
    }
    try {
      const s = localStorage.getItem("trade_symbol");
      if (s) return s;
    } catch {
      // ignore
    }
    return "TSLA";
  }

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    loadSavedSymbol().then((sym) => {
      const it = COMPANIES.find((c) => c.s === sym) ?? COMPANIES[0]!;
      selectCompany(it, true);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const t = setInterval(() => {
      fetchQuoteRef.current(symbolRef.current);
    }, 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      const target = e.target as Node;
      if (priceWrapRef.current && !priceWrapRef.current.contains(target)) {
        setDayMenu((m) => ({ ...m, open: false }));
        setPriceMenu((m) => ({ ...m, open: false }));
      }
      if (exchWrapRef.current && !exchWrapRef.current.contains(target)) {
        setExchMenuOpen(false);
      }
    }
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, []);

  /* 近7天盘中最低价：点价格弹出列表。只取美股交易时段 9:30-16:00（美东时间）的15分钟K线定每日盘中低值，1分钟K线把时间精修到分钟 */
  async function refineTime(sym: Symbol, dy: DayLow): Promise<void> {
    try {
      const res = await api.getKlines({
        symbol: sym,
        interval: "1m",
        startTime: dy.time,
        endTime: dy.time + 900000,
      });
      const rows: KlineRow[] = res.rows;
      for (const row of rows) {
        if (parseFloat(String(row[3])) <= dy.low + 1e-9) {
          dy.time = Number(row[0]);
          break;
        }
      }
    } catch {
      // keep the 15m bar time, as the original does
    }
  }

  function loadDayData() {
    const sym = symbolRef.current;
    const mine: { sym: Symbol; days: DayLow[] | null; loading: boolean } = {
      sym,
      days: null,
      loading: true,
    };
    dayDataRef.current = mine;
    setDayMenu({ open: true, loading: true, days: null, sym });
    api
      .getKlines({ symbol: sym, interval: "15m", limit: 1500 })
      .then(async (res) => {
        if (symbolRef.current !== sym || dayDataRef.current !== mine) return;
        const rows: KlineRow[] = res.rows;
        if (!rows || !rows.length) {
          mine.loading = false;
          setDayMenu({ open: true, loading: false, days: null, sym });
          return;
        }
        /* 只留美股交易时段 9:30-16:00（美东时间），按交易日分组取盘中最低价 */
        const etParts = makeEtParts();
        const byDay: Record<string, DayLow> = {};
        const order: string[] = [];
        rows.forEach((k) => {
          const openMs = Number(k[0]);
          const p = etParts(openMs);
          const mins =
            parseInt(p.hour ?? "0", 10) * 60 + parseInt(p.minute ?? "0", 10);
          if (mins < 570 || mins >= 960) return;
          const dow = new Date(
            Date.UTC(
              parseInt(p.year ?? "1970", 10),
              parseInt(p.month ?? "1", 10) - 1,
              parseInt(p.day ?? "1", 10),
            ),
          ).getUTCDay();
          if (dow === 0 || dow === 6) return; /* 周末美股休市，不算盘中价 */
          const key = `${p.year}-${p.month}-${p.day}`;
          const l = parseFloat(String(k[3]));
          if (!Number.isFinite(l)) return;
          const existing = byDay[key];
          if (!existing) {
            byDay[key] = {
              low: l,
              time: openMs,
              label: `${parseInt(p.month ?? "1", 10)}月${parseInt(p.day ?? "1", 10)}日 ${WK_NAMES[dow]}`,
            };
            order.push(key);
          } else if (l < existing.low) {
            existing.low = l;
            existing.time = openMs;
          }
        });
        const days = order
          .slice(-7)
          .map((k) => byDay[k]!)
          .reverse();
        await Promise.all(days.map((dy) => refineTime(sym, dy)));
        if (symbolRef.current !== sym || dayDataRef.current !== mine) return;
        mine.days = days;
        mine.loading = false;
        setDayMenu({ open: true, loading: false, days, sym });
      })
      .catch(() => {
        if (symbolRef.current !== sym || dayDataRef.current !== mine) return;
        mine.loading = false;
        mine.days = null;
        setDayMenu({ open: true, loading: false, days: null, sym });
      });
  }

  function openDayMenu() {
    setPriceMenu((m) => ({ ...m, open: false }));
    if (dayMenu.open) return;
    const dd = dayDataRef.current;
    if (dd.sym === symbolRef.current && (dd.days || dd.loading)) {
      setDayMenu({
        open: true,
        loading: dd.loading,
        days: dd.days,
        sym: dd.sym,
      });
      return;
    }
    loadDayData();
  }

  /* 手动输入价格后反查出现时间：1分钟K线精确到分钟，列出近7天每天最近一次出现的时间，下拉框点选填入 */
  async function lookupDayMinute(
    sym: Symbol,
    dy: { barOpen: number; label: string },
    targetPrice: number,
  ): Promise<PriceTimeRow | null> {
    /* dy: {barOpen, label} 该天最后一次包含该价的15分钟K；1分钟K定到分钟；该天没有包含该价的分钟K返回 null */
    try {
      const res = await api.getKlines({
        symbol: sym,
        interval: "1m",
        startTime: dy.barOpen,
        endTime: dy.barOpen + 900000,
      });
      const mrows: KlineRow[] = res.rows;
      let minute: number | null = null;
      if (mrows && mrows.length) {
        for (const row of mrows) {
          const lo = parseFloat(String(row[3]));
          const hi = parseFloat(String(row[2]));
          if (
            Number.isFinite(lo) &&
            Number.isFinite(hi) &&
            lo <= targetPrice + 1e-9 &&
            hi >= targetPrice - 1e-9
          ) {
            minute = Number(row[0]);
          }
        }
      }
      if (minute === null) return null;
      return { label: dy.label, time: minute };
    } catch {
      return null;
    }
  }

  function lookupPriceTime() {
    const targetPrice = parseFloat(priceRef.current);
    if (!Number.isFinite(targetPrice) || targetPrice <= 0) return;
    const sym = symbolRef.current;
    const key = `${sym}|${targetPrice}`;
    if (key === lastLookupKeyRef.current) {
      setPriceMenu((m) =>
        m.kind === "rows" ? { ...m, open: true } : m,
      );
      return;
    }
    const seq = ++lookupSeqRef.current;
    userEditedPriceRef.current = false;
    setDayMenu((m) => ({ ...m, open: false }));
    setPriceMenu({ open: true, kind: "loading", price: targetPrice, rows: [] });
    api
      .getKlines({ symbol: sym, interval: "15m", limit: 1500 })
      .then(async (res) => {
        if (
          seq !== lookupSeqRef.current ||
          symbolRef.current !== sym ||
          parseFloat(priceRef.current) !== targetPrice
        ) {
          return;
        }
        const rows: KlineRow[] = res.rows;
        if (!rows || !rows.length) throw new Error("empty");
        lastLookupKeyRef.current = key;
        /* 与最低价列表同一口径：只取美股交易时段 9:30-16:00（美东时间）、工作日、最近7个交易日 */
        const etParts = makeEtParts();
        const dayOrder: string[] = [];
        const daySeen: Record<string, boolean> = {};
        const dayBar: Record<string, { barOpen: number; label: string }> = {};
        rows.forEach((k) => {
          const openMs = Number(k[0]);
          const p = etParts(openMs);
          const mins =
            parseInt(p.hour ?? "0", 10) * 60 + parseInt(p.minute ?? "0", 10);
          if (mins < 570 || mins >= 960) return;
          const dow = new Date(
            Date.UTC(
              parseInt(p.year ?? "1970", 10),
              parseInt(p.month ?? "1", 10) - 1,
              parseInt(p.day ?? "1", 10),
            ),
          ).getUTCDay();
          if (dow === 0 || dow === 6) return;
          const dk = `${p.year}-${p.month}-${p.day}`;
          if (!daySeen[dk]) {
            daySeen[dk] = true;
            dayOrder.push(dk);
          }
          const lo = parseFloat(String(k[3]));
          const hi = parseFloat(String(k[2]));
          if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
          if (lo <= targetPrice + 1e-9 && hi >= targetPrice - 1e-9) {
            dayBar[dk] = {
              barOpen: openMs,
              label: `${parseInt(p.month ?? "1", 10)}月${parseInt(p.day ?? "1", 10)}日 ${WK_NAMES[dow]}`,
            };
          }
        });
        const days = dayOrder
          .slice(-7)
          .filter((dk) => dayBar[dk])
          .map((dk) => dayBar[dk]!)
          .reverse();
        if (!days.length) {
          setPriceMenu({
            open: true,
            kind: "rows",
            price: targetPrice,
            rows: [],
          });
          return;
        }
        const results = await Promise.all(
          days.map((dy) => lookupDayMinute(sym, dy, targetPrice)),
        );
        if (
          seq !== lookupSeqRef.current ||
          symbolRef.current !== sym ||
          parseFloat(priceRef.current) !== targetPrice
        ) {
          return;
        }
        setPriceMenu({
          open: true,
          kind: "rows",
          price: targetPrice,
          rows: results.filter((r): r is PriceTimeRow => r !== null),
        });
      })
      .catch(() => {
        if (
          seq !== lookupSeqRef.current ||
          symbolRef.current !== sym ||
          parseFloat(priceRef.current) !== targetPrice
        ) {
          return;
        }
        lastLookupKeyRef.current = null;
        setPriceMenu({
          open: true,
          kind: "error",
          price: targetPrice,
          rows: [],
        });
      });
  }

  function confirmManualPrice(value: string) {
    setManualEditor({ open: false, value: "" });
    if (value.trim() === "") {
      manualPriceRef.current = false;
      fetchQuote(symbolRef.current);
      return;
    }
    const n = parseFloat(value);
    if (Number.isFinite(n)) {
      manualPriceRef.current = true;
      liveOkRef.current = false;
      priceAutoRef.current = false;
      setLivePrice(n.toFixed(2));
      setLiveNote("手动股价（点编辑面板的刷新按钮恢复实时）");
    }
  }

  return (
    <div className="trade-root">
      <div className="phone">
        <div className="topbar">
          <button type="button" className="back" aria-label="返回">
            <svg width="13" height="22" viewBox="0 0 13 22">
              <path
                d="M11 2 L3.5 11 L11 20"
                fill="none"
                stroke="#111"
                strokeWidth="3.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <h1>交易详情</h1>
        </div>

        <div className="company">
          <Editable
            className="cname"
            ariaLabel="公司名称"
            value={symName}
            onCommit={setSymName}
          />
          <img className="co-logo" src={company.logo} alt={symbol} />
        </div>

        <div className="quote">
          <div className="qprice">
            <button
              type="button"
              className="p"
              title="实时股价（点击可手动修改）"
              aria-label="实时股价（点击可手动修改）"
              onClick={() =>
                setManualEditor({
                  open: true,
                  value: /^\d/.test(livePrice) ? livePrice : "",
                })
              }
            >
              {livePrice}
            </button>
            <span className="cur">USD</span>
          </div>
          {manualEditor.open && (
            <div className="manualbox">
              <label htmlFor="manual-price">
                手动输入股价（清空则恢复实时）
              </label>
              <input
                id="manual-price"
                type="number"
                step="0.01"
                value={manualEditor.value}
                autoFocus
                onChange={(e) =>
                  setManualEditor({ open: true, value: e.target.value })
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter") confirmManualPrice(manualEditor.value);
                  if (e.key === "Escape")
                    setManualEditor({ open: false, value: "" });
                }}
              />
              <div className="mbtns">
                <button
                  type="button"
                  onClick={() => confirmManualPrice(manualEditor.value)}
                >
                  确定
                </button>
                <button type="button" onClick={() => confirmManualPrice("")}>
                  恢复实时
                </button>
                <button
                  type="button"
                  onClick={() => setManualEditor({ open: false, value: "" })}
                >
                  取消
                </button>
              </div>
            </div>
          )}
          <div className="qchg">
            <span className={liveChg.cls}>{liveChg.text}</span>{" "}
            <span className="today">今日</span>
          </div>
          <div className="flags">
            <img src={usFlag} alt="US" />
          </div>
        </div>

        <div className="fillbar">
          <img className="chk" src={checkImg} alt="" />
          <div>
            <div className="l1">
              <span>{sideLabel}</span> <span>{hQty}</span>{" "}
              <Editable ariaLabel="股票代码" value={hSym} onCommit={setHSym} />
            </div>
            <div className="l2">
              平均价格：$<span>{hAvg}</span>
            </div>
          </div>
        </div>

        <div className="rows">
          <div className="row">
            <div className="lab">行动</div>
            <div className="val">
              <Editable
                ariaLabel="行动"
                value={actionText}
                onCommit={setActionText}
              />
            </div>
          </div>
          <div className="row">
            <div className="lab">数量</div>
            <div className="val">
              <input
                aria-label="数量"
                type="number"
                value={qty}
                min="0"
                step="1"
                onChange={(e) => {
                  setQty(e.target.value);
                  setActionText(sideLabel);
                }}
              />
            </div>
          </div>
          <div className="row">
            <div className="lab">价格</div>
            <div className="val">
              <span className="pricewrap" ref={priceWrapRef}>
                <input
                  ref={priceInputRef}
                  aria-label="价格"
                  type="number"
                  value={price}
                  min="0"
                  step="0.01"
                  onChange={(e) => {
                    setPrice(e.target.value);
                    priceAutoRef.current = false;
                    userEditedPriceRef.current = true;
                    priceFromMenuRef.current = false;
                    setActionText(sideLabel);
                  }}
                  onFocus={openDayMenu}
                  onClick={openDayMenu}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      setDayMenu((m) => ({ ...m, open: false }));
                      if (
                        userEditedPriceRef.current &&
                        !priceFromMenuRef.current
                      ) {
                        lookupPriceTime();
                      } else {
                        priceFromMenuRef.current = false;
                      }
                    }
                  }}
                  onBlur={() => {
                    if (
                      userEditedPriceRef.current &&
                      !priceFromMenuRef.current
                    ) {
                      lookupPriceTime();
                    }
                    priceFromMenuRef.current = false;
                  }}
                />
                {dayMenu.open && (
                  <span
                    className="daymenu"
                    onClick={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.preventDefault()}
                  >
                    {dayMenu.loading ? (
                      <div className="dm-load">正在拉取近7天行情…</div>
                    ) : dayMenu.sym !== symbol || !dayMenu.days ? (
                      <div className="dm-err">
                        近7天数据暂时拉不到，关掉再点一次重试
                      </div>
                    ) : (
                      <>
                        <div className="dm-hd">
                          近7天 · 盘中最低价（美股交易时段
                          9:30-16:00，点选填入）
                        </div>
                        {dayMenu.days.map((dy) => (
                          <button
                            key={`${dy.label}-${dy.time}`}
                            type="button"
                            className="dm-item"
                            onClick={() => {
                              setPrice(String(dy.low));
                              priceAutoRef.current = false;
                              priceFromMenuRef.current = true;
                              userEditedPriceRef.current = false;
                              setTimeText(fmtHistTime(dy.time));
                              setDayMenu((m) => ({ ...m, open: false }));
                              priceInputRef.current?.blur();
                            }}
                          >
                            <span className="dm-d">{dy.label}</span>
                            <span className="dm-r">
                              <span className="dm-p">
                                ${dy.low.toFixed(2)}
                              </span>
                              <span className="dm-t">
                                {fmtHistTime(dy.time)}
                              </span>
                            </span>
                          </button>
                        ))}
                      </>
                    )}
                  </span>
                )}
                {priceMenu.open && (
                  <span
                    className="daymenu"
                    onClick={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.preventDefault()}
                  >
                    {priceMenu.kind === "loading" ? (
                      <div className="dm-load">正在查找该价出现时间…</div>
                    ) : priceMenu.kind === "error" ? (
                      <div className="dm-err">查找失败，关掉再输一次重试</div>
                    ) : (
                      <>
                        <div className="dm-hd">
                          近7天 · 该价出现时间（精确到分钟，点选填入）
                        </div>
                        {priceMenu.rows.length === 0 ? (
                          <div className="dm-err">该价近7日盘中未出现</div>
                        ) : (
                          priceMenu.rows.map((dy) => (
                            <button
                              key={`${dy.label}-${dy.time}`}
                              type="button"
                              className="dm-item"
                              onClick={() => {
                                priceFromMenuRef.current = true;
                                userEditedPriceRef.current = false;
                                setTimeText(fmtHistTime(dy.time));
                                setPriceMenu((m) => ({ ...m, open: false }));
                                priceInputRef.current?.blur();
                              }}
                            >
                              <span className="dm-d">{dy.label}</span>
                              <span className="dm-r">
                                <span className="dm-p">
                                  ${priceMenu.price.toFixed(2)}
                                </span>
                                <span className="dm-t">
                                  {fmtHistTime(dy.time)}
                                </span>
                              </span>
                            </button>
                          ))
                        )}
                      </>
                    )}
                  </span>
                )}
              </span>
            </div>
          </div>
          <div className="row">
            <div className="lab">交易所</div>
            <div className="val">
              <span className="exchwrap" ref={exchWrapRef}>
                <button
                  type="button"
                  className="exchpick"
                  aria-label="交易所"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExchMenuOpen((open) => !open);
                  }}
                >
                  {exch}
                </button>
                {exchMenuOpen && (
                  <span
                    className="exchmenu"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {EXCHANGES.map((name) => (
                      <button
                        key={name}
                        type="button"
                        className={`xm-item${exch.trim() === name ? " on" : ""}`}
                        onClick={() => {
                          setExch(name);
                          setExchMenuOpen(false);
                        }}
                      >
                        {name}
                      </button>
                    ))}
                  </span>
                )}
              </span>
            </div>
          </div>
          <div className="row">
            <div className="lab">时间</div>
            <div className="val">
              <Editable ariaLabel="时间" value={timeText} onCommit={setTimeText} />
            </div>
          </div>
          <div className="row">
            <div className="lab">账户</div>
            <div className="val">
              <Editable ariaLabel="账户" value={acct} onCommit={setAcct} />
            </div>
          </div>
          <div className="row">
            <div className="lab">佣金</div>
            <div className="val">{commText}</div>
          </div>
          <div className="row">
            <div className="lab">净额</div>
            <div className="val">{netText}</div>
          </div>
          <div className="row">
            <div className="lab">委托单ID</div>
            <div className="val">
              <Editable
                ariaLabel="委托单ID"
                value={ids.oid}
                onCommit={(v) => setIds((prev) => ({ ...prev, oid: v }))}
              />
            </div>
          </div>
          <div className="row">
            <div className="lab">交易所执行编码</div>
            <div className="val">
              <Editable
                ariaLabel="交易所执行编码"
                value={ids.exec}
                onCommit={(v) => setIds((prev) => ({ ...prev, exec: v }))}
              />
            </div>
          </div>
          <div className="row">
            <div className="lab">交易所委托单编码</div>
            <div className="val">
              <Editable
                ariaLabel="交易所委托单编码"
                value={exoid}
                onCommit={setExoid}
              />
            </div>
          </div>
        </div>

        <div className="foot">
          <div>GlobalTrader是盈透证券的产品</div>
          <div className="gfis">
            <span>数据供应商：</span>
            <img src={gfisImg} alt="GFIS" />
          </div>
        </div>
      </div>

      <div className="panel">
        <h2>编辑面板</h2>
        <div className="tip">
          数量、价格改完即自动重算佣金与净额；价格是成交价（手动填，或点价格选近7天盘中最低价）；手动输入价格后，会自动弹出下拉框，列出该价近7天每天最近一次在盘中出现的时间（精确到分钟，公开行情1分钟K线），点选填入时间；切公司会刷新为该公司的一股实时价订单（数量回
          1、价格取实时价、时间回现在）。其余字段在上方回单里点文字就能改。顶部大字是当前选中公司的实时股价（每
          30
          秒刷新，点击大字可手动改；选中的公司会保存在本空间，下次打开还是它）。佣金按
          IBKR 美股分层（Tiered）默认参数计算，可在下方调整；BYX 按一笔 IBKR
          实单（30股@131.14 实收 0.350347）校准。
          <br />
          <span>{liveNote}</span>
        </div>
        <div className="searchwrap">
          <label htmlFor="p-company">
            公司（下拉选择，选好自动更新股价并保存在本空间）
          </label>
          <select
            id="p-company"
            value={symbol}
            onChange={(e) => {
              const it = COMPANIES.find((c) => c.s === e.target.value);
              if (it) selectCompany(it, false);
            }}
          >
            {COMPANIES.map((c) => (
              <option key={c.s} value={c.s}>
                {c.disp}
              </option>
            ))}
          </select>
        </div>
        <div className="grid">
          <div>
            <label htmlFor="p-side">方向（影响卖出监管费）</label>
            <select
              id="p-side"
              value={side}
              onChange={(e) => {
                const v = e.target.value as Side;
                setSide(v);
                setActionText(v === "sell" ? "卖出" : "买入");
              }}
            >
              <option value="buy">买入</option>
              <option value="sell">卖出</option>
            </select>
          </div>
          <div>
            <label htmlFor="p-rate">每股佣金（USD）</label>
            <input
              id="p-rate"
              type="number"
              step="0.0001"
              value={params.rate}
              onChange={(e) => setParams({ ...params, rate: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="p-min">最低佣金/单（USD）</label>
            <input
              id="p-min"
              type="number"
              step="0.01"
              value={params.min}
              onChange={(e) => setParams({ ...params, min: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="p-cap">佣金上限（占成交额 %）</label>
            <input
              id="p-cap"
              type="number"
              step="0.1"
              value={params.cap}
              onChange={(e) => setParams({ ...params, cap: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="p-clear">清算费（每股 USD）</label>
            <input
              id="p-clear"
              type="number"
              step="0.000001"
              value={params.clear}
              onChange={(e) =>
                setParams({ ...params, clear: e.target.value })
              }
            />
          </div>
          <div>
            <label htmlFor="p-exfee">交易所费用（每股 USD）</label>
            <input
              id="p-exfee"
              type="number"
              step="0.000000001"
              value={params.exfee}
              onChange={(e) =>
                setParams({ ...params, exfee: e.target.value })
              }
            />
          </div>
          <div>
            <label htmlFor="p-taf">卖出 FINRA TAF（每股 USD）</label>
            <input
              id="p-taf"
              type="number"
              step="0.000001"
              value={params.taf}
              onChange={(e) => setParams({ ...params, taf: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="p-sec">卖出 SEC 费率（占成交额）</label>
            <input
              id="p-sec"
              type="number"
              step="0.0000001"
              value={params.sec}
              onChange={(e) => setParams({ ...params, sec: e.target.value })}
            />
          </div>
        </div>
        <div className="btns">
          <button type="button" onClick={() => setIds(genIds())}>
            重新生成 ID / 编码
          </button>
          <button
            type="button"
            onClick={() => {
              manualPriceRef.current = false;
              fetchQuote(symbolRef.current);
            }}
          >
            立即刷新股价
          </button>
        </div>
      </div>
    </div>
  );
}
