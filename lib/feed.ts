import {
  isIndexSymbol, type CalendarState, type FeedSnapshot, type SymbolId,
} from "./cockpit.ts"
import { assessFeedQuality, MAX_PROXY_DIVERGENCE_PCT } from "./feed-quality.ts"
import { nyCashSessionAt, type Candle } from "./indicators.ts"
import { TIMEFRAMES, type SignalInput, type Timeframe } from "./signals.ts"

const BINANCE = "https://data-api.binance.vision/api/v3"
const MOCK_CLOSES = Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 5) * 2)
const PAIR: Record<"BTCUSD" | "XAUUSD", string> = { BTCUSD: "BTCUSDT", XAUUSD: "PAXGUSDT" }

async function getJson(url: string, timeoutMs = 9000): Promise<unknown> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json", "user-agent": "Mozilla/5.0" } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

async function klines(pair: string, interval: string, limit = 220): Promise<Candle[]> {
  const raw = (await getJson(`${BINANCE}/klines?symbol=${pair}&interval=${interval}&limit=${limit}`)) as unknown[][]
  return raw.map((k) => ({ t: Number(k[0]), o: Number(k[1]), h: Number(k[2]), l: Number(k[3]), c: Number(k[4]), v: Number(k[5]) }))
}

/** Spread do proxy Binance em bps (bookTicker). Null se indisponível. */
async function proxySpreadBps(pair: string): Promise<number | null> {
  try {
    const b = (await getJson(`${BINANCE}/ticker/bookTicker?symbol=${pair}`)) as { bidPrice: string; askPrice: string }
    const bid = Number(b.bidPrice), ask = Number(b.askPrice)
    if (!(bid > 0) || !(ask >= bid)) return null
    return Math.round(((ask - bid) / ((ask + bid) / 2)) * 10000 * 100) / 100
  } catch { return null }
}

export async function fetchFeed(symbol: SymbolId): Promise<FeedSnapshot> {
  const multi = await fetchSignalInput(symbol)
  const closes15 = (multi.candlesByTf["15m"] ?? []).map((c) => c.c).slice(-60)
  return {
    symbol, price: multi.price, change24hPct: multi.change24hPct,
    closes: closes15.length ? closes15 : MOCK_CLOSES,
    mock: multi.mock, source: multi.source, updatedAt: new Date().toISOString(), note: multi.note,
  }
}

function mockInput(symbol: SymbolId, e: unknown): SignalInput {
  return {
    symbol, price: null, change24hPct: null, candlesByTf: {}, mock: true,
    quality: assessFeedQuality({ symbol, price: null, candlesByTf: {} }),
    source: "mock-fallback",
    note: `Feed real indisponível (${e instanceof Error ? e.message : "erro"}). Mock — não operar.`,
  }
}

