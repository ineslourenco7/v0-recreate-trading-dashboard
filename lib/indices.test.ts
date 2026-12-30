import { test } from "node:test"
import assert from "node:assert/strict"
import { calcRisk, paperPnl, SYMBOLS, type CalendarState, type PaperTrade } from "./cockpit.ts"
import { costInR, entryFill, marketFillCost, MAX_COST_R } from "./execution.ts"
import { assessFeedQuality, feedQualityOkForAuto } from "./feed-quality.ts"
import { aggregateSession4h, parseYahooChart } from "./feed.ts"
import { correlation, nyCashSessionAt, type Candle } from "./indicators.ts"
import { buildSignal, TIMEFRAMES, type SignalInput, type Timeframe } from "./signals.ts"
import { evaluateAutoOpen, exposure, type AutoReport } from "./autopaper.ts"
import { filterTrades, statsBySymbol } from "./results.ts"

const calOk: CalendarState = { available: true, blocked: false, nextEvent: null, minutesToNext: null, source: "test" }

test("sessão cash NY com DST: inverno EST, verão EDT, fim de semana fechado", () => {
  // Inverno: 09:30 ET = 14:30 UTC; 16:00 ET = 21:00 UTC
  assert.equal(nyCashSessionAt(new Date("2026-12-29T14:29:00Z")).open, false)
  assert.equal(nyCashSessionAt(new Date("2026-12-29T14:30:00Z")).open, true)
  assert.equal(nyCashSessionAt(new Date("2026-12-29T20:59:00Z")).name, "Nova Iorque (cash)")
  assert.equal(nyCashSessionAt(new Date("2026-12-29T21:00:00Z")).open, false)
  // Verão: 09:30 ET = 13:30 UTC (DST)
  assert.equal(nyCashSessionAt(new Date("2026-07-01T13:29:00Z")).open, false)
  assert.equal(nyCashSessionAt(new Date("2026-07-01T13:30:00Z")).open, true)
  assert.equal(nyCashSessionAt(new Date("2026-07-01T20:00:00Z")).open, false)
  // Sábado mesmo à hora da sessão: fechado
  assert.equal(nyCashSessionAt(new Date("2026-12-26T15:00:00Z")).open, false)
})

test("parser Yahoo: remove barra parcial extra e nulls, mantém preço/frescura", () => {
  const t0 = Date.parse("2026-12-29T18:00:00Z") / 1000
  const json = {
    chart: {
      result: [{
        meta: { regularMarketPrice: 27800.5, regularMarketTime: t0 + 4 * 60 + 26 },
        timestamp: [t0, t0 + 60, t0 + 120, t0 + 180, t0 + 240, t0 + 240 + 26],
        indicators: {
          quote: [{
            open: [27790, 27795, null, 27798, 27800, 27800.5],
            high: [27796, 27799, null, 27801, 27802, 27800.5],
            low: [27788, 27793, null, 27796, 27799, 27800.5],
            close: [27795, 27798, null, 27800, 27800.5, 27800.5],
            volume: [0, 0, null, 0, 0, 0],
          }],
        },
      }],
      error: null,
    },
  }
  const chart = parseYahooChart(json, 1)
  assert.equal(chart.price, 27800.5)
  assert.equal(chart.marketTime, (t0 + 266) * 1000)
  assert.equal(chart.candles.length, 4) // sem null, sem barra parcial extra
  assert.equal(chart.candles.at(-1)!.t, (t0 + 240) * 1000)
  assert.throws(() => parseYahooChart({ chart: { result: null, error: { description: "x" } } }, 1))
})

test("4h ancorado à sessão: buckets 09:30–13:30 e 13:30–16:00 ET", () => {
  // 2026-12-29 inverno: 09:30 ET = 14:30 UTC, velas 1h às 14:30…20:30 UTC
  const day = Date.parse("2026-12-29T14:30:00Z")
  const hourly: Candle[] = Array.from({ length: 7 }, (_, i) => {
    const c = 100 + i
    return { t: day + i * 3600_000, o: c, h: c + 2, l: c - 2, c: c + 1, v: 10 }
  })
  const bars = aggregateSession4h(hourly)
  assert.equal(bars.length, 2)
  assert.equal(bars[0].t, day)
  assert.equal(bars[0].o, 100)
  assert.equal(bars[0].c, 104) // fecho da vela 12:30 ET
  assert.equal(bars[1].t, day + 4 * 3600_000) // 13:30 ET
  assert.equal(bars[1].c, 107)
})

test("risco/contrato US100/US30: 1 lote = 1 unidade (1 ponto = 1 $/lote)", () => {
  const r = calcRisk({
    symbol: "US100", balance: 10000, riskPct: 1, entry: 27800, stopLoss: 27750,
    takeProfit: 27900, consecutiveLosses: 0,
  })
  assert.equal(r.lot, 2) // 100 € / (50 pts × 1)
  assert.equal(r.blocked, false)
  assert.equal(paperPnl({ symbol: "US100", direction: "BUY", lot: 2, entry: 27800 }, 27850), 100)
  assert.equal(paperPnl({ symbol: "US30", direction: "SELL", lot: 0.5, entry: 50400 }, 50500), -50)
})

