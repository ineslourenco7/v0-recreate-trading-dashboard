import { AUTO_TIMEFRAMES, TF_MINUTES } from "@/lib/autopaper"
import { SYMBOLS } from "@/lib/cockpit"
import { fetchCalendar, fetchSignalInput } from "@/lib/feed"
import { buildSignal, TIMEFRAMES, type SignalInput, type Timeframe } from "@/lib/signals"

export const dynamic = "force-dynamic"

/**
 * Scan do auto-paper: relatórios 1m/5m/15m para XAUUSD+BTCUSD+US100+US30
 * numa só chamada. As velas multi-TF são buscadas uma vez por símbolo e
 * reutilizadas nos 3 TFs (custo ≈ 4× analyze, não 12×; Yahoo com cache
 * curta no servidor). Ordem de prioridade de abertura: TF maior primeiro
 * (15m → 5m → 1m) e, dentro do TF, XAU/BTC antes dos índices, para o
 * teto de risco aberto favorecer o sinal mais lento sem interromper o
 * auto já existente. Resposta leve: só o que o motor auto precisa.
 * US100/US30: sinal só com velas cash NY fechadas; fora da sessão o
 * relatório vem BLOCKED/mock e o motor não abre.
 *
 * Confirmação por fecho de vela: score/veredito/confiança/confluência/RSI
 * são calculados SÓ com velas já fechadas (a vela em formação de cada TF é
 * excluída — Binance devolve-a como última). O preço/plano usam o preço
 * atual do feed, e o motor exige preço a ≤0.15R da entrada. Cada relatório
 * traz `closedCandleAt` (fecho da última vela fechada do TF) para o motor
 * detetar transição fresca entre velas consecutivas.
 */
function closedOnly(input: SignalInput, nowMs: number): SignalInput {
  const candlesByTf: SignalInput["candlesByTf"] = {}
  for (const tf of TIMEFRAMES) {
    const tfMs = TF_MINUTES[tf] * 60_000
    candlesByTf[tf] = (input.candlesByTf[tf] ?? []).filter((c) => c.t + tfMs <= nowMs)
  }
  return { ...input, candlesByTf }
}

function lastClosedAt(input: SignalInput, tf: Timeframe): number | null {
  const last = input.candlesByTf[tf]?.at(-1)
  return last ? last.t + TF_MINUTES[tf] * 60_000 : null
}

export async function GET() {
  const symbols = SYMBOLS
  const [inputs, calendar] = await Promise.all([
    Promise.all(symbols.map((s) => fetchSignalInput(s))),
    fetchCalendar(),
  ])
  const nowMs = Date.now()
  const closedInputs = inputs.map((input) => closedOnly(input, nowMs))
  const priority = [...AUTO_TIMEFRAMES].reverse() // 15m, 5m, 1m
  const reports = priority.flatMap((tf) =>
    closedInputs.map((input) => {
      const r = buildSignal(input, calendar, tf)
      const tfAnalysis = r.timeframes.find((t) => t.tf === tf)
      return {
        symbol: r.symbol, primaryTf: r.primaryTf, verdict: r.verdict, score: r.score,
        confidence: r.confidence,
        confluence: { aligned: r.confluence.aligned, total: r.confluence.total },
        rsi: tfAnalysis?.rsi ?? null,
        session: r.session.name,
        volatility: tfAnalysis
          ? { regime: tfAnalysis.volatility.regime, percentile: tfAnalysis.volatility.percentile, atrPct: tfAnalysis.atrPct }
          : null,
        quality: r.quality,
        closedCandleAt: lastClosedAt(input, tf),
        signalOnClosedCandle: true,
        mock: r.mock, price: r.price,
        calendar: r.calendar, plan: r.plan, source: r.source, updatedAt: r.updatedAt,
      }
    }))
  return Response.json({ reports, updatedAt: new Date().toISOString() })
}
