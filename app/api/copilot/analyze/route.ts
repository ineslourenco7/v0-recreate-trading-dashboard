import { isSymbolId, SYMBOLS, type SymbolId } from "@/lib/cockpit"
import { fetchCalendar, fetchSignalInput } from "@/lib/feed"
import { buildSignal, TIMEFRAMES, type Timeframe } from "@/lib/signals"

export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams
  const symbol = (q.get("symbol") ?? "XAUUSD").toUpperCase()
  const tf = (q.get("tf") ?? "15m") as Timeframe
  if (!TIMEFRAMES.includes(tf))
    return Response.json({ error: "tf deve ser 1m, 5m, 15m, 30m, 1h, 4h ou 1d" }, { status: 400 })
  if (!isSymbolId(symbol))
    return Response.json({ error: `symbol deve ser ${SYMBOLS.join(", ")}` }, { status: 400 })
  const [input, calendar] = await Promise.all([fetchSignalInput(symbol as SymbolId), fetchCalendar()])
  const report = buildSignal(input, calendar, tf)
  // Velas incluídas para o gráfico interativo (proxy assinalado em report.source)
  return Response.json({ ...report, candlesByTf: input.candlesByTf })
}
