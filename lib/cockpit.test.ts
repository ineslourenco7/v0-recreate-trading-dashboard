import { test } from "node:test"
import assert from "node:assert/strict"
import { analyze, calcRisk, paperPnl, consecutiveLosses, type CalendarState, type FeedSnapshot, type PaperTrade } from "./cockpit.ts"

const calOk: CalendarState = { available: true, blocked: false, nextEvent: null, minutesToNext: null, source: "test" }
const up = Array.from({ length: 60 }, (_, i) => 100 + i * 0.3 + Math.sin(i / 2) * 3)
const feed = (over: Partial<FeedSnapshot>): FeedSnapshot => ({
  symbol: "BTCUSD", price: 130, change24hPct: 2, closes: up, mock: false,
  source: "test", updatedAt: new Date().toISOString(), ...over,
})

test("mock feed blocks verdict", () => {
  assert.equal(analyze(feed({ mock: true }), calOk).verdict, "BLOCKED")
})
test("news window blocks", () => {
  assert.equal(analyze(feed({}), { ...calOk, blocked: true }).verdict, "BLOCKED")
})
test("calendar unavailable waits", () => {
  assert.equal(analyze(feed({}), { ...calOk, available: false }).verdict, "WAIT")
})
test("strong uptrend can BUY, downtrend can SELL", () => {
  assert.equal(analyze(feed({}), calOk).verdict, "BUY")
  const down = Array.from({ length: 60 }, (_, i) => 200 - i * 0.3 + Math.sin(i / 2) * 3)
  assert.equal(analyze(feed({ closes: down, change24hPct: -2 }), calOk).verdict, "SELL")
})
test("risk lot XAUUSD and blocks", () => {
  const r = calcRisk({ symbol: "XAUUSD", balance: 10000, riskPct: 1, entry: 3600, stopLoss: 3590, takeProfit: 3620, dailyLimitPct: 3, dayPnl: 0, consecutiveLosses: 0 })
  assert.equal(r.riskAmount, 100)
  assert.equal(r.lot, 0.1)
  assert.equal(r.rewardRisk, 2)
  assert.equal(r.blocked, false)
  const b = calcRisk({ symbol: "BTCUSD", balance: 10000, riskPct: 1, entry: 50000, stopLoss: 49500, dailyLimitPct: 3, dayPnl: -300, consecutiveLosses: 2 })
  assert.equal(b.blocked, true)
  assert.ok(b.blockReasons.length >= 2)
})
test("paper pnl and loss streak", () => {
  assert.equal(paperPnl({ symbol: "XAUUSD", direction: "BUY", lot: 0.1, entry: 3600 }, 3610), 100)
  assert.equal(paperPnl({ symbol: "BTCUSD", direction: "SELL", lot: 0.5, entry: 50000 }, 51000), -500)
  const t = (pnl: number, d: string): PaperTrade => ({ id: d, symbol: "BTCUSD", direction: "BUY", lot: 0.1, entry: 1, stopLoss: 0, takeProfit: null, openedAt: d, closedAt: d, exit: 1, pnl })
  assert.equal(consecutiveLosses([t(10, "2026-12-29T01:00:00Z"), t(-5, "2026-12-29T02:00:00Z"), t(-5, "2026-12-29T03:00:00Z")]), 2)
})
