import { AUTO_TIMEFRAMES } from "@/lib/autopaper"
import type { SymbolId } from "@/lib/cockpit"
import { fetchCalendar, fetchSignalInput } from "@/lib/feed"
import { buildSignal } from "@/lib/signals"

export const dynamic = "force-dynamic"

/**
 * Scan do auto-paper: relatórios 1m/5m/15m para XAUUSD+BTCUSD numa só
 * chamada. As velas multi-TF são buscadas uma vez por símbolo e reutilizadas
 * nos 3 TFs (custo ≈ 2× analyze, não 6×). Ordem de prioridade de abertura:
 * TF maior primeiro (15m → 5m → 1m), para o teto de risco aberto favorecer
 * o sinal mais lento. Resposta leve: só o que o motor auto precisa.
 */
export async function GET() {
  const symbols: SymbolId[] = ["XAUUSD", "BTCUSD"]
  const [inputs, calendar] = await Promise.all([
    Promise.all(symbols.map((s) => fetchSignalInput(s))),
    fetchCalendar(),
  ])
  const priority = [...AUTO_TIMEFRAMES].reverse() // 15m, 5m, 1m
  const reports = priority.flatMap((tf) =>
    inputs.map((input) => {
      const r = buildSignal(input, calendar, tf)
      return {
        symbol: r.symbol, primaryTf: r.primaryTf, verdict: r.verdict, score: r.score,
        confidence: r.confidence, confluence: r.confluence, mock: r.mock, price: r.price,
        calendar: r.calendar, plan: r.plan, source: r.source, updatedAt: r.updatedAt,
      }
    }))
  return Response.json({ reports, updatedAt: new Date().toISOString() })
}
