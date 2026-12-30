import { isSymbolId, SYMBOLS, type SymbolId } from "@/lib/cockpit"
import { fetchBacktestCandles } from "@/lib/feed"
import { backtest, TIMEFRAMES, type Timeframe } from "@/lib/signals"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams
  const symbol = (q.get("symbol") ?? "XAUUSD").toUpperCase()
  const tf = (q.get("tf") ?? "15m") as Timeframe
  const threshold = Number(q.get("threshold") ?? 55)
  if (!isSymbolId(symbol))
    return Response.json({ error: `symbol deve ser ${SYMBOLS.join(", ")}` }, { status: 400 })
  if (!TIMEFRAMES.includes(tf))
    return Response.json({ error: "tf deve ser 1m, 5m, 15m, 30m, 1h, 4h ou 1d" }, { status: 400 })
  if (!Number.isFinite(threshold) || threshold < 32 || threshold > 80)
    return Response.json({ error: "threshold deve estar entre 32 e 80" }, { status: 400 })
  try {
    const candles = await fetchBacktestCandles(symbol as SymbolId, tf)
    const result = backtest(candles, tf, threshold, { symbol: symbol as SymbolId, costs: true })
    return Response.json({
      symbol, tf, ...result,
      source: symbol === "XAUUSD" ? "Binance PAXGUSDT (proxy do ouro)"
        : symbol === "BTCUSD" ? "Binance BTCUSDT (proxy BTCUSD)"
        : symbol === "US100" ? "Yahoo Finance ^NDX Nasdaq-100 cash (proxy assinalado; só sessão NY)"
        : "Yahoo Finance ^DJI Dow Jones cash (proxy assinalado; só sessão NY)",
      from: candles[0]?.t ?? null, to: candles.at(-1)?.t ?? null,
    })
  } catch (e) {
    return Response.json({ error: `Feed histórico indisponível: ${e instanceof Error ? e.message : "erro"}` }, { status: 502 })
  }
}
