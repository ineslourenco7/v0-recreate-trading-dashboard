import { test } from "node:test"
import assert from "node:assert/strict"
import {
  cooldownMinutes, evaluateAutoClose, evaluateAutoOpen, lossPause, rMultiple,
  runAutoCloses, runAutoCycle, timeStopMinutes,
  type AutoReport, type AutoRiskSettings,
} from "./autopaper.ts"
import type { CalendarState, PaperTrade } from "./cockpit.ts"

const calOk: CalendarState = { available: true, blocked: false, nextEvent: null, minutesToNext: null, source: "test" }
const now = new Date("2026-12-29T10:00:00Z")
const settings: AutoRiskSettings = { balance: 10000, riskPct: 1, dailyLimitPct: 3 }

const report = (over: Partial<AutoReport> = {}): AutoReport => ({
  symbol: "XAUUSD", primaryTf: "15m", verdict: "BUY", score: 48, mock: false,
  price: 3600, calendar: calOk, updatedAt: now.toISOString(),
  plan: {
    direction: "BUY", entry: 3600, stopLoss: 3590, takeProfit1: 3618, takeProfit2: 3625,
    riskReward1: 1.8, riskReward2: 2.5, invalidation: "Fecho 15m abaixo de 3590", basis: "test",
  },
  ...over,
})
const openArgs = (over: Partial<Parameters<typeof evaluateAutoOpen>[0]> = {}) => ({
  enabled: true, report: report(), checklistOk: true, settings,
  trades: [] as PaperTrade[], now, id: "t1", ...over,
})
const trade = (over: Partial<PaperTrade> = {}): PaperTrade => ({
  id: "x", symbol: "XAUUSD", direction: "BUY", lot: 0.1, entry: 3600, stopLoss: 3590,
  takeProfit: 3618, openedAt: "2026-12-29T09:00:00Z", closedAt: null, exit: null, pnl: null,
  timeframe: "15m", auto: true, riskAmount: 100, ...over,
})
const closedLoss = (id: string, closedAt: string, pnl = -100): PaperTrade =>
  trade({ id, closedAt, exit: 3590, pnl, closeReason: "SL" })

test("abre BUY válido com lote/risco do plano", () => {
  const d = evaluateAutoOpen(openArgs())
  assert.ok(d.trade)
  assert.equal(d.trade.direction, "BUY")
  assert.equal(d.trade.lot, 0.1) // 1% de 10000 = 100€; SL 10 × 100oz = 1000€/lote
  assert.equal(d.trade.riskAmount, 100)
  assert.equal(d.trade.timeframe, "15m")
  assert.equal(d.trade.auto, true)
})

test("toggle desligado, WAIT/BLOCKED e sem plano nunca abrem", () => {
  assert.equal(evaluateAutoOpen(openArgs({ enabled: false })).trade, null)
  assert.equal(evaluateAutoOpen(openArgs({ report: report({ verdict: "WAIT", plan: null }) })).trade, null)
  assert.equal(evaluateAutoOpen(openArgs({ report: report({ verdict: "BLOCKED", plan: null }) })).trade, null)
  assert.equal(evaluateAutoOpen(openArgs({ report: report({ plan: null }) })).trade, null)
})

test("mock nunca abre, mesmo com BUY", () => {
  const d = evaluateAutoOpen(openArgs({ report: report({ mock: true }) }))
  assert.equal(d.trade, null)
  assert.match(d.reasons.join(" "), /mock/)
  assert.equal(evaluateAutoOpen(openArgs({ report: report({ price: null }) })).trade, null)
})

test("calendário indisponível ou janela de notícia bloqueia", () => {
  assert.equal(evaluateAutoOpen(openArgs({
    report: report({ calendar: { ...calOk, available: false } }),
  })).trade, null)
  assert.equal(evaluateAutoOpen(openArgs({
    report: report({ calendar: { ...calOk, blocked: true } }),
  })).trade, null)
})

test("checklist incompleta bloqueia", () => {
  const d = evaluateAutoOpen(openArgs({ checklistOk: false }))
  assert.equal(d.trade, null)
  assert.match(d.reasons.join(" "), /[Cc]hecklist/)
})

test("máx 1 posição por símbolo+TF; outro TF/símbolo pode", () => {
  assert.equal(evaluateAutoOpen(openArgs({ trades: [trade()] })).trade, null)
  assert.ok(evaluateAutoOpen(openArgs({ trades: [trade({ timeframe: "1h" })] })).trade)
  // Trade manual antigo sem TF bloqueia o símbolo (conservador)
  assert.equal(evaluateAutoOpen(openArgs({ trades: [trade({ timeframe: undefined, auto: false })] })).trade, null)
})