test("custos simulados índices: spread/slippage em pontos, stop curto bloqueia", () => {
  assert.equal(marketFillCost("US100"), 2) // 2/2 + 1
  assert.equal(entryFill("US100", "BUY", 27800), 27802)
  assert.equal(marketFillCost("US30"), 4) // 4/2 + 2
  assert.ok(costInR("US100", 50) < MAX_COST_R)
  assert.ok(costInR("US30", 20) > MAX_COST_R) // 8 pts ida+volta / 20 = 0.4R
})

function candles(tfMin: number, n: number, endMs: number, base = 27800): Candle[] {
  return Array.from({ length: n }, (_, i) => {
    const t = endMs - (n - 1 - i) * tfMin * 60_000
    const c = base + Math.sin(i / 5)
    return { t, o: c, h: c + 1, l: c - 1, c, v: 0 }
  })
}

test("qualidade índices: fechado não penaliza atraso/gaps; aberto e parado bloqueia", () => {
  const fridayClose = Date.parse("2026-12-25T21:00:00Z") // sexta 16:00 ET
  const byTf = Object.fromEntries(
    [["1m", 1], ["5m", 5], ["15m", 15], ["30m", 30], ["1h", 60], ["4h", 240], ["1d", 1440]]
      .map(([tf, m]) => [tf, candles(m as number, 220, fridayClose - (m as number) * 60_000)]),
  )
  const price = byTf["15m"].at(-1)!.c
  const sunday = Date.parse("2026-12-27T15:00:00Z")
  const closed = assessFeedQuality({
    symbol: "US100", price, candlesByTf: byTf, proxySpreadBps: null,
    nowMs: sunday, marketOpen: false,
  })
  assert.ok(closed.grade === "A" || closed.grade === "B", `${closed.grade} ${closed.score} ${closed.issues}`)
  assert.match(closed.issues.join(" "), /fechado/)
  // Mesmas velas paradas mas sessão supostamente aberta (feriado/feed partido)
  const staleOpen = assessFeedQuality({
    symbol: "US100", price, candlesByTf: byTf, proxySpreadBps: null,
    nowMs: sunday, marketOpen: true,
  })
  assert.equal(feedQualityOkForAuto(staleOpen), false)
})

function trendInput(over: Partial<SignalInput> = {}): SignalInput {
  const end = Date.parse("2026-12-29T18:00:00Z")
  const candlesByTf: Partial<Record<Timeframe, Candle[]>> = {}
  for (const tf of TIMEFRAMES) {
    const m = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240, "1d": 1440 }[tf]
    candlesByTf[tf] = Array.from({ length: 220 }, (_, i) => {
      const c = 27000 + i * 4 + Math.sin(i / 3) * 6
      return { t: end - (219 - i) * m * 60_000, o: c - 2, h: c + 3, l: c - 3, c, v: 0 }
    })
  }
  return {
    symbol: "US100", price: candlesByTf["15m"]!.at(-1)!.c, change24hPct: 1,
    candlesByTf, mock: false, source: "test", marketOpen: true,
    session: { name: "Nova Iorque (cash)", note: "test" },
    quality: {
      grade: "A", score: 95, issues: [], proxyDivergencePct: 0,
      proxySpreadBps: null, staleMinutes: 0, checkedAt: new Date(end).toISOString(),
    },
    now: new Date(end),
    ...over,
  }
}

test("veredito índices: fora da sessão cash BLOCKED mesmo com tendência forte", () => {
  const open = buildSignal(trendInput(), calOk, "15m")
  assert.equal(open.session.name, "Nova Iorque (cash)")
  assert.notEqual(open.verdict, "BLOCKED")
  const closed = buildSignal(trendInput({
    marketOpen: false,
    session: { name: "fora da sessão cash NY", note: "test" },
  }), calOk, "15m")
  assert.equal(closed.verdict, "BLOCKED")
  assert.equal(closed.plan, null)
  assert.match(closed.reasons.join(" "), /sessão cash/)
  // Mock continua a bloquear (feed indisponível não abre)
  assert.equal(buildSignal(trendInput({ mock: true, price: null }), calOk, "15m").verdict, "BLOCKED")
})

