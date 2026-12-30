import { test } from "node:test"
import assert from "node:assert/strict"
import {
  computeStats, equityCurve, filterTrades, profitFactorLabel,
  statsBySymbol, statsByTimeframe,
} from "./results.ts"
import type { PaperTrade } from "./cockpit.ts"

const t = (over: Partial<PaperTrade>): PaperTrade => ({
  id: Math.random().toString(36), symbol: "XAUUSD", direction: "BUY", lot: 0.1,
  entry: 3600, stopLoss: 3590, takeProfit: 3618,
  openedAt: "2026-12-29T09:00:00Z", closedAt: "2026-12-29T10:00:00Z",
  exit: 3618, pnl: 180, timeframe: "15m", auto: true, riskAmount: 100, ...over,
})
const sample: PaperTrade[] = [
  t({ id: "1", closedAt: "2026-12-29T10:00:00Z", pnl: 180 }), // +1.8R 15m XAU
  t({ id: "2", closedAt: "2026-12-29T11:00:00Z", pnl: -100, timeframe: "5m" }), // -1R
  t({ id: "3", closedAt: "2026-12-29T12:00:00Z", pnl: -100, timeframe: "1m", symbol: "BTCUSD" }),
  t({ id: "4", closedAt: "2026-12-29T13:00:00Z", pnl: 90, timeframe: "1m", symbol: "BTCUSD" }), // +0.9R
  t({ id: "5", closedAt: null, exit: null, pnl: null, timeframe: "5m" }), // aberto: não conta
]

test("stats: winrate, profit factor, net, R, drawdown", () => {
  const s = computeStats(sample)
  assert.equal(s.trades, 4)
  assert.equal(s.wins, 2)
  assert.equal(s.losses, 2)
  assert.equal(s.winRate, 50)
  assert.equal(s.grossProfit, 270)
  assert.equal(s.grossLoss, -200)
  assert.equal(s.profitFactor, 1.35)
  assert.equal(s.netPnl, 70)
  assert.equal(s.totalR, 0.7)
  // Curva: 180 → 80 → -20 → 70; pico 180, vale -20 ⇒ DD 200
  assert.equal(s.maxDrawdown, 200)
  assert.equal(s.maxDrawdownR, 2)
  assert.equal(s.best, 180)
  assert.equal(s.worst, -100)
})

test("curva acumulada por ordem de fecho, só fechados", () => {
  const curve = equityCurve([...sample].reverse())
  assert.deepEqual(curve.map((p) => p.cumPnl), [180, 80, -20, 70])
  assert.deepEqual(curve.map((p) => p.cumR), [1.8, 0.8, -0.2, 0.7])
})

test("sem trades / sem losses: labels honestos", () => {
  const empty = computeStats([])
  assert.equal(empty.winRate, null)
  assert.equal(profitFactorLabel(empty), "—")
  const onlyWins = computeStats([t({ pnl: 50 })])
  assert.equal(onlyWins.profitFactor, null)
  assert.match(profitFactorLabel(onlyWins), /∞/)
})

test("breakdown por TF (1/5/15 sempre) e por símbolo", () => {
  const byTf = statsByTimeframe(sample)
  assert.deepEqual(byTf.map((g) => g.key), ["1m", "5m", "15m"])
  assert.equal(byTf[0].stats.trades, 2)
  assert.equal(byTf[0].stats.netPnl, -10)
  assert.equal(byTf[2].stats.winRate, 100)
  const bySym = statsBySymbol(sample)
  assert.equal(bySym[0].stats.netPnl, 80)
  assert.equal(bySym[1].stats.netPnl, -10)
  // TF fora do auto aparece como grupo extra
  const withOther = statsByTimeframe([...sample, t({ timeframe: "1h", pnl: 10 })])
  assert.ok(withOther.some((g) => g.key === "1h"))
})

test("filtros TF/símbolo/estado", () => {
  assert.equal(filterTrades(sample, { timeframe: "all", symbol: "all", state: "all" }).length, 5)
  assert.equal(filterTrades(sample, { timeframe: "1m", symbol: "all", state: "all" }).length, 2)
  assert.equal(filterTrades(sample, { timeframe: "all", symbol: "BTCUSD", state: "closed" }).length, 2)
  assert.equal(filterTrades(sample, { timeframe: "5m", symbol: "XAUUSD", state: "open" }).length, 1)
  assert.equal(filterTrades(sample, { timeframe: "15m", symbol: "BTCUSD", state: "all" }).length, 0)
})

test("calibração por score: buckets, amostra insuficiente não conclui", async () => {
  const { calibrationByScore, calibrationSummary } = await import("./results.ts")
  const mk = (n: number, score: number, pnl: number) =>
    Array.from({ length: n }, (_, i) => t({
      id: `c${score}-${i}`, score, pnl,
      closedAt: `2026-12-29T${String(10 + (i % 10)).padStart(2, "0")}:00:00Z`,
    }))
  const few = calibrationByScore([...mk(5, 60, 100), ...mk(2, 80, -100), t({ id: "old", score: undefined })])
  assert.equal(few.find((b) => b.key === "55-64")?.stats.trades, 5)
  assert.equal(few.find((b) => b.key === "55-64")?.conclusive, false)
  assert.match(few.find((b) => b.key === "55-64")?.verdict ?? "", /Amostra insuficiente/)
  assert.equal(few.find((b) => b.key === "<55")?.stats.trades, 1)
  assert.match(calibrationSummary([...mk(5, 60, 100)]), /amostra insuficiente/)
  assert.match(calibrationSummary([]), /Sem trades fechados/)
  const many = calibrationByScore(mk(35, 70, 50))
  const bucket = many.find((b) => b.key === "65-74")!
  assert.equal(bucket.conclusive, true)
  assert.match(bucket.verdict, /Expectativa positiva/)
  assert.match(calibrationSummary(mk(35, 70, 50)), /conclusiva/)
})