/** Feed multi-timeframe gratuito: Binance (BTC/PAXG) + spot ouro Gold-API + correlações. */
export async function fetchSignalInput(symbol: SymbolId): Promise<SignalInput> {
  if (isIndexSymbol(symbol)) {
    try { return await fetchIndexSignalInput(symbol) }
    catch (e) { return mockInput(symbol, e) }
  }
  try {
    const pair = PAIR[symbol as "BTCUSD" | "XAUUSD"]
    const other: "BTCUSD" | "XAUUSD" = symbol === "BTCUSD" ? "XAUUSD" : "BTCUSD"
    const [ticker, gold, spreadBps, other1h, eur1h, ...tfCandles] = await Promise.all([
      getJson(`${BINANCE}/ticker/24hr?symbol=${pair}`) as Promise<{ lastPrice: string; priceChangePercent: string }>,
      symbol === "XAUUSD"
        ? (getJson("https://api.gold-api.com/price/XAU") as Promise<{ price: number }>)
        : Promise.resolve(null),
      proxySpreadBps(pair),
      klines(PAIR[other], "1h", 160).catch(() => [] as Candle[]),
      klines("EURUSDT", "1h", 160).catch(() => [] as Candle[]),
      ...TIMEFRAMES.map((tf) => klines(pair, tf, 220)),
    ])
    const candlesByTf: Partial<Record<Timeframe, Candle[]>> = {}
    TIMEFRAMES.forEach((tf, i) => { candlesByTf[tf] = tfCandles[i] })
    const price = symbol === "XAUUSD" && gold ? Number(gold.price) : Number(ticker.lastPrice)
    if (!Number.isFinite(price) || price <= 0) throw new Error("preço inválido do feed")
    const quality = assessFeedQuality({ symbol, price, candlesByTf, proxySpreadBps: spreadBps })
    const mine1h = candlesByTf["1h"] ?? []
    return {
      symbol, price, change24hPct: Number(ticker.priceChangePercent), candlesByTf, mock: false,
      source: symbol === "XAUUSD"
        ? "Gold-API spot XAU + Binance PAXGUSDT multi-TF (proxy assinalado)"
        : "Binance public BTCUSDT multi-TF (proxy BTCUSD)",
      note: symbol === "XAUUSD"
        ? "Preço spot real; velas/indicadores via PAXG (ouro tokenizado), não é o feed do broker — níveis podem divergir alguns dólares."
        : "BTCUSDT Binance como proxy de BTCUSD; spread do broker não incluído.",
      quality,
      correlations: [
        { label: symbol === "BTCUSD" ? "BTC × Ouro (PAXG)" : "Ouro (PAXG) × BTC", a: mine1h, b: other1h, note: "Retornos 1h, ~160 velas. Correlação ≠ causa." },
        { label: "× Dólar (proxy inverso EURUSDT)", a: mine1h, b: eur1h, note: "Sem DXY gratuito fiável: EURUSDT sobe quando o dólar cai. Correlação positiva aqui ≈ dólar fraco a acompanhar." },
      ],
    }
  } catch (e) {
    return mockInput(symbol, e)
  }
}

/* ---------------- US100/US30: índice cash via Yahoo Finance ----------------
 * Fonte gratuita sem chave (endpoint não-oficial v8/chart, pode falhar/
 * limitar — nesse caso mock assinalado e BLOCKED, nunca abre):
 * US100 = ^NDX (Nasdaq-100 cash), US30 = ^DJI (Dow Jones cash), em tempo
 * real durante a sessão cash NY (verificado: regularMarketTime a segundos;
 * futuros NQ=F/YM=F vêm atrasados ~10 min, por isso NÃO são usados).
 * Proxy assinalado: o CFD do broker pode seguir futuros fora da sessão
 * cash e divergir em pontos; aqui só se opera (paper) na sessão cash.
 * Volume intraday do índice vem a 0 ⇒ VWAP indisponível nos TFs intraday.
 */
const YAHOO_TICKER: Record<"US100" | "US30", string> = { US100: "^NDX", US30: "^DJI" }
const YAHOO_LABEL: Record<"US100" | "US30", string> = {
  US100: "Nasdaq-100 cash (^NDX)", US30: "Dow Jones cash (^DJI)",
}
type YahooTf = Exclude<Timeframe, "4h">
const YAHOO_RANGE: Record<YahooTf, { interval: string; range: string; minutes: number }> = {
  "1m": { interval: "1m", range: "5d", minutes: 1 },
  "5m": { interval: "5m", range: "1mo", minutes: 5 },
  "15m": { interval: "15m", range: "1mo", minutes: 15 },
  "30m": { interval: "30m", range: "1mo", minutes: 30 },
  "1h": { interval: "60m", range: "3mo", minutes: 60 },
  "1d": { interval: "1d", range: "1y", minutes: 1440 },
}
const YAHOO_BACKTEST_RANGE: Record<YahooTf, string> = {
  "1m": "5d", "5m": "1mo", "15m": "1mo", "30m": "1mo", "1h": "1y", "1d": "5y",
}

