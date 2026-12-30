import { test } from "node:test"
import assert from "node:assert/strict"
import {
  costInR, entryFill, exitFill, marketFillCost, roundTripCost, MAX_COST_R,
} from "./execution.ts"
import { assessFeedQuality, feedQualityOkForAuto } from "./feed-quality.ts"
import type { Candle } from "./indicators.ts"

test("fills simulados são adversos: entrada paga, saída paga, TP só meio spread", () => {
  assert.equal(marketFillCost("XAUUSD"), 0.275) // 0.35/2 + 0.10
  assert.equal(entryFill("XAUUSD", "BUY", 3600), 3600.275)
  assert.equal(entryFill("XAUUSD", "SELL", 3600), 3599.725)
  assert.equal(exitFill("XAUUSD", "BUY", 3618, "limit"), 3617.825)
  assert.equal(exitFill("XAUUSD", "BUY", 3590, "market"), 3589.725)
  assert.equal(exitFill("BTCUSD", "SELL", 99000, "market"), 99022.5)
  assert.equal(roundTripCost("XAUUSD"), 0.55)
  // Stop de 10$ no ouro: custos 0.055R (ok); stop de 2$: 0.275R (bloqueia)
  assert.ok(costInR("XAUUSD", 10) < MAX_COST_R)
  assert.ok(costInR("XAUUSD", 2) > MAX_COST_R)
})

const nowMs = Date.parse("2026-12-29T10:00:00Z")
function candles(tfMin: number, n: number, base = 3600): Candle[] {
  const end = nowMs - tfMin * 60_000 // última vela fechada agora
  return Array.from({ length: n }, (_, i) => {
    const t = end - (n - 1 - i) * tfMin * 60_000
    const c = base + Math.sin(i / 5)
    return { t, o: c, h: c + 0.5, l: c - 0.5, c, v: 100 }
  })
}
const goodByTf = () => Object.fromEntries(
  [["1m", 1], ["5m", 5], ["15m", 15], ["30m", 30], ["1h", 60], ["4h", 240], ["1d", 1440]]
    .map(([tf, m]) => [tf, candles(m as number, 220)]),
)

test("qualidade: feed fresco e coerente = A/B e auto pode abrir", () => {
  const q = assessFeedQuality({
    symbol: "XAUUSD", price: 3600, candlesByTf: goodByTf(),
    proxySpreadBps: 2, nowMs,
  })
  assert.ok(q.grade === "A" || q.grade === "B", `${q.grade} ${q.score} ${q.issues}`)
  assert.equal(feedQualityOkForAuto(q), true)
  assert.ok((q.proxyDivergencePct ?? 99) < 0.35)
})

test("qualidade: divergência spot↔proxy e velas atrasadas degradam/bloqueiam", () => {
  const divergent = assessFeedQuality({
    symbol: "XAUUSD", price: 3650, candlesByTf: goodByTf(),
    proxySpreadBps: 2, nowMs,
  })
  assert.ok(divergent.grade === "C" || divergent.grade === "blocked", divergent.grade)
  assert.equal(feedQualityOkForAuto(divergent), false)
  assert.match(divergent.issues.join(" "), /Divergência/)

  const staleByTf = goodByTf()
  staleByTf["1m"] = candles(1, 220).map((c) => ({ ...c, t: c.t - 60 * 60_000 }))
  staleByTf["5m"] = candles(5, 220).map((c) => ({ ...c, t: c.t - 60 * 60_000 }))
  staleByTf["15m"] = candles(15, 220).map((c) => ({ ...c, t: c.t - 60 * 60_000 }))
  const stale = assessFeedQuality({
    symbol: "BTCUSD", price: 3600, candlesByTf: staleByTf,
    proxySpreadBps: 2, nowMs,
  })
  assert.equal(feedQualityOkForAuto(stale), false)
  assert.match(stale.issues.join(" "), /atrasadas/)

  const noPrice = assessFeedQuality({ symbol: "BTCUSD", price: null, candlesByTf: {}, nowMs })
  assert.equal(noPrice.grade, "blocked")
  assert.equal(feedQualityOkForAuto(null), false)
  assert.equal(feedQualityOkForAuto(undefined), false)
})

test("qualidade: OHLC inválido e poucos TFs penalizam", () => {
  const byTf = goodByTf()
  byTf["15m"] = byTf["15m"].map((c, i) => (i > 200 ? { ...c, h: c.l - 1 } : c))
  const q = assessFeedQuality({
    symbol: "XAUUSD", price: 3600, candlesByTf: byTf, proxySpreadBps: 2, nowMs,
  })
  assert.match(q.issues.join(" "), /OHLC inválido/)
  const few = assessFeedQuality({
    symbol: "XAUUSD", price: 3600,
    candlesByTf: { "15m": candles(15, 220) }, proxySpreadBps: 2, nowMs,
  })
  assert.equal(feedQualityOkForAuto(few), false)
})