test("risco inválido bloqueia: R:R baixo, lote mínimo, relatório velho, preço longe do plano", () => {
  const weakPlan = { ...report().plan!, takeProfit1: 3610, riskReward1: 1 }
  assert.equal(evaluateAutoOpen(openArgs({ report: report({ plan: weakPlan }) })).trade, null)
  assert.equal(evaluateAutoOpen(openArgs({ settings: { ...settings, balance: 100 } })).trade, null)
  assert.equal(evaluateAutoOpen(openArgs({
    report: report({ updatedAt: "2026-12-29T09:50:00Z" }),
  })).trade, null)
  assert.equal(evaluateAutoOpen(openArgs({ report: report({ price: 3605 }) })).trade, null)
})

test("pausa após 2 losses hoje; retoma no dia seguinte", () => {
  const losses = [closedLoss("a", "2026-12-29T08:00:00Z"), closedLoss("b", "2026-12-29T09:00:00Z")]
  assert.equal(lossPause(losses, now), true)
  assert.equal(evaluateAutoOpen(openArgs({ trades: losses })).trade, null)
  const tomorrow = new Date("2026-12-30T10:00:00Z")
  assert.equal(lossPause(losses, tomorrow), false)
  assert.ok(evaluateAutoOpen(openArgs({
    trades: losses, now: tomorrow, report: report({ updatedAt: tomorrow.toISOString() }),
  })).trade)
  // Um win pelo meio quebra a sequência
  const withWin = [closedLoss("a", "2026-12-29T08:00:00Z"),
    trade({ id: "w", closedAt: "2026-12-29T08:30:00Z", exit: 3618, pnl: 180 }),
    closedLoss("b", "2026-12-29T09:00:00Z")]
  assert.equal(lossPause(withWin, now), false)
})

test("limite diário atingido bloqueia abertura", () => {
  const big = [closedLoss("a", "2026-12-29T08:00:00Z", -300)] // 3% de 10000
  const d = evaluateAutoOpen(openArgs({ trades: big }))
  assert.equal(d.trade, null)
  assert.match(d.reasons.join(" "), /Limite diário/)
})

test("cooldown após fecho auto no mesmo símbolo+TF", () => {
  const justClosed = [trade({ closedAt: "2026-12-29T09:55:00Z", exit: 3618, pnl: 180, closeReason: "TP" })]
  assert.equal(evaluateAutoOpen(openArgs({ trades: justClosed })).trade, null)
  const longAgo = [trade({ closedAt: "2026-12-29T09:30:00Z", exit: 3618, pnl: 180, closeReason: "TP" })]
  assert.ok(evaluateAutoOpen(openArgs({ trades: longAgo })).trade)
  assert.equal(cooldownMinutes("15m"), 15)
  assert.equal(cooldownMinutes("1m"), 5)
})

test("fecha por SL ao preço observado e por TP ao nível", () => {
  const t = trade()
  assert.deepEqual(
    evaluateAutoClose(t, { symbol: "XAUUSD", price: 3588, mock: false }, now),
    { exit: 3588, reason: "SL" })
  assert.deepEqual(
    evaluateAutoClose(t, { symbol: "XAUUSD", price: 3622, mock: false }, now),
    { exit: 3618, reason: "TP" })
  const sell = trade({ direction: "SELL", stopLoss: 3610, takeProfit: 3582 })
  assert.equal(evaluateAutoClose(sell, { symbol: "XAUUSD", price: 3611, mock: false }, now)?.reason, "SL")
  assert.equal(evaluateAutoClose(sell, { symbol: "XAUUSD", price: 3580, mock: false }, now)?.exit, 3582)
})

test("mock/sem preço nunca fecha; manual nunca é fechado pelo auto", () => {
  assert.equal(evaluateAutoClose(trade(), { symbol: "XAUUSD", price: 3500, mock: true }, now), null)
  assert.equal(evaluateAutoClose(trade(), { symbol: "XAUUSD", price: null, mock: false }, now), null)
  assert.equal(evaluateAutoClose(trade({ auto: false }), { symbol: "XAUUSD", price: 3500, mock: false }, now), null)
  assert.equal(evaluateAutoClose(trade(), { symbol: "BTCUSD", price: 3500, mock: false }, now), null)
})

test("invalidação quando score inverte além do limiar; time-stop 48 velas", () => {
  const t = trade()
  assert.equal(evaluateAutoClose(t,
    { symbol: "XAUUSD", price: 3598, mock: false, score: -40, verdict: "SELL" }, now)?.reason, "invalidation")
  assert.equal(evaluateAutoClose(t,
    { symbol: "XAUUSD", price: 3598, mock: false, score: -10, verdict: "WAIT" }, now), null)
  assert.equal(timeStopMinutes("15m"), 720)
  assert.equal(timeStopMinutes("1d"), 7 * 1440)
  const old = trade({ openedAt: "2026-12-28T20:00:00Z" }) // 14h > 12h (48×15m)
  assert.equal(evaluateAutoClose(old, { symbol: "XAUUSD", price: 3602, mock: false }, now)?.reason, "time-stop")
})

