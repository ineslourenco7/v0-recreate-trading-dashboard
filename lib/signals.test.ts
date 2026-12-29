import { test } from "node:test"
import assert from "node:assert/strict"
import {
  adxSeries, atrSeries, bollingerSeries, correlation, emaSeries, last, liquiditySweeps,
  macdSeries, marketStructure, rsiSeries, sessionAt, supportResistance, vwapSeries, type Candle,
} from "./indicators.ts"
import { analyzeTimeframe, backtest, buildPlan, buildSignal } from "./signals.ts"
import type { CalendarState } from "./cockpit.ts"

const calOk: CalendarState = { available: true, blocked: false, nextEvent: null, minutesToNext: null, source: "test" }
function trend(n: number, slope: number, base = 100): Candle[] {
  return Array.from({ length: n }, (_, i) => {
    const c = base + i * slope + Math.sin(i / 3) * Math.abs(slope) * 4
    return { t: i * 900_000, o: c - slope / 2, h: c + 0.4, l: c - 0.4, c, v: 100 + i }
  })
}
const flat = (n: number): Candle[] => Array.from({ length: n }, (_, i) => ({ t: i * 900_000, o: 100, h: 100.2, l: 99.8, c: 100, v: 10 }))

test("EMA/RSI/MACD/ATR/Bollinger/VWAP basics", () => {
  const up = trend(120, 0.3)
  const cl = up.map((c) => c.c)
  assert.ok((last(emaSeries(cl, 9)) ?? 0) > (last(emaSeries(cl, 21)) ?? 0))
  const r = last(rsiSeries(cl)) ?? 0
  assert.ok(r > 55 && r <= 100, `RSI ${r}`)
  assert.ok((last(rsiSeries(trend(120, -0.3, 200).map((c) => c.c))) ?? 100) < 45)
  assert.ok((last(macdSeries(cl).hist) ?? 0) !== 0)
  assert.ok((last(atrSeries(up)) ?? 0) > 0)
  const bb = bollingerSeries(cl)
  assert.ok((last(bb.upper) ?? 0) > (last(bb.lower) ?? 0))
  assert.ok((last(vwapSeries(up)) ?? 0) > 100)
  assert.equal(last(rsiSeries([1, 2, 3])), null)
})

test("ADX separates trend from flat", () => {
  const aUp = last(adxSeries(trend(160, 0.35)).adx) ?? 0
  const aFlat = last(adxSeries(flat(160)).adx) ?? 99
  assert.ok(aUp > aFlat, `${aUp} vs ${aFlat}`)
})

test("structure HH/HL vs LH/LL and S/R levels", () => {
  assert.equal(marketStructure(trend(120, 0.3)).structure, "HH/HL")
  assert.equal(marketStructure(trend(120, -0.3, 200)).structure, "LH/LL")
  const cs = trend(120, 0.3)
  const levels = supportResistance(cs, cs.at(-1)!.c)
  assert.ok(levels.length > 0 && levels.every((l) => l.touches >= 1))
})

test("liquidity sweep detection", () => {
  const cs = flat(60)
  cs.push({ t: 60 * 900_000, o: 100, h: 103, l: 99.9, c: 100.1, v: 50 }) // pavio acima, fecho dentro
  const sw = liquiditySweeps(cs)
  assert.ok(sw.some((s) => s.kind === "buy-side"))
})

test("sessions and correlation", () => {
  assert.equal(sessionAt(new Date("2026-12-29T14:00:00Z")).name, "sobreposição Londres/NY")
  assert.equal(sessionAt(new Date("2026-12-29T03:00:00Z")).name, "Ásia")
  const a = trend(80, 0.3), b = trend(80, 0.6)
  assert.ok((correlation(a, b).value ?? 0) > 0.8)
  assert.equal(correlation(a.slice(0, 5), b.slice(0, 5)).value, null)
})

test("timeframe score sign and components sum", () => {
  const up = analyzeTimeframe("15m", trend(200, 0.3))
  const down = analyzeTimeframe("15m", trend(200, -0.3, 300))
  assert.ok(up.score > 25, `up ${up.score}`)
  assert.ok(down.score < -25, `down ${down.score}`)
  const w = up.components.reduce((s, c) => s + c.weight, 0)
  assert.ok(Math.abs(w - 1) < 1e-9)
  assert.ok(up.components.every((c) => c.value >= -1 && c.value <= 1 && c.detail.length > 0))
})

test("confluence: mock never BUY/SELL; aligned uptrend can BUY with plan", () => {
  // tendência com oscilação (RSI não extremo — tendência pura sem pullback deve dar WAIT por RSI)
  const osc = (slope: number, base = 100): Candle[] => Array.from({ length: 200 }, (_, i) => {
    const c = base + i * slope + Math.sin(i / 2.2) * 3
    return { t: i * 900_000, o: c - slope / 2, h: c + 0.5, l: c - 0.5, c, v: 100 + i }
  })
  const byTf = { "5m": osc(0.22), "15m": osc(0.22), "1h": osc(0.22), "4h": osc(0.22) }
  const price = byTf["15m"].at(-1)!.c
  const live = buildSignal({ symbol: "BTCUSD", price, change24hPct: 2, candlesByTf: byTf, mock: false, source: "test" }, calOk)
  assert.equal(live.verdict, "BUY")
  assert.ok(live.plan && live.plan.stopLoss < live.plan.entry && live.plan.takeProfit1 > live.plan.entry)
  assert.ok(live.plan!.riskReward1 > 0 && live.plan!.invalidation.length > 10)
  assert.ok(live.confidence > 50 && live.confluence.aligned >= 3)
  const mock = buildSignal({ symbol: "BTCUSD", price, change24hPct: 2, candlesByTf: byTf, mock: true, source: "mock" }, calOk)
  assert.equal(mock.verdict, "BLOCKED")
  assert.equal(mock.plan, null)
  const noCal = buildSignal({ symbol: "BTCUSD", price, change24hPct: 2, candlesByTf: byTf, mock: false, source: "test" }, { ...calOk, available: false })
  assert.equal(noCal.verdict, "WAIT")
  const mixed = buildSignal({
    symbol: "BTCUSD", price, change24hPct: 0, mock: false, source: "test",
    candlesByTf: { "5m": osc(0.22), "15m": osc(-0.22, 200), "1h": osc(0.22), "4h": osc(-0.22, 200) },
  }, calOk)
  assert.equal(mixed.verdict, "WAIT")
})

