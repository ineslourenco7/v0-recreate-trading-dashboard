import { test } from "node:test"
import assert from "node:assert/strict"
import {
  buildMarkdownReport, buildTradesCsv, dailyReports, decisionCategory,
  gateDecision, isLegacyScale, lisbonDay, mergeDecisions, normalizedPnl,
  normalizedTrade, tradeDecisionSummary, weekStartOf, weeklyReports,
  type DecisionEntry,
} from "./reports.ts"
import type { PaperTrade } from "./cockpit.ts"

const t = (over: Partial<PaperTrade>): PaperTrade => ({
  id: Math.random().toString(36), symbol: "XAUUSD", direction: "BUY", lot: 0.1,
  entry: 3600, stopLoss: 3590, takeProfit: 3618,
  openedAt: "2026-12-29T09:00:00Z", closedAt: "2026-12-29T10:00:00Z",
  exit: 3618, pnl: 180, timeframe: "15m", auto: true, riskAmount: 100, ...over,
})

test("normalização banca 1000: legado 10000 divide por 10 e fica assinalado", () => {
  const legacy = t({ pnl: 180 }) // sem bankEur
  assert.equal(isLegacyScale(legacy), true)
  assert.equal(normalizedPnl(legacy), 18)
  assert.equal(normalizedTrade(legacy).riskAmount, 10)
  const novo = t({ pnl: 18, riskAmount: 10, bankEur: 1000 })
  assert.equal(isLegacyScale(novo), false)
  assert.equal(normalizedPnl(novo), 18)
  const outraBanca = t({ pnl: 90, bankEur: 5000 })
  assert.equal(normalizedPnl(outraBanca), 18)
  assert.equal(normalizedPnl(t({ pnl: null, closedAt: null })), null)
})

test("dia Europe/Lisbon com DST e semana ISO segunda-feira", () => {
  // Inverno (WET=UTC): 23:30Z ainda é o mesmo dia em Lisboa.
  assert.equal(lisbonDay("2026-12-29T23:30:00Z"), "2026-12-29")
  // Verão (WEST=UTC+1): 23:30Z já é o dia seguinte em Lisboa.
  assert.equal(lisbonDay("2026-07-01T23:30:00Z"), "2026-07-02")
  assert.equal(weekStartOf("2026-12-29"), "2026-12-28") // terça → segunda
  assert.equal(weekStartOf("2026-12-28"), "2026-12-28")
  assert.equal(weekStartOf("2027-01-03"), "2026-12-28") // domingo da mesma semana
})

const sample: PaperTrade[] = [
  // Legado escala 10000: +180 bruto = +18 norm, +1.8R
  t({ id: "a", openedAt: "2026-12-28T09:00:00Z", closedAt: "2026-12-28T10:00:00Z", pnl: 180 }),
  // Novo banca 1000: -10 norm, -1R
  t({ id: "b", pnl: -10, riskAmount: 10, bankEur: 1000, timeframe: "5m", symbol: "BTCUSD" }),
  // Novo banca 1000 semana seguinte: +20 norm, +2R
  t({
    id: "c", openedAt: "2027-01-04T09:00:00Z", closedAt: "2027-01-04T10:00:00Z",
    pnl: 20, riskAmount: 10, bankEur: 1000,
  }),
  // Aberto hoje: conta em opened, não nas stats
  t({ id: "d", closedAt: null, exit: null, pnl: null, bankEur: 1000 }),
]
const NOW = new Date("2026-12-29T12:00:00Z")

test("diário: hoje mesmo com aberto, PnL normalizado, banca fim do dia", () => {
  const daily = dailyReports(sample, NOW)
  assert.equal(daily[0].key, "2027-01-04")
  const hoje = daily.find((d) => d.key === "2026-12-29")!
  assert.equal(hoje.stats.trades, 1)
  assert.equal(hoje.stats.netPnl, -10)
  assert.equal(hoje.stats.totalR, -1)
  assert.equal(hoje.opened.length, 2) // b + d abertos hoje
  assert.equal(hoje.bankAfter, 1008) // 1000 +18 (28) -10 (29)
  assert.equal(hoje.returnPct, -1)
  const ontem = daily.find((d) => d.key === "2026-12-28")!
  assert.equal(ontem.stats.netPnl, 18) // legado ÷10
  assert.equal(ontem.legacyClosed, 1)
  assert.equal(ontem.bankAfter, 1018)
  // Hoje incluído mesmo sem trades
  const vazio = dailyReports([], NOW)
  assert.equal(vazio.length, 1)
  assert.equal(vazio[0].stats.trades, 0)
  assert.equal(vazio[0].bankAfter, 1000)
})