const now = new Date("2026-12-29T18:00:00Z") // 13:00 ET, sessão cash aberta
const indexReport = (over: Partial<AutoReport> = {}): AutoReport => ({
  symbol: "US100", primaryTf: "15m", verdict: "BUY", score: 62, mock: false,
  confidence: 80, confluence: { aligned: 5, total: 7 }, rsi: 58,
  closedCandleAt: now.getTime(), signalOnClosedCandle: true,
  price: 27800, calendar: calOk, updatedAt: now.toISOString(),
  session: "Nova Iorque (cash)",
  volatility: { regime: "normal", percentile: 50, atrPct: 0.1 },
  quality: {
    grade: "A", score: 95, issues: [], proxyDivergencePct: 0,
    proxySpreadBps: null, staleMinutes: 0, checkedAt: now.toISOString(),
  },
  plan: {
    direction: "BUY", entry: 27800, stopLoss: 27750, takeProfit1: 27890,
    takeProfit2: 27925, riskReward1: 1.8, riskReward2: 2.5,
    invalidation: "Fecho 15m abaixo de 27750", basis: "test",
  },
  ...over,
})
const prevWait = {
  verdict: "WAIT" as const, score: 10,
  closedCandleAt: now.getTime() - 15 * 60_000, at: now.toISOString(),
}
const openArgs = (over: Partial<Parameters<typeof evaluateAutoOpen>[0]> = {}) => ({
  enabled: true, report: indexReport(), checklistOk: true,
  settings: { balance: 10000, riskPct: 1, drawdown: { baseEquityEur: 10000, baseAt: "2026-12-29T00:00:00Z", day: "2026-12-29", dayStartEquityEur: 10000 } },
  trades: [] as PaperTrade[], now, id: "idx1", previousSignal: prevWait, ...over,
})

test("auto-paper índices: abre em sessão cash NY com regras fortes intactas", () => {
  const d = evaluateAutoOpen(openArgs())
  assert.ok(d.trade, d.reasons.join(" "))
  assert.equal(d.trade.symbol, "US100")
  // fill 27802 (custos), distância efetiva 54 pts × 1 = 54 €/lote ⇒ 1.85 lotes
  assert.equal(d.trade.lot, 1.85)
  assert.ok((d.trade.riskAmount ?? 999) <= 100)
  // US30 idem (plano em pontos do Dow)
  const d30 = evaluateAutoOpen(openArgs({
    report: indexReport({
      symbol: "US30", price: 50400, verdict: "SELL", score: -62, rsi: 42,
      plan: {
        direction: "SELL", entry: 50400, stopLoss: 50480, takeProfit1: 50256,
        takeProfit2: 50200, riskReward1: 1.8, riskReward2: 2.5,
        invalidation: "test", basis: "test",
      },
    }),
  }))
  assert.ok(d30.trade, d30.reasons.join(" "))
})

test("auto-paper índices: fora da sessão cash / mock / fraco nunca abre", () => {
  const fora = evaluateAutoOpen(openArgs({
    report: indexReport({ session: "fora da sessão cash NY" }),
  }))
  assert.equal(fora.trade, null)
  assert.match(fora.reasons.join(" "), /sessão cash NY/)
  assert.equal(evaluateAutoOpen(openArgs({
    report: indexReport({ session: "Londres" }),
  })).trade, null)
  assert.equal(evaluateAutoOpen(openArgs({
    report: indexReport({ mock: true }),
  })).trade, null)
  assert.equal(evaluateAutoOpen(openArgs({
    report: indexReport({ score: 40 }),
  })).trade, null)
  assert.equal(evaluateAutoOpen(openArgs({
    report: indexReport({ verdict: "WAIT", plan: null }),
  })).trade, null)
})

test("resultados/exposição incluem os 4 símbolos", () => {
  assert.deepEqual(SYMBOLS, ["XAUUSD", "BTCUSD", "US100", "US30"])
  const closed: PaperTrade = {
    id: "a", symbol: "US30", direction: "BUY", lot: 1, entry: 50400,
    stopLoss: 50320, takeProfit: 50544, openedAt: "2026-12-29T15:00:00Z",
    closedAt: "2026-12-29T16:00:00Z", exit: 50544, pnl: 144, timeframe: "15m",
    auto: true, riskAmount: 80, rMultiple: 1.8,
  }
  const groups = statsBySymbol([closed])
  assert.deepEqual(groups.map((g) => g.key), SYMBOLS)
  assert.equal(groups.find((g) => g.key === "US30")!.stats.trades, 1)
  assert.equal(filterTrades([closed], { timeframe: "all", symbol: "US30", state: "all" }).length, 1)
  assert.equal(filterTrades([closed], { timeframe: "all", symbol: "US100", state: "all" }).length, 0)
  const exp = exposure([], { balance: 10000, riskPct: 1, drawdown: { baseEquityEur: 10000, baseAt: "2026-12-29T00:00:00Z", day: "2026-12-29", dayStartEquityEur: 10000 } })
  assert.deepEqual(Object.keys(exp.bySymbol), SYMBOLS)
})

test("correlação alinha velas cash (:30) com Binance (:00) por bucket de hora", () => {
  const base = Date.parse("2026-12-29T14:30:00Z")
  const idx: Candle[] = Array.from({ length: 40 }, (_, i) => {
    const c = 27800 + Math.sin(i / 2) * 50 + i * 3
    return { t: base + i * 3600_000, o: c, h: c, l: c, c, v: 0 }
  })
  const eur: Candle[] = idx.map((c) => ({ ...c, t: c.t - 1800_000, c: 1.08 + (c.c - 27800) / 100000 }))
  const corr = correlation(idx, eur)
  assert.equal(corr.n, 39)
  assert.ok((corr.value ?? 0) > 0.9)
})
