import { test } from "node:test"
import assert from "node:assert/strict"
import {
  cooldownMinutes, evaluateAutoClose, evaluateAutoOpen, rMultiple,
  runAutoCloses, runAutoCycle, signalKey, timeStopMinutes, TF_MINUTES,
  type AutoReport, type AutoRiskSettings, type AutoSignalState, type AutoSignalStates,
} from "./autopaper.ts"
import type { CalendarState, PaperTrade } from "./cockpit.ts"

const calOk: CalendarState = { available: true, blocked: false, nextEvent: null, minutesToNext: null, source: "test" }
const now = new Date("2026-12-29T10:00:00Z")
const settings: AutoRiskSettings = {
  balance: 10000, riskPct: 1,
  drawdown: {
    baseEquityEur: 10000, baseAt: "2026-12-29T00:00:00Z",
    day: "2026-12-29", dayStartEquityEur: 10000, // piso do dia: 9400
  },
}

// Relatório forte em transição fresca: score 62, confiança 80, 5/7 TFs,
// RSI 58, sinal da vela 15m fechada às 10:00 (anterior: WAIT às 09:45).
const report = (over: Partial<AutoReport> = {}): AutoReport => ({
  symbol: "XAUUSD", primaryTf: "15m", verdict: "BUY", score: 62, mock: false,
  confidence: 80, confluence: { aligned: 5, total: 7 }, rsi: 58,
  closedCandleAt: now.getTime(), signalOnClosedCandle: true,
  price: 3600, calendar: calOk, updatedAt: now.toISOString(),
  session: "Londres",
  volatility: { regime: "normal", percentile: 50, atrPct: 0.2 },
  quality: {
    grade: "A", score: 95, issues: [], proxyDivergencePct: 0.05,
    proxySpreadBps: 2, staleMinutes: 0, checkedAt: now.toISOString(),
  },
  plan: {
    direction: "BUY", entry: 3600, stopLoss: 3590, takeProfit1: 3618, takeProfit2: 3625,
    riskReward1: 1.8, riskReward2: 2.5, invalidation: "Fecho 15m abaixo de 3590", basis: "test",
  },
  ...over,
})
const prevWait = (tf: AutoReport["primaryTf"] = "15m", at = now): AutoSignalState => ({
  verdict: "WAIT", score: 10,
  closedCandleAt: at.getTime() - TF_MINUTES[tf] * 60_000,
  at: at.toISOString(),
})
const baselines = (reports: AutoReport[]): AutoSignalStates =>
  Object.fromEntries(reports.map((r) => [signalKey(r.symbol, r.primaryTf), prevWait(r.primaryTf)]))