test("semanal: balanço seg–dom, winrate/PF/DD normalizados", () => {
  const weekly = weeklyReports(sample, NOW)
  const semana = weekly.find((w) => w.key === "2026-12-28")!
  assert.equal(semana.label, "2026-12-28 → 2027-01-03")
  assert.equal(semana.stats.trades, 2)
  assert.equal(semana.stats.netPnl, 8)
  assert.equal(semana.stats.winRate, 50)
  assert.equal(semana.stats.profitFactor, 1.8)
  assert.equal(semana.stats.maxDrawdown, 10)
  assert.equal(semana.bankAfter, 1008)
  assert.equal(semana.bySymbol.find((g) => g.key === "BTCUSD")?.stats.netPnl, -10)
  assert.equal(semana.byTimeframe.find((g) => g.key === "15m")?.stats.netPnl, 18)
  const seguinte = weekly.find((w) => w.key === "2027-01-04")!
  assert.equal(seguinte.bankAfter, 1028)
})

test("decisões: gates só quando a categoria muda, eventos não duplicam, cap", () => {
  const gate1 = gateDecision("XAUUSD 15m: À espera: score +40 (precisa |score| ≥ 55)", "2026-12-29T10:00:00Z")
  assert.equal(gate1.slot, "XAUUSD 15m")
  assert.equal(decisionCategory(gate1.text), decisionCategory("À espera: score +41 (precisa |score| ≥ 55)"))
  let log: DecisionEntry[] = mergeDecisions([], [gate1])
  log = mergeDecisions(log, [gateDecision("XAUUSD 15m: À espera: score +41 (precisa |score| ≥ 55)", "2026-12-29T10:00:30Z")])
  assert.equal(log.length, 1) // mesma categoria: não enche
  log = mergeDecisions(log, [gateDecision("XAUUSD 15m: Sem transição fresca: já estava BUY", "2026-12-29T10:15:00Z")])
  assert.equal(log.length, 2)
  const ev: DecisionEntry = { at: "2026-12-29T10:16:00Z", kind: "opened", text: "Abriu BUY XAUUSD 15m" }
  log = mergeDecisions(log, [ev])
  log = mergeDecisions(log, [ev])
  assert.equal(log.filter((e) => e.kind === "opened").length, 1)
  assert.equal(mergeDecisions(log, [], 2).length, 2)
})

test("export CSV/MD: bruto+normalizado, legado assinalado, decisões", () => {
  const csv = buildTradesCsv(sample, { a: "nota; com ponto e vírgula" })
  const lines = csv.trim().split("\n")
  assert.equal(lines.length, 1 + sample.length)
  assert.match(lines[0], /pnl_normalizado_banca1000_eur/)
  assert.match(lines[1], /;sim;180\.00;18\.00;/) // legado ÷10
  assert.match(lines[1], /"nota; com ponto e vírgula"/)
  const md = buildMarkdownReport(sample, [
    { at: "2026-12-29T10:00:00Z", kind: "gate", slot: "XAUUSD 15m", text: "À espera de transição fresca" },
  ], {}, NOW)
  assert.match(md, /## Diário/)
  assert.match(md, /## Semanal \(balanço\)/)
  assert.match(md, /legado 10000 ÷10/)
  assert.match(md, /Decisões e gates/)
  assert.match(md, /À espera de transição fresca/)
  assert.match(md, /banca normalizada 1028\.00 €/)
})

test("resumo de decisão: gateSummary novo vs honesto nos antigos", () => {
  assert.equal(tradeDecisionSummary(t({ gateSummary: "AUTO transição fresca" })), "AUTO transição fresca")
  assert.match(tradeDecisionSummary(t({ score: 60, confidence: 70 })), /score \+60/)
  assert.match(tradeDecisionSummary(t({})), /Sem registo de gates/)
})