test("plan respects ATR floor and R:R math", () => {
  const p = buildPlan("BUY", 100, 2, [{ price: 99.9, touches: 3, kind: "support", distancePct: -0.1 }], "HH/HL")
  assert.ok(100 - p.stopLoss >= 2.4 - 1e-9, "SL fora do ruído (<0.8 ATR ignorado)")
  assert.ok(Math.abs(p.riskReward1 - (p.takeProfit1 - 100) / (100 - p.stopLoss)) < 0.02)
})

test("backtest runs, is conservative and reports R", () => {
  // série com regimes: subida, descida, subida
  const cs = [...trend(300, 0.25), ...trend(300, -0.25, 175).map((c, i) => ({ ...c, t: (300 + i) * 900_000 })),
    ...trend(300, 0.25, 100).map((c, i) => ({ ...c, t: (600 + i) * 900_000 }))]
  const bt = backtest(cs, "15m", 32, { symbol: "XAUUSD" })
  assert.ok(bt.trades.length > 0)
  assert.equal(bt.wins + bt.losses, bt.trades.length)
  assert.ok(bt.trades.every((t) => ["TP", "SL", "timeout"].includes(t.outcome)))
  assert.ok(bt.disclaimer.includes("não garante"))
  assert.equal(backtest(flat(300), "15m").trades.length, 0)
  // Walk-forward: 4 folds sequenciais somam os trades; amostra assinalada.
  assert.equal(bt.folds.length, 4)
  assert.equal(bt.folds.reduce((sum, f) => sum + f.trades, 0), bt.trades.length)
  assert.ok(bt.folds.every((f, i) => i === 0 || (f.from ?? 0) >= (bt.folds[i - 1].from ?? 0)))
  assert.equal(bt.sample.trades, bt.trades.length)
  assert.match(bt.params, /Walk-forward.*custos simulados/)
  // Custos penalizam: mesmo replay sem custos não pode ser pior em R total.
  const noCosts = backtest(cs, "15m", 32, { symbol: "XAUUSD", costs: false })
  assert.ok(noCosts.totalR >= bt.totalR, `${noCosts.totalR} >= ${bt.totalR}`)
  // Limiar do auto (55) por omissão: nunca mais trades que limiar 32.
  const strict = backtest(cs, "15m")
  assert.equal(strict.threshold, 55)
  assert.ok(strict.trades.length <= bt.trades.length)
  assert.ok(strict.trades.every((t) => Math.abs(t.score) >= 55))
})

test("plan never puts SL on the wrong side (spot vs proxy divergence)", () => {
  // resistência do proxy abaixo do spot: não pode virar SL de SELL abaixo da entrada
  const p = buildPlan("SELL", 3575, 6, [{ price: 3566, touches: 10, kind: "resistance", distancePct: -0.25 }], "LH/LL")
  assert.ok(p.stopLoss > p.entry && p.takeProfit1 < p.entry)
  const b = buildPlan("BUY", 100, 2, [{ price: 101, touches: 5, kind: "support", distancePct: 1 }], "HH/HL")
  assert.ok(b.stopLoss < b.entry && b.takeProfit1 > b.entry)
})

test("primary timeframe drives score/plan and 1m/1d participate", () => {
  const osc = (slope: number, base = 100): Candle[] => Array.from({ length: 200 }, (_, i) => {
    const c = base + i * slope + Math.sin(i / 2.2) * 3
    return { t: i * 900_000, o: c - slope / 2, h: c + 0.5, l: c - 0.5, c, v: 100 + i }
  })
  const byTf = { "1m": osc(0.22), "5m": osc(0.22), "15m": osc(0.22), "30m": osc(0.22), "1h": osc(0.22), "4h": osc(0.22), "1d": osc(-0.22, 200) }
  const price = byTf["15m"].at(-1)!.c
  const a = buildSignal({ symbol: "BTCUSD", price, change24hPct: 1, candlesByTf: byTf, mock: false, source: "t" }, calOk, "15m")
  const b = buildSignal({ symbol: "BTCUSD", price, change24hPct: 1, candlesByTf: byTf, mock: false, source: "t" }, calOk, "1d")
  assert.equal(a.primaryTf, "15m"); assert.equal(b.primaryTf, "1d")
  assert.equal(a.timeframes.length, 7)
  assert.ok(a.score > b.score, `primary up ${a.score} vs primary down ${b.score}`)
  assert.ok(a.plan && a.plan.invalidation.includes("Fecho 15m"))
  const c = buildSignal({ symbol: "BTCUSD", price, change24hPct: 1, candlesByTf: byTf, mock: false, source: "t" }, calOk, "1m")
  assert.ok(c.plan?.invalidation.includes("Fecho 1m"))
})
