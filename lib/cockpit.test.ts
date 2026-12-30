import { test } from "node:test"
import assert from "node:assert/strict"
import {
  analyze, calcRisk, drawdownStatus, initialDrawdownState, lisbonDayKey,
  normalizeDrawdownState, paperPnl, consecutiveLosses, withUpdatedDayStart,
  type CalendarState, type DrawdownState, type FeedSnapshot, type PaperTrade,
} from "./cockpit.ts"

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
  const r = calcRisk({ symbol: "XAUUSD", balance: 10000, riskPct: 1, entry: 3600, stopLoss: 3590, takeProfit: 3620, consecutiveLosses: 0 })
  assert.equal(r.riskAmount, 100)
  assert.equal(r.lot, 0.1)
  assert.equal(r.rewardRisk, 2)
  assert.equal(r.blocked, false)
  const b = calcRisk({ symbol: "BTCUSD", balance: 10000, riskPct: 1, entry: 50000, stopLoss: 49500, consecutiveLosses: 2 })
  assert.equal(b.blocked, true)
  assert.match(b.blockReasons.join(" "), /2 losses/)
})
test("paper pnl and loss streak", () => {
  assert.equal(paperPnl({ symbol: "XAUUSD", direction: "BUY", lot: 0.1, entry: 3600 }, 3610), 100)
  assert.equal(paperPnl({ symbol: "BTCUSD", direction: "SELL", lot: 0.5, entry: 50000 }, 51000), -500)
  const t = (pnl: number, d: string): PaperTrade => ({ id: d, symbol: "BTCUSD", direction: "BUY", lot: 0.1, entry: 1, stopLoss: 0, takeProfit: null, openedAt: d, closedAt: d, exit: 1, pnl })
  assert.equal(consecutiveLosses([t(10, "2026-12-29T01:00:00Z"), t(-5, "2026-12-29T02:00:00Z"), t(-5, "2026-12-29T03:00:00Z")]), 2)
})

/* ---- Piso diário fixo: banca de início do dia × 0,94, reset Lisbon ---- */
const closedTrade = (over: Partial<PaperTrade>): PaperTrade => ({
  id: "c", symbol: "XAUUSD", direction: "BUY", lot: 0.1, entry: 3600,
  stopLoss: 3590, takeProfit: 3618, openedAt: "2026-12-30T08:00:00Z",
  closedAt: "2026-12-30T09:00:00Z", exit: 3618, pnl: 0, ...over,
})

test("piso hoje: migração banca 1023.50, piso fixo 962.09, sem bloqueio", () => {
  const now = new Date("2026-12-30T10:00:00Z")
  const state = normalizeDrawdownState(null, now)
  assert.equal(state.baseEquityEur, 1023.5)
  assert.equal(state.day, "2026-12-30")
  assert.equal(state.dayStartEquityEur, 1023.5)
  const st = drawdownStatus([], state, now)
  assert.equal(st.equityEur, 1023.5)
  assert.equal(st.floorEur, 962.09)
  assert.equal(st.distanceEur, 61.41)
  assert.equal(st.drawdownPct, 0)
  assert.equal(st.blocked, false)
  // Estado guardado inválido também migra para 1023.50.
  assert.equal(normalizeDrawdownState({ lixo: true }, now).baseEquityEur, 1023.5)
})

test("piso NÃO sobe com lucro: início 1000, sobe 1100, piso fica 940", () => {
  const state: DrawdownState = {
    baseEquityEur: 1000, baseAt: "2026-12-30T00:00:00Z",
    day: "2026-12-30", dayStartEquityEur: 1000,
  }
  const now = new Date("2026-12-30T15:00:00Z")
  const up = drawdownStatus([closedTrade({ pnl: 100 })], state, now)
  assert.equal(up.equityEur, 1100)
  assert.equal(up.dayStartEquityEur, 1000)
  assert.equal(up.floorEur, 940) // não 1034: sem pico/trailing
  assert.equal(up.blocked, false)
  // Cai de volta a 1000 (queda de 100 desde o máximo): continua livre.
  const back = drawdownStatus(
    [closedTrade({ id: "a", pnl: 100 }), closedTrade({ id: "b", pnl: -100 })], state, now)
  assert.equal(back.equityEur, 1000)
  assert.equal(back.floorEur, 940)
  assert.equal(back.blocked, false)
  // Só bloqueia ao cair ao piso fixo (≤940), com distância/queda certas.
  const atFloor = drawdownStatus([closedTrade({ pnl: -60 })], state, now)
  assert.equal(atFloor.equityEur, 940)
  assert.equal(atFloor.blocked, true)
  assert.equal(atFloor.drawdownPct, 6)
  assert.equal(atFloor.distanceEur, 0)
  const above = drawdownStatus([closedTrade({ pnl: -59.99 })], state, now)
  assert.equal(above.blocked, false)
  assert.equal(above.distanceEur, 0.01)
})