const openArgs = (over: Partial<Parameters<typeof evaluateAutoOpen>[0]> = {}) => ({
  enabled: true, report: report(), checklistOk: true, settings,
  trades: [] as PaperTrade[], now, id: "t1", previousSignal: prevWait(), ...over,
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
  // 1% de 10000 = 100€; fill 3600.275 (custos), distância efetiva 10.55
  // (SL + custo de saída) × 100oz = 1055€/lote ⇒ lote 0.09, risco 94.95€
  assert.equal(d.trade.lot, 0.09)
  assert.equal(d.trade.entry, 3600.275)
  assert.equal(d.trade.riskAmount, 94.95)
  assert.equal(d.trade.takeProfit2, 3625)
  assert.ok((d.trade.costsEur ?? 0) > 0)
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

test("sem pausa por losses: 2+ losses seguidos hoje não bloqueiam (só piso/caps)", () => {
  // 3 losses seguidos hoje (-300): equity 9700 > piso 9400 ⇒ abre na mesma.
  const losses = [
    closedLoss("a", "2026-12-29T07:00:00Z"),
    closedLoss("b", "2026-12-29T08:00:00Z"),
    closedLoss("c", "2026-12-29T09:00:00Z"),
  ]
  const d = evaluateAutoOpen(openArgs({ trades: losses }))
  assert.ok(d.trade, d.reasons.join(" "))
  assert.doesNotMatch(d.reasons.join(" "), /pausa|losses/i)
  // Losses que levam ao piso bloqueiam pelo piso — não por contagem.
  const sunk = [
    closedLoss("a", "2026-12-29T07:00:00Z", -300),
    closedLoss("b", "2026-12-29T08:00:00Z", -300),
  ]
  const blocked = evaluateAutoOpen(openArgs({ trades: sunk }))
  assert.equal(blocked.trade, null)
  assert.match(blocked.reasons.join(" "), /Piso diário atingido/)
  assert.doesNotMatch(blocked.reasons.join(" "), /pausa|2 losses/i)
})

test("sem limite fixo: perder 3% num dia não bloqueia (piso é -6% do início)", () => {
  const big = [closedLoss("a", "2026-12-29T08:00:00Z", -300)] // equity 9700 > piso 9400
  const d = evaluateAutoOpen(openArgs({ trades: big }))
  assert.ok(d.trade, d.reasons.join(" "))
})

test("piso diário fixo: equity ≤94% do início do dia bloqueia auto", () => {
  const atFloor = [closedLoss("a", "2026-12-29T08:00:00Z", -600)] // equity 9400 = piso
  const d = evaluateAutoOpen(openArgs({ trades: atFloor }))
  assert.equal(d.trade, null)
  assert.match(d.reasons.join(" "), /Piso diário atingido/)
  // 1 cêntimo acima do piso já pode abrir (sem outro limite).
  const above = [closedLoss("a", "2026-12-29T08:00:00Z", -599.99)]
  assert.ok(evaluateAutoOpen(openArgs({ trades: above })).trade)
  // Lucro intradia não sobe o piso: +1000 depois -1600 ⇒ equity 9400
  // bloqueia pelo piso fixo; +1000 depois -1000 ⇒ 10000 abre, apesar da
  // queda de 1000 desde o máximo intradia (sem trailing).
  const win = trade({ id: "w", closedAt: "2026-12-29T07:00:00Z", exit: 3618, pnl: 1000 })
  assert.ok(evaluateAutoOpen(openArgs({
    trades: [win, closedLoss("a", "2026-12-29T08:00:00Z", -1000)],
  })).trade)
})

test("piso bloqueado: abertas continuam vigiadas (SL fecha, trailing aperta)", () => {
  const sunk = closedLoss("sunk", "2026-12-29T08:00:00Z", -700) // equity 9300 ≤ 9400
  // SL da posição aberta fecha mesmo bloqueado; nenhuma entrada nova.
  const slCycle = runAutoCycle({
    enabled: true, reports: [report({ price: 3589, verdict: "WAIT", plan: null, score: -5 })],
    checklistOk: true, settings, trades: [trade(), sunk], now, newId: () => "n1",
    signalStates: baselines([report()]),
  })
  assert.equal(slCycle.trades.find((t) => t.id === "x")?.closeReason, "SL")
  assert.equal(slCycle.trades.filter((t) => !t.closedAt).length, 0)
  assert.match(slCycle.blockReasons.join(" "), /Piso diário/)
  // Trailing/BE também gere mesmo bloqueado (+1.5R ⇒ SL aperta p/ 3605).
  const trailCycle = runAutoCycle({
    enabled: true, reports: [report({ price: 3615, verdict: "WAIT", plan: null, score: 5 })],
    checklistOk: true, settings,
    trades: [trade({ takeProfit2: 3625, initialStopLoss: 3590, originalLot: 0.1 }), sunk],
    now, newId: () => "n2", signalStates: baselines([report()]),
  })
  const managed = trailCycle.trades.find((t) => t.id === "x")!
  assert.equal(managed.closedAt, null)
  assert.equal(managed.stopLoss, 3605)
  assert.equal(trailCycle.drawdownStatus.blocked, true)
})

test("piso bloqueia os 4 símbolos; lucro grande não tem limite/TP diário", () => {
  const sunk = [closedLoss("sunk", "2026-12-29T08:00:00Z", -700)]
  for (const symbol of ["XAUUSD", "BTCUSD", "US100", "US30"] as const) {
    const d = evaluateAutoOpen(openArgs({ report: report({ symbol }), trades: sunk }))
    assert.equal(d.trade, null, symbol)
    assert.match(d.reasons.join(" "), /Piso diário/, symbol)
  }
  // +2000 fechados hoje: sem teto de lucro diário, continua a abrir.
  const win = trade({ id: "w", closedAt: "2026-12-29T08:00:00Z", exit: 3618, pnl: 2000 })
  assert.ok(evaluateAutoOpen(openArgs({ trades: [win] })).trade)
})

test("reset Lisbon no ciclo: dia seguinte desbloqueia com novo piso", () => {
  const sunk = closedLoss("sunk", "2026-12-29T08:00:00Z", -700) // equity 9300
  const tomorrow = new Date("2026-12-30T10:00:00Z")
  const r = runAutoCycle({
    enabled: true, checklistOk: true, settings, trades: [sunk], now: tomorrow,
    reports: [report({ updatedAt: tomorrow.toISOString(), closedCandleAt: tomorrow.getTime() })],
    newId: () => "n3",
    signalStates: { "XAUUSD:15m": prevWait("15m", tomorrow) },
  })
  // Novo dia: banca de início = equity 9300, piso 8742 — pode abrir.
  assert.equal(r.drawdown.day, "2026-12-30")
  assert.equal(r.drawdown.dayStartEquityEur, 9300)
  assert.equal(r.drawdownStatus.floorEur, 8742)
  assert.equal(r.drawdownStatus.blocked, false)
  assert.equal(r.trades.filter((t) => !t.closedAt).length, 1)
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
  // Fill de saída com custos: 3589 − 0.275 = 3588.725 ⇒ −112.75€
  assert.equal(closed.exit, 3588.725)
  assert.equal(closed.pnl, -112.75)
  assert.equal(rMultiple(closed), -1.13)
  assert.equal(r.events.length, 1)
  assert.match(r.events[0].text, /stop loss/)
})

test("ciclo: abre nos dois símbolos; desligado não abre mas gere fechos", () => {
  const btc = report({
    symbol: "BTCUSD", price: 100000, score: -62, verdict: "SELL", rsi: 42,
    plan: {
      direction: "SELL", entry: 100000, stopLoss: 100500, takeProfit1: 99100, takeProfit2: 98750,
      riskReward1: 1.8, riskReward2: 2.5, invalidation: "x", basis: "test",
    },
  })
  const r = runAutoCycle({
    enabled: true, reports: [report(), btc], checklistOk: true, settings,
    trades: [], now, newId: (() => { let i = 0; return () => `n${++i}` })(),
    signalStates: baselines([report(), btc]),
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

test("segue 1m/5m/15m × XAU/BTC: caps agregado/símbolo travam exposição duplicada", () => {
  const reports: AutoReport[] = []
  for (const symbol of ["XAUUSD", "BTCUSD"] as const) {
    for (const tf of ["15m", "5m", "1m"] as const) {
      reports.push(symbol === "XAUUSD"
        ? report({ primaryTf: tf })
        : report({
          symbol, primaryTf: tf, price: 100000, score: 62,
          plan: {
            direction: "BUY", entry: 100000, stopLoss: 99500, takeProfit1: 100900, takeProfit2: 101250,
            riskReward1: 1.8, riskReward2: 2.5, invalidation: "x", basis: "test",
          },
        }))
    }
  }
  // Caps agregado (4×1%) e por símbolo (2×1%), sem teto diário, travam
  // em 4 posições: 1m/5m/15m do mesmo símbolo não duplicam exposição.
  let i = 0
  const r = runAutoCycle({
    enabled: true, reports, checklistOk: true, settings,
    trades: [], now, newId: () => `s${++i}`, signalStates: baselines(reports),
  })
  assert.equal(r.trades.filter((t) => !t.closedAt).length, 4)
  const slots = new Set(r.trades.map((t) => `${t.symbol}-${t.timeframe}`))
  assert.equal(slots.size, 4)
  // Segundo ciclo igual não duplica slots
  const r2 = runAutoCycle({
    enabled: true, reports, checklistOk: true, settings,
    trades: r.trades, now, newId: () => `s${++i}`, signalStates: r.signalStates,
  })
  assert.equal(r2.trades.filter((t) => !t.closedAt).length, 4)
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

/* ---- Entradas apertadas: transição fresca + gates de força ---- */

const sellReport = (over: Partial<AutoReport> = {}): AutoReport => report({
  verdict: "SELL", score: -62, rsi: 42,
  plan: {
    direction: "SELL", entry: 3600, stopLoss: 3610, takeProfit1: 3582, takeProfit2: 3575,
    riskReward1: 1.8, riskReward2: 2.5, invalidation: "Fecho 15m acima de 3610", basis: "test",
  },
  ...over,
})

test("transição fresca: WAIT/BLOCKED/oposto → BUY/SELL abre; contínuo não persegue", () => {
  assert.ok(evaluateAutoOpen(openArgs()).trade) // WAIT → BUY
  assert.ok(evaluateAutoOpen(openArgs({
    previousSignal: { ...prevWait(), verdict: "BLOCKED" },
  })).trade)
  assert.ok(evaluateAutoOpen(openArgs({
    previousSignal: { ...prevWait(), verdict: "SELL", score: -40 },
  })).trade) // oposto → BUY
  assert.ok(evaluateAutoOpen(openArgs({ report: sellReport() })).trade) // WAIT → SELL
  const continuous = evaluateAutoOpen(openArgs({
    previousSignal: { ...prevWait(), verdict: "BUY", score: 60 },
  }))
  assert.equal(continuous.trade, null)
  assert.match(continuous.reasons.join(" "), /Sem transição fresca.*já estava BUY/)
  const continuousSell = evaluateAutoOpen(openArgs({
    report: sellReport(), previousSignal: { ...prevWait(), verdict: "SELL", score: -60 },
  }))
  assert.equal(continuousSell.trade, null)
  assert.match(continuousSell.reasons.join(" "), /não perseguir/)
})

test("sem registo anterior ou intervalo >1 vela: regista base, não abre", () => {
  const none = evaluateAutoOpen(openArgs({ previousSignal: null }))
  assert.equal(none.trade, null)
  assert.match(none.reasons.join(" "), /sem registo da vela anterior/)
  const gap = evaluateAutoOpen(openArgs({
    previousSignal: { ...prevWait(), closedCandleAt: now.getTime() - 3 * 15 * 60_000 },
  }))
  assert.equal(gap.trade, null)
  assert.match(gap.reasons.join(" "), /intervalo sem registo/)
})

test("fecho de vela: intra-vela, mesma vela repetida e vela antiga não abrem", () => {
  const intra = evaluateAutoOpen(openArgs({
    report: report({ signalOnClosedCandle: false, closedCandleAt: null }),
  }))
  assert.equal(intra.trade, null)
  assert.match(intra.reasons.join(" "), /fecho de vela 15m/)
  const sameCandle = evaluateAutoOpen(openArgs({
    previousSignal: { verdict: "WAIT", score: 10, closedCandleAt: now.getTime(), at: now.toISOString() },
  }))
  assert.equal(sameCandle.trade, null)
  assert.match(sameCandle.reasons.join(" "), /Sem vela 15m nova fechada/)
  const staleAt = new Date(now.getTime() + 20 * 60_000)
  const stale = evaluateAutoOpen(openArgs({
    now: staleAt, report: report({ updatedAt: staleAt.toISOString() }),
  }))
  assert.equal(stale.trade, null)
  assert.match(stale.reasons.join(" "), /vela.*antiga|Vela.*antiga/)
})

test("score |55| e confiança 65 são mínimos duros (fraco/moderado nunca abre)", () => {
  for (const score of [54, 43, 32, -43]) {
    const d = evaluateAutoOpen(openArgs({ report: report({ score }) }))
    assert.equal(d.trade, null, `score ${score}`)
    assert.match(d.reasons.join(" "), /score/)
  }
  assert.ok(evaluateAutoOpen(openArgs({ report: report({ score: 55 }) })).trade)
  const weakSell = evaluateAutoOpen(openArgs({ report: sellReport({ score: -54 }) }))
  assert.equal(weakSell.trade, null)
  assert.ok(evaluateAutoOpen(openArgs({ report: sellReport({ score: -55 }) })).trade)
  const lowConf = evaluateAutoOpen(openArgs({ report: report({ confidence: 64 }) }))
  assert.equal(lowConf.trade, null)
  assert.match(lowConf.reasons.join(" "), /confiança 64 < 65/)
  assert.ok(evaluateAutoOpen(openArgs({ report: report({ confidence: 65 }) })).trade)
})

test("maioria estrita dos TFs alinhada é obrigatória", () => {
  for (const confluence of [{ aligned: 3, total: 7 }, { aligned: 3, total: 6 }, { aligned: 0, total: 0 }]) {
    const d = evaluateAutoOpen(openArgs({ report: report({ confluence }) }))
    assert.equal(d.trade, null, JSON.stringify(confluence))
    assert.match(d.reasons.join(" "), /TFs alinhados/)
  }
  assert.ok(evaluateAutoOpen(openArgs({
    report: report({ confluence: { aligned: 4, total: 7 } }),
  })).trade)
})

test("distância à entrada ≤0.15R; acima é perseguir e faz skip com motivo", () => {
  // Plano: entrada 3600, SL 3590 ⇒ R=10; 0.15R = 1.5
  assert.ok(evaluateAutoOpen(openArgs({ report: report({ price: 3598.5 }) })).trade)
  const chased = evaluateAutoOpen(openArgs({ report: report({ price: 3598.4 }) }))
  assert.equal(chased.trade, null)
  assert.match(chased.reasons.join(" "), /0\.16R da entrada — não perseguir/)
  const chasedSell = evaluateAutoOpen(openArgs({ report: sellReport({ price: 3601.6 }) }))
  assert.equal(chasedSell.trade, null)
  assert.match(chasedSell.reasons.join(" "), /não perseguir/)
})

test("RSI extremo bloqueia na direção do extremo; desconhecido também", () => {
  const hot = evaluateAutoOpen(openArgs({ report: report({ rsi: 70 }) }))
  assert.equal(hot.trade, null)
  assert.match(hot.reasons.join(" "), /RSI 15m 70 ≥ 70/)
  assert.ok(evaluateAutoOpen(openArgs({ report: report({ rsi: 69 }) })).trade)
  const cold = evaluateAutoOpen(openArgs({ report: sellReport({ rsi: 30 }) }))
  assert.equal(cold.trade, null)
  assert.match(cold.reasons.join(" "), /RSI 15m 30 ≤ 30/)
  assert.ok(evaluateAutoOpen(openArgs({ report: sellReport({ rsi: 31 }) })).trade)
  assert.equal(evaluateAutoOpen(openArgs({ report: report({ rsi: null }) })).trade, null)
})

test("WAIT/BLOCKED/neutro nunca abre, mesmo com score forte registado", () => {
  for (const verdict of ["WAIT", "BLOCKED"] as const) {
    const d = evaluateAutoOpen(openArgs({ report: report({ verdict, plan: null, score: 80 }) }))
    assert.equal(d.trade, null)
  }
  const neutral = evaluateAutoOpen(openArgs({ report: report({ verdict: "WAIT", plan: null, score: -43 }) }))
  assert.equal(neutral.trade, null)
  assert.match(neutral.reasons[0], /score -43/)
})

test("ciclo: transição consome-se na vela — sem registo não abre, regista base e contínuo não abre", () => {
  const strong = report()
  // Sem estado guardado (ex.: primeira vez / após atualização): não abre.
  const first = runAutoCycle({
    enabled: true, reports: [strong], checklistOk: true, settings,
    trades: [], now, newId: () => "a1", signalStates: {},
  })
  assert.equal(first.trades.length, 0)
  assert.match(first.blockReasons[0], /XAUUSD 15m: Sem transição fresca/)
  assert.equal(first.signalStates["XAUUSD:15m"].verdict, "BUY")
  // Vela seguinte, sinal contínuo BUY: continua sem abrir (não perseguir).
  const nextAt = new Date(now.getTime() + 15 * 60_000)
  const nextReport = report({ updatedAt: nextAt.toISOString(), closedCandleAt: nextAt.getTime() })
  const second = runAutoCycle({
    enabled: true, reports: [nextReport], checklistOk: true, settings,
    trades: first.trades, now: nextAt, newId: () => "a2", signalStates: first.signalStates,
  })
  assert.equal(second.trades.length, 0)
  assert.match(second.blockReasons[0], /já estava BUY/)
  // Volta a WAIT numa vela e BUY forte na seguinte: aí sim, abre.
  const waitAt = new Date(nextAt.getTime() + 15 * 60_000)
  const waitCycle = runAutoCycle({
    enabled: true, checklistOk: true, settings, trades: second.trades, now: waitAt,
    reports: [report({ verdict: "WAIT", plan: null, score: 5, updatedAt: waitAt.toISOString(), closedCandleAt: waitAt.getTime() })],
    newId: () => "a3", signalStates: second.signalStates,
  })
  assert.match(waitCycle.blockReasons[0], /À espera: score \+5/)
  const buyAt = new Date(waitAt.getTime() + 15 * 60_000)
  const buyCycle = runAutoCycle({
    enabled: true, checklistOk: true, settings, trades: waitCycle.trades, now: buyAt,
    reports: [report({ updatedAt: buyAt.toISOString(), closedCandleAt: buyAt.getTime() })],
    newId: () => "a4", signalStates: waitCycle.signalStates,
  })
  assert.equal(buyCycle.trades.filter((t) => !t.closedAt).length, 1)
  assert.equal(buyCycle.blockReasons.length, 0)
})

test("ciclo: gate falhado na vela da transição não se repete na vela seguinte contínua", () => {
  // Transição WAIT→BUY mas confiança 60: skip; vela seguinte BUY contínuo
  // com confiança 80 já não abre (tarde demais, não perseguir).
  const skipped = runAutoCycle({
    enabled: true, reports: [report({ confidence: 60 })], checklistOk: true, settings,
    trades: [], now, newId: () => "b1", signalStates: baselines([report()]),
  })
  assert.equal(skipped.trades.length, 0)
  assert.match(skipped.blockReasons[0], /confiança 60 < 65/)
  const nextAt = new Date(now.getTime() + 15 * 60_000)
  const late = runAutoCycle({
    enabled: true, checklistOk: true, settings, trades: [], now: nextAt,
    reports: [report({ updatedAt: nextAt.toISOString(), closedCandleAt: nextAt.getTime() })],
    newId: () => "b2", signalStates: skipped.signalStates,
  })
  assert.equal(late.trades.length, 0)
  assert.match(late.blockReasons[0], /já estava BUY/)
})

test("ciclo: motivos de espera por símbolo+TF e posição aberta assinalada", () => {
  const wait = report({ verdict: "WAIT", plan: null, score: -43 })
  const r = runAutoCycle({
    enabled: true, reports: [wait], checklistOk: true, settings,
    trades: [trade({ direction: "SELL", stopLoss: 3610, takeProfit: 3582 })],
    now, newId: () => "c1", signalStates: baselines([wait]),
  })
  assert.match(r.blockReasons[0], /posição aberta/)
  const r2 = runAutoCycle({
    enabled: true, reports: [wait], checklistOk: true, settings,
    trades: [], now, newId: () => "c2", signalStates: baselines([wait]),
  })
  assert.match(r2.blockReasons[0], /XAUUSD 15m: À espera: score -43/)
  // Desligado: sem motivos (UI não enche) e nada abre.
  const off = runAutoCycle({
    enabled: false, reports: [report()], checklistOk: true, settings,
    trades: [], now, newId: () => "c3", signalStates: baselines([report()]),
  })
  assert.equal(off.trades.length, 0)
  assert.equal(off.blockReasons.length, 0)
})

/* ---- Caps de exposição, filtros de contexto e gestão BE/parcial/trailing ---- */

test("cap por símbolo reduz lote em vez de duplicar; direção oposta bloqueia", () => {
  // Já há XAU 5m aberto com risco 150€; cap símbolo = 2% de 10000 = 200€,
  // restam 50€ ⇒ lote reduzido (pretendido 0.09/94.95€ → 0.04).
  const existing = trade({ id: "e", timeframe: "5m", lot: 0.15, riskAmount: 150 })
  const d = evaluateAutoOpen(openArgs({ trades: [existing] }))
  assert.ok(d.trade)
  assert.equal(d.trade.lot, 0.04)
  assert.ok((d.trade.riskAmount ?? 999) <= 50)
  // Cap cheio: sem margem ≥25% do pretendido ⇒ bloqueia com motivo de cap.
  const full = trade({ id: "f", timeframe: "5m", lot: 0.19, riskAmount: 190 })
  const blocked = evaluateAutoOpen(openArgs({ trades: [full] }))
  assert.equal(blocked.trade, null)
  assert.match(blocked.reasons.join(" "), /caps de risco|Cap de risco/)
  // Direção oposta no mesmo símbolo nunca abre (hedge/duplicação).
  const opposite = trade({ id: "o", timeframe: "5m", direction: "SELL", stopLoss: 3610, takeProfit: 3582 })
  const opp = evaluateAutoOpen(openArgs({ trades: [opposite] }))
  assert.equal(opp.trade, null)
  assert.match(opp.reasons.join(" "), /direção oposta/)
  // Trade manual aberto também conta para a exposição.
  const manual = trade({ id: "m", timeframe: "1h", auto: false, lot: 0.19, riskAmount: 190 })
  assert.equal(evaluateAutoOpen(openArgs({ trades: [manual] })).trade, null)
})

test("exposure: SL em breakeven liberta cap (risco aberto ≈ 0)", async () => {
  const { exposure, openRiskAmount } = await import("./autopaper.ts")
  const protectedTrade = trade({ stopLoss: 3600.275, breakevenAt: now.toISOString() })
  assert.equal(openRiskAmount(protectedTrade), 0)
  const exp = exposure([trade(), protectedTrade], settings)
  assert.equal(exp.aggregateCap, 400) // 4×1% de 10000, sem teto diário
  assert.equal(exp.symbolCap, 200) // 2×1%
  assert.equal(exp.bySymbol.XAUUSD, 100) // só a posição não protegida
})

test("filtros sessão/volatilidade/qualidade bloqueiam abertura", () => {
  const cases: [Partial<AutoReport>, RegExp][] = [
    [{ session: "fora de sessão" }, /Fora de sessão/],
    [{ session: "Ásia" }, /Sessão Ásia/], // 15m mas score 62 < 65
    [{ session: null }, /sessão.*desconhecida/],
    [{ volatility: { regime: "extrema", percentile: 95, atrPct: 0.8 } }, /Volatilidade extrema/],
    [{ volatility: null }, /volatilidade.*desconhecida/],
    [{ quality: null }, /Qualidade do feed.*desconhecida/],
    [{
      quality: {
        grade: "C", score: 50, issues: ["Divergência spot↔proxy 0.500%"],
        proxyDivergencePct: 0.5, proxySpreadBps: 2, staleMinutes: 0,
        checkedAt: now.toISOString(),
      },
    }, /grau C/],
  ]
  for (const [over, re] of cases) {
    const d = evaluateAutoOpen(openArgs({ report: report(over) }))
    assert.equal(d.trade, null, JSON.stringify(over))
    assert.match(d.reasons.join(" "), re)
  }
  // Ásia 15m com score ≥65 pode; BTC fora de sessão pode (24/7);
  // volatilidade baixa/alta bloqueia 1m mas não 15m.
  assert.ok(evaluateAutoOpen(openArgs({ report: report({ session: "Ásia", score: 66 }) })).trade)
  const btcNight = report({
    symbol: "BTCUSD", session: "fora de sessão", price: 100000,
    plan: {
      direction: "BUY", entry: 100000, stopLoss: 99500, takeProfit1: 100900,
      takeProfit2: 101250, riskReward1: 1.8, riskReward2: 2.5,
      invalidation: "x", basis: "test",
    },
  })
  assert.ok(evaluateAutoOpen(openArgs({ report: btcNight })).trade)
  const lowVol1m = report({
    primaryTf: "1m", volatility: { regime: "baixa", percentile: 10, atrPct: 0.02 },
  })
  const d1m = evaluateAutoOpen(openArgs({
    report: lowVol1m, previousSignal: prevWait("1m"),
  }))
  assert.equal(d1m.trade, null)
  assert.match(d1m.reasons.join(" "), /Volatilidade baixa em 1m/)
})

test("custos >0.2R bloqueiam stop curto demais (1m)", () => {
  const tight = report({
    primaryTf: "1m",
    plan: {
      direction: "BUY", entry: 3600, stopLoss: 3598, takeProfit1: 3603.6,
      takeProfit2: 3605, riskReward1: 1.8, riskReward2: 2.5,
      invalidation: "x", basis: "test",
    },
  })
  const d = evaluateAutoOpen(openArgs({ report: tight, previousSignal: prevWait("1m") }))
  assert.equal(d.trade, null)
  assert.match(d.reasons.join(" "), /Custos simulados.*0\.28R/)
})

test("gestão: breakeven a 1R, trailing aperta e nunca alarga, fecho trailing", async () => {
  const { manageAutoTrade } = await import("./autopaper.ts")
  const t = trade({ takeProfit2: 3625, initialStopLoss: 3590, originalLot: 0.1 })
  // +1R = 3610: SL sobe para breakeven líquido 3600.275, evento BE.
  const be = manageAutoTrade(t, { symbol: "XAUUSD", price: 3610, mock: false }, now)
  assert.equal(be.trade.stopLoss, 3600.275)
  assert.ok(be.trade.breakevenAt)
  assert.equal(be.events[0].kind, "breakeven")
  // Sobe a 3615 (peak): trailing = 3615 − 1R(10) = 3605.
  const tr = manageAutoTrade(be.trade, { symbol: "XAUUSD", price: 3615, mock: false }, now)
  assert.equal(tr.trade.stopLoss, 3605)
  // Recua a 3612: SL não alarga.
  const back = manageAutoTrade(tr.trade, { symbol: "XAUUSD", price: 3612, mock: false }, now)
  assert.equal(back.trade.stopLoss, 3605)
  assert.equal(back.trade.peakPrice, 3615)
  // Cai ao trailing: fecha por trailing-stop com lucro protegido.
  const closed = manageAutoTrade(back.trade, { symbol: "XAUUSD", price: 3604, mock: false }, now)
  assert.equal(closed.trade.closeReason, "trailing-stop")
  assert.ok((closed.trade.pnl ?? 0) > 0)
  assert.equal(closed.events[0].kind, "closed")
  // Mock não gere nada.
  const mock = manageAutoTrade(t, { symbol: "XAUUSD", price: 3700, mock: true }, now)
  assert.equal(mock.trade, t)
})

test("gestão: parcial 50% no TP1, resto em BE a caminho do TP2", async () => {
  const { manageAutoTrade, openPnl } = await import("./autopaper.ts")
  const t = trade({ lot: 0.1, takeProfit2: 3625, initialStopLoss: 3590, originalLot: 0.1 })
  const partial = manageAutoTrade(t, { symbol: "XAUUSD", price: 3619, mock: false }, now)
  assert.equal(partial.trade.closedAt, null)
  assert.equal(partial.trade.lot, 0.05)
  assert.equal(partial.trade.partialTaken, true)
  assert.equal(partial.trade.takeProfit, 3625)
  assert.equal(partial.trade.stopLoss, 3600.275) // breakeven líquido
  // Realizado: 0.05 lote ao fill limite 3617.825 ⇒ (17.825×100×0.05)=89.13
  assert.equal(partial.trade.realizedPnl, 89.12)
  assert.equal(partial.events[0].kind, "partial")
  // PnL aberto inclui parcial realizado.
  assert.ok(openPnl(partial.trade, 3620) > 89.12)
  // TP2 fecha o resto; PnL final soma parcial + resto.
  const done = manageAutoTrade(partial.trade, { symbol: "XAUUSD", price: 3626, mock: false }, now)
  assert.equal(done.trade.closeReason, "TP")
  assert.ok((done.trade.pnl ?? 0) > 89.12)
  // Sem TP2 ou lote mínimo: TP1 fecha total (comportamento antigo).
  const noTp2 = manageAutoTrade(trade(), { symbol: "XAUUSD", price: 3619, mock: false }, now)
  assert.equal(noTp2.trade.closeReason, "TP")
  const tiny = manageAutoTrade(
    trade({ lot: 0.01, takeProfit2: 3625 }), { symbol: "XAUUSD", price: 3619, mock: false }, now)
  assert.equal(tiny.trade.closeReason, "TP")
  // SELL simétrico: parcial no TP1 abaixo.
  const sell = trade({
    direction: "SELL", stopLoss: 3610, initialStopLoss: 3610,
    takeProfit: 3582, takeProfit2: 3575, originalLot: 0.1,
  })
  const sellPartial = manageAutoTrade(sell, { symbol: "XAUUSD", price: 3581, mock: false }, now)
  assert.equal(sellPartial.trade.lot, 0.05)
  assert.equal(sellPartial.trade.stopLoss, 3599.725)
  assert.ok((sellPartial.trade.realizedPnl ?? 0) > 0)
})
