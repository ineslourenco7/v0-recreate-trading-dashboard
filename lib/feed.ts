import type { CalendarState, FeedSnapshot, SymbolId } from "./cockpit"
import { assessFeedQuality, MAX_PROXY_DIVERGENCE_PCT } from "./feed-quality"
import type { Candle } from "./indicators"
import { TIMEFRAMES, type SignalInput, type Timeframe } from "./signals"

const BINANCE = "https://data-api.binance.vision/api/v3"
const MOCK_CLOSES = Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 5) * 2)
const PAIR: Record<SymbolId, string> = { BTCUSD: "BTCUSDT", XAUUSD: "PAXGUSDT" }

async function getJson(url: string, timeoutMs = 9000): Promise<unknown> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } })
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

/** Feed multi-timeframe gratuito: Binance (BTC/PAXG) + spot ouro Gold-API + correlações. */
export async function fetchSignalInput(symbol: SymbolId): Promise<SignalInput> {
  try {
    const pair = PAIR[symbol]
    const other: SymbolId = symbol === "BTCUSD" ? "XAUUSD" : "BTCUSD"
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
    return {
      symbol, price: null, change24hPct: null, candlesByTf: {}, mock: true,
      quality: assessFeedQuality({ symbol, price: null, candlesByTf: {} }),
      source: "mock-fallback",
      note: `Feed real indisponível (${e instanceof Error ? e.message : "erro"}). Mock — não operar.`,
    }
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
  return klines(PAIR[symbol], tf, 1000)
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