test("equity sem duplicar legado: antes da base não conta; pré-base escala", () => {
  const state = initialDrawdownState(new Date("2026-12-30T07:00:00Z"))
  const now = new Date("2026-12-30T15:00:00Z")
  // Fechado antes da base (já está na banca composta 1023.50): ignora.
  const before = closedTrade({
    openedAt: "2026-12-29T08:00:00Z", closedAt: "2026-12-29T09:00:00Z", pnl: 500,
  })
  assert.equal(drawdownStatus([before], state, now).equityEur, 1023.5)
  // Aberto antes da base na escala legada 10000, fechado depois:
  // -1000 legado = -102.35 à banca base (×1023.5/10000), não -1000.
  const legacy = closedTrade({
    openedAt: "2026-12-29T08:00:00Z", closedAt: "2026-12-30T09:00:00Z", pnl: -1000,
  })
  const st = drawdownStatus([legacy], state, now)
  assert.equal(st.closedPnlEur, -102.35)
  assert.equal(st.equityEur, 921.15)
  assert.equal(st.blocked, true) // abaixo do piso 962.09
  // Aberto depois da base: PnL bruto € conta inteiro.
  const fresh = closedTrade({ pnl: -20 })
  assert.equal(drawdownStatus([fresh], state, now).equityEur, 1003.5)
})

test("reset Europe/Lisbon: dia novo recomeça banca de início e piso", () => {
  const state: DrawdownState = {
    baseEquityEur: 1023.5, baseAt: "2026-12-29T07:00:00Z",
    day: "2026-12-29", dayStartEquityEur: 1023.5,
  }
  const loss = closedTrade({
    openedAt: "2026-12-29T08:00:00Z", closedAt: "2026-12-29T09:00:00Z", pnl: -100,
  })
  // 29 dez (Lisboa = UTC no inverno): equity 923.50 ≤ piso 962.09, bloqueado.
  const yesterday = drawdownStatus([loss], state, new Date("2026-12-29T23:30:00Z"))
  assert.equal(yesterday.day, "2026-12-29")
  assert.equal(yesterday.blocked, true)
  // 30 dez 00:30 Lisboa: reset — início = equity 923.50, piso 868.09, livre.
  const today = drawdownStatus([loss], state, new Date("2026-12-30T00:30:00Z"))
  assert.equal(today.day, "2026-12-30")
  assert.equal(today.dayStartEquityEur, 923.5)
  assert.equal(today.floorEur, 868.09)
  assert.equal(today.blocked, false)
  const persisted = withUpdatedDayStart(state, today)
  assert.equal(persisted.day, "2026-12-30")
  assert.equal(persisted.dayStartEquityEur, 923.5)
  // Mesmo dia: estado não muda (banca de início fixa).
  assert.equal(withUpdatedDayStart(persisted, today), persisted)
})

test("timezone Lisbon com DST: verão UTC+1 muda o dia às 23:00Z", () => {
  assert.equal(lisbonDayKey(new Date("2026-06-01T22:59:00Z")), "2026-06-01")
  assert.equal(lisbonDayKey(new Date("2026-06-01T23:30:00Z")), "2026-06-02")
  assert.equal(lisbonDayKey(new Date("2026-12-30T23:30:00Z")), "2026-12-30")
  assert.equal(lisbonDayKey(new Date("2026-12-31T00:30:00Z")), "2026-12-31")
})

test("calcRisk manual: piso bloqueia, acima do piso não há outro limite", () => {
  const base = {
    symbol: "XAUUSD" as const, balance: 1000, riskPct: 2, entry: 3600,
    stopLoss: 3590, takeProfit: 3620, consecutiveLosses: 0,
  }
  const blocked = calcRisk({
    ...base, balance: 940,
    drawdown: { blocked: true, equityEur: 940, dayStartEquityEur: 1000, floorEur: 940 },
  })
  assert.equal(blocked.blocked, true)
  assert.match(blocked.blockReasons.join(" "), /Piso diário atingido/)
  const free = calcRisk({
    ...base,
    drawdown: { blocked: false, equityEur: 1000, dayStartEquityEur: 1000, floorEur: 940 },
  })
  assert.equal(free.blocked, false)
})