export interface YahooChart {
  price: number | null
  /** Epoch ms do regularMarketTime (frescura do preço). */
  marketTime: number | null
  candles: Candle[]
}

/**
 * Parser puro do v8/chart. O Yahoo acrescenta uma barra parcial extra
 * timestampada ao segundo atual (regularMarketTime) a seguir à vela em
 * formação — é removida (timestamp não alinhado ao minuto / intervalo
 * < metade do TF), senão o fecho de vela do auto parte. Nulls removidos.
 */
export function parseYahooChart(json: unknown, tfMinutes: number): YahooChart {
  const result = (json as { chart?: { result?: unknown[]; error?: { description?: string } } })
    ?.chart?.result?.[0] as {
      meta?: { regularMarketPrice?: number; regularMarketTime?: number }
      timestamp?: number[]
      indicators?: { quote?: { open?: (number | null)[]; high?: (number | null)[];
        low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }[] }
    } | undefined
  if (!result) {
    const desc = (json as { chart?: { error?: { description?: string } } })?.chart?.error?.description
    throw new Error(desc ?? "resposta Yahoo sem resultado")
  }
  const q = result.indicators?.quote?.[0] ?? {}
  const raw: Candle[] = (result.timestamp ?? []).map((t, i) => ({
    t: t * 1000,
    o: Number(q.open?.[i]), h: Number(q.high?.[i]),
    l: Number(q.low?.[i]), c: Number(q.close?.[i]),
    v: Number(q.volume?.[i] ?? 0) || 0,
  })).filter((c) => [c.o, c.h, c.l, c.c].every((v) => Number.isFinite(v) && v > 0)
    && c.t % 60_000 === 0)
    .sort((a, b) => a.t - b.t)
  const candles: Candle[] = []
  for (const c of raw) {
    const prev = candles.at(-1)
    if (prev && c.t - prev.t < tfMinutes * 30_000) continue // barra parcial extra/duplicada
    candles.push(c)
  }
  const price = Number(result.meta?.regularMarketPrice)
  return {
    price: Number.isFinite(price) && price > 0 ? price : null,
    marketTime: result.meta?.regularMarketTime ? result.meta.regularMarketTime * 1000 : null,
    candles,
  }
}

/**
 * 4h ancorado à sessão cash (Yahoo não tem 4h): buckets 09:30–13:30 e
 * 13:30–16:00 ET por dia NY, agregados das velas 1h (09:30, 10:30, …).
 */
export function aggregateSession4h(hourly: Candle[]): Candle[] {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  })
  const buckets = new Map<string, Candle[]>()
  for (const c of hourly) {
    const parts = Object.fromEntries(fmt.formatToParts(new Date(c.t)).map((x) => [x.type, x.value]))
    const minutes = Number(parts.hour) * 60 + Number(parts.minute)
    const bucket = Math.max(0, Math.floor((minutes - 570) / 240))
    const key = `${parts.year}-${parts.month}-${parts.day}:${bucket}`
    buckets.set(key, [...(buckets.get(key) ?? []), c])
  }
  return [...buckets.values()].map((cs) => ({
    t: cs[0].t, o: cs[0].o,
    h: Math.max(...cs.map((c) => c.h)), l: Math.min(...cs.map((c) => c.l)),
    c: cs.at(-1)!.c, v: cs.reduce((sum, c) => sum + c.v, 0),
  })).sort((a, b) => a.t - b.t)
}

