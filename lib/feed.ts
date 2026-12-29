import type { CalendarState, FeedSnapshot, SymbolId } from "./cockpit"

const BINANCE = "https://data-api.binance.vision/api/v3"
const MOCK_CLOSES = Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 5) * 2)

async function getJson(url: string, timeoutMs = 8000): Promise<unknown> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

function mockFeed(symbol: SymbolId, why: string): FeedSnapshot {
  return {
    symbol, price: null, change24hPct: null, closes: MOCK_CLOSES, mock: true,
    source: "mock-fallback", updatedAt: new Date().toISOString(),
    note: `Feed real indisponível (${why}). Valores mock — não operar.`,
  }
}

export async function fetchFeed(symbol: SymbolId): Promise<FeedSnapshot> {
  try {
    if (symbol === "BTCUSD") {
      const [ticker, klines] = await Promise.all([
        getJson(`${BINANCE}/ticker/24hr?symbol=BTCUSDT`) as Promise<{ lastPrice: string; priceChangePercent: string }>,
        getJson(`${BINANCE}/klines?symbol=BTCUSDT&interval=15m&limit=60`) as Promise<unknown[][]>,
      ])
      return {
        symbol, price: Number(ticker.lastPrice), change24hPct: Number(ticker.priceChangePercent),
        closes: klines.map((k) => Number(k[4])), mock: false,
        source: "Binance public BTCUSDT (proxy BTCUSD)", updatedAt: new Date().toISOString(),
      }
    }
    const [gold, ticker, klines] = await Promise.all([
      getJson("https://api.gold-api.com/price/XAU") as Promise<{ price: number; updatedAt: string }>,
      getJson(`${BINANCE}/ticker/24hr?symbol=PAXGUSDT`) as Promise<{ priceChangePercent: string }>,
      getJson(`${BINANCE}/klines?symbol=PAXGUSDT&interval=15m&limit=60`) as Promise<unknown[][]>,
    ])
    return {
      symbol, price: Number(gold.price), change24hPct: Number(ticker.priceChangePercent),
      closes: klines.map((k) => Number(k[4])), mock: false,
      source: "Gold-API spot XAU + Binance PAXGUSDT (tendência proxy)",
      updatedAt: gold.updatedAt ?? new Date().toISOString(),
      note: "Preço spot real; tendência/RSI via PAXG (ouro tokenizado), não é o feed do broker.",
    }
  } catch (e) {
    return mockFeed(symbol, e instanceof Error ? e.message : "erro")
  }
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