test("ciclo: fecha SL, regista PnL/R/journal e não reabre no mesmo ciclo", () => {
  const open = trade()
  const r = runAutoCycle({
    enabled: true, reports: [report({ price: 3589, verdict: "WAIT", plan: null, score: -5 })],
    checklistOk: true, settings, trades: [open], now, newId: () => "n1",
  })
  const closed = r.trades.find((t) => t.id === "x")!
  assert.equal(closed.closeReason, "SL")
  assert.equal(closed.pnl, -110) // (3589-3600)×100×0.1
  assert.equal(rMultiple(closed), -1.1)
  assert.equal(r.events.length, 1)
  assert.match(r.events[0].text, /stop loss/)
})

test("ciclo: abre nos dois símbolos, respeita pausa/limite após fechos", () => {
  const btc = report({
    symbol: "BTCUSD", price: 100000, score: -50, verdict: "SELL",
    plan: {
      direction: "SELL", entry: 100000, stopLoss: 100500, takeProfit1: 99100, takeProfit2: 98750,
      riskReward1: 1.8, riskReward2: 2.5, invalidation: "x", basis: "test",
    },
  })
  const r = runAutoCycle({
    enabled: true, reports: [report(), btc], checklistOk: true, settings,
    trades: [], now, newId: (() => { let i = 0; return () => `n${++i}` })(),
  })
  assert.equal(r.trades.filter((t) => !t.closedAt).length, 2)
  assert.equal(r.events.filter((e) => e.kind === "opened").length, 2)
  // Com toggle desligado não abre, mas fecha gestão continua
  const off = runAutoCycle({
    enabled: false, reports: [report({ price: 3620, verdict: "WAIT", plan: null })],
    checklistOk: true, settings, trades: [trade()], now, newId: () => "n9",
  })
  assert.equal(off.trades[0].closeReason, "TP")
  assert.equal(off.trades.length, 1)
})

test("segue 1m/5m/15m × XAU/BTC em simultâneo: até 6 posições, 1 por slot", () => {
  const reports: AutoReport[] = []
  for (const symbol of ["XAUUSD", "BTCUSD"] as const) {
    for (const tf of ["15m", "5m", "1m"] as const) {
      reports.push(symbol === "XAUUSD"
        ? report({ primaryTf: tf })
        : report({
          symbol, primaryTf: tf, price: 100000, score: 50,
          plan: {
            direction: "BUY", entry: 100000, stopLoss: 99500, takeProfit1: 100900, takeProfit2: 101250,
            riskReward1: 1.8, riskReward2: 2.5, invalidation: "x", basis: "test",
          },
        }))
    }
  }
  // Limite diário largo para o teto de risco aberto não travar os 6 slots
  const wide = { balance: 10000, riskPct: 1, dailyLimitPct: 10 }
  let i = 0
  const r = runAutoCycle({
    enabled: true, reports, checklistOk: true, settings: wide,
    trades: [], now, newId: () => `s${++i}`,
  })
  assert.equal(r.trades.filter((t) => !t.closedAt).length, 6)
  const slots = new Set(r.trades.map((t) => `${t.symbol}-${t.timeframe}`))
  assert.equal(slots.size, 6)
  // Segundo ciclo igual não duplica slots
  const r2 = runAutoCycle({
    enabled: true, reports, checklistOk: true, settings: wide,
    trades: r.trades, now, newId: () => `s${++i}`,
  })
  assert.equal(r2.trades.filter((t) => !t.closedAt).length, 6)
  // Com limite diário 3% e risco 1%/trade, o teto de risco aberto trava em 3
  const capped = runAutoCycle({
    enabled: true, reports, checklistOk: true, settings,
    trades: [], now, newId: () => `s${++i}`,
  })
  assert.equal(capped.trades.filter((t) => !t.closedAt).length, 3)
})

test("runAutoCloses por tick de preço (outro símbolo também fecha)", () => {
  const btcTrade = trade({ id: "b", symbol: "BTCUSD", entry: 100000, stopLoss: 99500, takeProfit: 100900, lot: 0.2, riskAmount: 100 })
  const r = runAutoCloses([trade(), btcTrade], [
    { symbol: "XAUUSD", price: 3601, mock: false },
    { symbol: "BTCUSD", price: 100950, mock: false },
  ], now)
  assert.equal(r.trades.find((t) => t.id === "b")?.closeReason, "TP")
  assert.equal(r.trades.find((t) => t.id === "x")?.closedAt, null)
})