// Cache curta em memória do processo: analyze+scan+price em paralelo não
// devem martelar o Yahoo (rate-limit por IP). 20s ≈ poll do cockpit.
const yahooCache = new Map<string, { at: number; data: YahooChart }>()
const yahooInflight = new Map<string, Promise<YahooChart>>()
async function yahooChart(
  ticker: string, interval: string, range: string, tfMinutes: number, ttlMs = 20_000,
): Promise<YahooChart> {
  const key = `${ticker}:${interval}:${range}`
  const hit = yahooCache.get(key)
  if (hit && Date.now() - hit.at < ttlMs) return hit.data
  const pending = yahooInflight.get(key)
  if (pending) return pending
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}`
    + `?interval=${interval}&range=${range}&includePrePost=false`
  const promise = getJson(url)
    .then((json) => {
      const data = parseYahooChart(json, tfMinutes)
      yahooCache.set(key, { at: Date.now(), data })
      return data
    })
    .finally(() => yahooInflight.delete(key))
  yahooInflight.set(key, promise)
  return promise
}

async function fetchIndexSignalInput(symbol: SymbolId): Promise<SignalInput> {
  const sym = symbol as "US100" | "US30"
  const other: "US100" | "US30" = sym === "US100" ? "US30" : "US100"
  const session = nyCashSessionAt()
  const tfs = Object.keys(YAHOO_RANGE) as YahooTf[]
  const settled = await Promise.allSettled([
    ...tfs.map((tf) => {
      const r = YAHOO_RANGE[tf]
      return yahooChart(YAHOO_TICKER[sym], r.interval, r.range, r.minutes)
    }),
    yahooChart(YAHOO_TICKER[other], "60m", "3mo", 60),
    klines("EURUSDT", "1h", 160),
  ])
  const charts = (settled.slice(0, tfs.length) as PromiseSettledResult<YahooChart>[])
    .map((r) => (r.status === "fulfilled" ? r.value : null))
  const other1h = settled[tfs.length].status === "fulfilled"
    ? (settled[tfs.length] as PromiseFulfilledResult<YahooChart>).value.candles.slice(-160) : []
  const eur1h = settled[tfs.length + 1].status === "fulfilled"
    ? (settled[tfs.length + 1] as PromiseFulfilledResult<Candle[]>).value : []
  const priceChart = charts[tfs.indexOf("1m")] ?? charts.find((c) => c?.price != null) ?? null
  const price = priceChart?.price ?? null
  if (price == null) throw new Error(`Yahoo ${YAHOO_TICKER[sym]} sem preço`)
  // Sessão aberta mas preço parado há >5 min = feed partido/feriado:
  // mock assinalado (BLOCKED), nunca preço velho a fingir de real.
  if (session.open && priceChart?.marketTime != null
    && Date.now() - priceChart.marketTime > 5 * 60_000)
    throw new Error(`Yahoo ${YAHOO_TICKER[sym]} parado há ${Math.round((Date.now() - priceChart.marketTime) / 60_000)} min em sessão`)
  const candlesByTf: Partial<Record<Timeframe, Candle[]>> = {}
  tfs.forEach((tf, i) => { candlesByTf[tf] = (charts[i]?.candles ?? []).slice(-220) })
  candlesByTf["4h"] = aggregateSession4h(charts[tfs.indexOf("1h")]?.candles ?? []).slice(-220)
  const daily = charts[tfs.indexOf("1d")]?.candles ?? []
  const prevClose = daily.at(-2)?.c ?? null
  const quality = assessFeedQuality({
    symbol, price, candlesByTf, proxySpreadBps: null, marketOpen: session.open,
  })
  return {
    symbol, price,
    change24hPct: prevClose ? Math.round(((price / prevClose) - 1) * 10000) / 100 : null,
    candlesByTf, mock: false,
    source: `Yahoo Finance ${YAHOO_LABEL[sym]} multi-TF (proxy assinalado, não-oficial)`,
    note: `Índice cash real em sessão NY; fora dela fica parado no último fecho e o veredito bloqueia. `
      + `O CFD ${sym} do broker pode seguir futuros fora de horas e divergir em pontos — confirmar nível/spread no MT5. `
      + `Volume intraday do índice vem a 0 (VWAP indisponível).`,
    quality,
    marketOpen: session.open,
    session: { name: session.name, note: session.note },
    correlations: [
      { label: `${sym} × ${other}`, a: candlesByTf["1h"] ?? [], b: other1h, note: "Retornos 1h cash NY alinhados. Correlação ≠ causa." },
      { label: "× Dólar (proxy inverso EURUSDT)", a: candlesByTf["1h"] ?? [], b: eur1h, note: "Sem DXY gratuito fiável: EURUSDT sobe quando o dólar cai (horas cash alinhadas por timestamp)." },
    ],
  }
}

export interface PriceSnapshot {
  symbol: SymbolId
  price: number | null
  mock: boolean
  source: string
  updatedAt: string
  /** Spread do proxy (bps) e divergência spot↔proxy (%) quando medíveis. */
  proxySpreadBps?: number | null
  proxyDivergencePct?: number | null
}

/**
 * Preço leve para o auto-paper acompanhar SL/TP (poll ~15s).
 * Mesma fonte do preço do relatório: BTC Binance, ouro spot Gold-API.
 * Se a fonte primária falhar devolve mock — nunca substitui por proxy
 * com nível diferente, para não fechar posições a preço inventado.
 */
export async function fetchPrice(symbol: SymbolId): Promise<PriceSnapshot> {
  const updatedAt = new Date().toISOString()
  if (isIndexSymbol(symbol)) {
    const sym = symbol as "US100" | "US30"
    const session = nyCashSessionAt()
    if (!session.open)
      return {
        symbol, price: null, mock: true, updatedAt,
        source: `fora da sessão cash NY (${session.nyTime}) — último fecho não é preço operável, não abrir/fechar`,
      }
    try {
      const chart = await yahooChart(YAHOO_TICKER[sym], "1m", "1d", 1, 8_000)
      if (chart.price == null) throw new Error("preço Yahoo inválido")
      if (chart.marketTime != null && Date.now() - chart.marketTime > 3 * 60_000)
        return {
          symbol, price: null, mock: true, updatedAt,
          source: `Yahoo ${YAHOO_TICKER[sym]} parado há ${Math.round((Date.now() - chart.marketTime) / 60_000)} min em sessão — preço duvidoso, não operar/fechar`,
        }
      const ref = chart.candles.at(-1)?.c ?? null
      const divergencePct = ref
        ? Math.round(Math.abs(chart.price - ref) / ref * 100 * 1000) / 1000 : null
      if (divergencePct != null && divergencePct > MAX_PROXY_DIVERGENCE_PCT[symbol] * 2)
        return {
          symbol, price: null, mock: true, updatedAt, proxyDivergencePct: divergencePct,
          source: `divergência preço↔vela ${divergencePct.toFixed(3)}% — preço duvidoso, não operar/fechar`,
        }
      return {
        symbol, price: chart.price, mock: false, updatedAt,
        source: `Yahoo Finance ${YAHOO_LABEL[sym]}`,
        proxySpreadBps: null, proxyDivergencePct: divergencePct,
      }
    } catch (e) {
      return {
        symbol, price: null, mock: true, updatedAt,
        source: `indisponível (${e instanceof Error ? e.message : "erro"}) — mock, não operar/fechar`,
      }
    }
  }
  try {
    if (symbol === "XAUUSD") {
      const [gold, book] = await Promise.all([
        getJson("https://api.gold-api.com/price/XAU") as Promise<{ price: number }>,
        getJson(`${BINANCE}/ticker/bookTicker?symbol=PAXGUSDT`)
          .catch(() => null) as Promise<{ bidPrice: string; askPrice: string } | null>,
      ])
      const price = Number(gold.price)
      if (!Number.isFinite(price) || price <= 0) throw new Error("preço ouro inválido")
      // Controlo de sanidade: spot vs proxy PAXG. Divergência extrema =
      // uma das fontes está errada/atrasada; não fechar a preço duvidoso.
      let divergencePct: number | null = null
      let spreadBps: number | null = null
      if (book) {
        const bid = Number(book.bidPrice), ask = Number(book.askPrice)
        if (bid > 0 && ask >= bid) {
          const mid = (bid + ask) / 2
          divergencePct = Math.round(Math.abs(price - mid) / mid * 100 * 1000) / 1000
          spreadBps = Math.round(((ask - bid) / mid) * 10000 * 100) / 100
        }
      }
      if (divergencePct != null && divergencePct > MAX_PROXY_DIVERGENCE_PCT.XAUUSD * 2)
        return {
          symbol, price: null, mock: true, updatedAt,
          proxySpreadBps: spreadBps, proxyDivergencePct: divergencePct,
          source: `divergência spot↔PAXG ${divergencePct.toFixed(3)}% — preço duvidoso, não operar/fechar`,
        }
      return {
        symbol, price, mock: false, source: "Gold-API spot XAU", updatedAt,
        proxySpreadBps: spreadBps, proxyDivergencePct: divergencePct,
      }
    }
    const [t, spreadBps] = await Promise.all([
      getJson(`${BINANCE}/ticker/price?symbol=BTCUSDT`) as Promise<{ price: string }>,
      proxySpreadBps("BTCUSDT"),
    ])
    const price = Number(t.price)
    if (!Number.isFinite(price) || price <= 0) throw new Error("preço BTC inválido")
    return {
      symbol, price, mock: false, source: "Binance public BTCUSDT", updatedAt,
      proxySpreadBps: spreadBps, proxyDivergencePct: null,
    }
  } catch (e) {
    return {
      symbol, price: null, mock: true,
      source: `indisponível (${e instanceof Error ? e.message : "erro"}) — mock, não operar/fechar`,
      updatedAt,
    }
  }
}

export async function fetchBacktestCandles(symbol: SymbolId, tf: Timeframe): Promise<Candle[]> {
  if (isIndexSymbol(symbol)) {
    const sym = symbol as "US100" | "US30"
    if (tf === "4h") {
      const hourly = await yahooChart(YAHOO_TICKER[sym], "60m", "1y", 60)
      return aggregateSession4h(hourly.candles).slice(-1000)
    }
    const r = YAHOO_RANGE[tf]
    const chart = await yahooChart(YAHOO_TICKER[sym], r.interval, YAHOO_BACKTEST_RANGE[tf], r.minutes)
    if (chart.candles.length === 0) throw new Error(`Yahoo ${YAHOO_TICKER[sym]} sem velas ${tf}`)
    return chart.candles.slice(-1000)
  }
  return klines(PAIR[symbol as "BTCUSD" | "XAUUSD"], tf, 1000)
}

interface FfEvent { title: string; country: string; date: string; impact: string }

export async function fetchCalendar(now = new Date()): Promise<CalendarState> {
  try {
    const events = (await getJson("https://nfs.faireconomy.media/ff_calendar_thisweek.json")) as FfEvent[]
    const high = events
      .filter((e) => e.country === "USD" && e.impact === "High")
      .map((e) => ({ ...e, at: new Date(e.date).getTime() }))
      .sort((a, b) => a.at - b.at)
    const t = now.getTime()
    const inWindow = high.find((e) => t >= e.at - 30 * 60_000 && t <= e.at + 15 * 60_000)
    const next = inWindow ?? high.find((e) => e.at > t) ?? null
    return {
      available: true, blocked: Boolean(inWindow),
      nextEvent: next ? { title: next.title, date: next.date, impact: next.impact, country: next.country } : null,
      minutesToNext: next ? Math.round((next.at - t) / 60_000) : null,
      source: "ForexFactory/FairEconomy weekly feed (não-oficial)",
    }
  } catch {
    return { available: false, blocked: false, nextEvent: null, minutesToNext: null, source: "indisponível" }
  }
}
