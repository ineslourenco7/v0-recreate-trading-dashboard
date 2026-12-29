/**
 * Auto-paper: segue trades SIMULADOS automaticamente a partir do veredito.
 * Sem MT5 real, sem execução — só registo paper ao preço do feed gratuito.
 *
 * Regras (todas verificadas aqui, funções puras e testadas):
 * - Abre só com toggle ligado, veredito BUY/SELL com plano, feed real
 *   (mock NUNCA abre), calendário disponível e fora de janela de notícia,
 *   checklist pré-trade completa e risco válido (lote, R:R ≥ 1.5).
 * - Máx. 1 posição aberta por símbolo+timeframe, máx. 4 auto abertas e
 *   risco aberto total ≤ limite diário.
 * - Pausa de novas aberturas após 2 losses consecutivos (até ao dia
 *   seguinte) e ao atingir o limite diário de perda.
 * - Fecha por SL/TP ao preço do feed, invalidação (score inverte além do
 *   limiar oposto) ou time-stop (48 velas do TF, máx. 7 dias). Fechos de
 *   gestão correm mesmo com o toggle desligado; o toggle só trava aberturas.
 * - Mock/sem preço nunca fecha: sem preço real não se inventa saída.
 * - Regista PnL, múltiplo R e motivo de fecho para o journal.
 *
 * Limites honestos: corre no browser com a página aberta (poll ~15–30s);
 * movimentos entre polls podem não ser apanhados; sem spread/slippage.
 * TP preenche ao nível (ordem limite), SL ao preço observado (stop-market).
 */
import {
  CONTRACT_SIZE, calcRisk, consecutiveLosses, dayPnl, paperPnl,
  type CalendarState, type CloseReason, type Direction, type PaperTrade,
  type SymbolId, type Verdict,
} from "./cockpit.ts"
import type { Timeframe, TradePlan } from "./signals.ts"

export const TF_MINUTES: Record<Timeframe, number> = {
  "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240, "1d": 1440,
}
export const TIME_STOP_BARS = 48
/** TFs seguidos simultaneamente pelo auto (XAU+BTC ⇒ até 6 posições). */
export const AUTO_TIMEFRAMES: Timeframe[] = ["1m", "5m", "15m"]
export const MAX_OPEN_AUTO = 6
/** Score que, invertido, invalida a leitura de entrada (limiar do veredito). */
export const INVALIDATION_SCORE = 32

export function timeStopMinutes(tf: string): number {
  const bar = TF_MINUTES[tf as Timeframe] ?? 15
  return Math.min(TIME_STOP_BARS * bar, 7 * 1440)
}
/** Espera mínima antes de reabrir o mesmo símbolo+TF após um fecho auto. */
export function cooldownMinutes(tf: string): number {
  const bar = TF_MINUTES[tf as Timeframe] ?? 15
  return Math.max(5, Math.min(bar, 1440))
}

export interface AutoReport {
  symbol: SymbolId
  primaryTf: Timeframe
  verdict: Verdict
  score: number
  mock: boolean
  price: number | null
  calendar: CalendarState
  plan: TradePlan | null
  updatedAt: string
}

export interface AutoRiskSettings {
  balance: number
  riskPct: number
  dailyLimitPct: number
}

export interface AutoEvent {
  at: string
  kind: "opened" | "closed" | "paused"
  text: string
}

const dayOf = (iso: string) => iso.slice(0, 10)
export const isOpen = (t: PaperTrade) => !t.closedAt
export const openAuto = (trades: PaperTrade[]) => trades.filter((t) => t.auto && isOpen(t))

/** Risco inicial real do trade (€), do registo ou recalculado do SL. */
export function tradeRiskAmount(t: PaperTrade): number {
  if (t.riskAmount && t.riskAmount > 0) return t.riskAmount
  return Math.abs(t.entry - t.stopLoss) * CONTRACT_SIZE[t.symbol] * t.lot
}

export function rMultiple(t: PaperTrade): number | null {
  if (t.rMultiple != null) return t.rMultiple
  const risk = tradeRiskAmount(t)
  return t.pnl != null && risk > 0 ? Math.round((t.pnl / risk) * 100) / 100 : null
}

/**
 * Pausa após 2 losses: vale para o resto do dia do último fecho.
 * No dia seguinte o auto pode retomar (se perder outra vez, pausa de novo).
 */
export function lossPause(trades: PaperTrade[], now: Date): boolean {
  if (consecutiveLosses(trades) < 2) return false
  const lastClose = trades
    .filter((t) => t.closedAt)
    .sort((a, b) => (b.closedAt ?? "").localeCompare(a.closedAt ?? ""))[0]
  return Boolean(lastClose?.closedAt && dayOf(lastClose.closedAt) === dayOf(now.toISOString()))
}

export function dailyLimitHit(trades: PaperTrade[], s: AutoRiskSettings, now: Date): boolean {
  if (!(s.balance > 0) || !(s.dailyLimitPct > 0)) return false
  return dayPnl(trades, dayOf(now.toISOString())) <= -(s.balance * s.dailyLimitPct) / 100
}

export interface OpenDecision {
  trade: PaperTrade | null
  /** Motivos de bloqueio (vazio quando abre). Para mostrar na UI. */
  reasons: string[]
}

export function evaluateAutoOpen(args: {
  enabled: boolean
  report: AutoReport
  checklistOk: boolean
  settings: AutoRiskSettings
  trades: PaperTrade[]
  now: Date
  id: string
}): OpenDecision {
  const { report, settings, trades, now } = args
  const reasons: string[] = []
  if (!args.enabled) reasons.push("Auto-paper desligado.")
  if (report.mock || report.price == null)
    reasons.push("Sem feed real (mock) — auto nunca abre com mock.")
  if (report.verdict !== "BUY" && report.verdict !== "SELL")
    reasons.push(`Veredito ${report.verdict} — auto só abre em BUY/SELL.`)
  if (!report.plan || report.plan.direction !== report.verdict)
    reasons.push("Sem plano entrada/SL/TP coerente com o veredito.")
  if (!report.calendar.available)
    reasons.push("Calendário económico indisponível — não abrir sem confirmar notícias.")
  else if (report.calendar.blocked)
    reasons.push("Janela de notícia de alto impacto — não abrir.")
  if (!args.checklistOk)
    reasons.push("Checklist pré-trade incompleta.")
  const ageMs = now.getTime() - new Date(report.updatedAt).getTime()
  if (!(ageMs >= 0) || ageMs > 3 * 60_000)
    reasons.push("Relatório velho (>3 min) — esperar feed fresco.")
  if (reasons.length) return { trade: null, reasons }

  const plan = report.plan!
  const price = report.price!
  const dir: Direction = plan.direction
  const riskDist = Math.abs(plan.entry - plan.stopLoss)
  if (!(riskDist > 0)) return { trade: null, reasons: ["Plano com SL igual à entrada."] }
  if (Math.abs(price - plan.entry) > 0.25 * riskDist)
    return { trade: null, reasons: ["Preço afastou-se do plano (>0.25R) — esperar plano novo."] }
  const slOk = dir === "BUY" ? plan.stopLoss < price : plan.stopLoss > price
  const tpOk = dir === "BUY" ? plan.takeProfit1 > price : plan.takeProfit1 < price
  if (!slOk || !tpOk) return { trade: null, reasons: ["SL/TP do plano do lado errado do preço atual."] }

  const sameSlot = trades.some((t) => isOpen(t) && t.symbol === report.symbol
    && (t.timeframe === report.primaryTf || !t.timeframe))
  if (sameSlot)
    return { trade: null, reasons: [`Já há posição aberta em ${report.symbol} ${report.primaryTf} (máx. 1 por símbolo+TF).`] }
  const open = openAuto(trades)
  if (open.length >= MAX_OPEN_AUTO)
    return { trade: null, reasons: [`Máx. ${MAX_OPEN_AUTO} posições auto abertas.`] }
  const openRisk = open.reduce((s, t) => s + tradeRiskAmount(t), 0)
  const dailyLimitAmount = (settings.balance * settings.dailyLimitPct) / 100
  if (dailyLimitAmount > 0 && openRisk >= dailyLimitAmount)
    return { trade: null, reasons: ["Risco aberto total já atinge o limite diário."] }

  const lastAutoClose = trades
    .filter((t) => t.auto && t.closedAt && t.symbol === report.symbol && t.timeframe === report.primaryTf)
    .sort((a, b) => (b.closedAt ?? "").localeCompare(a.closedAt ?? ""))[0]
  if (lastAutoClose?.closedAt) {
    const waitMin = cooldownMinutes(report.primaryTf)
    const elapsedMin = (now.getTime() - new Date(lastAutoClose.closedAt).getTime()) / 60_000
    if (elapsedMin < waitMin)
      return { trade: null, reasons: [`Cooldown após fecho em ${report.symbol} ${report.primaryTf}: faltam ${Math.ceil(waitMin - elapsedMin)} min.`] }
  }

  if (lossPause(trades, now))
    return { trade: null, reasons: ["Pausa após 2 losses consecutivos — retoma no dia seguinte."] }
  if (dailyLimitHit(trades, settings, now))
    return { trade: null, reasons: ["Limite diário de perda atingido — parar hoje."] }

  const risk = calcRisk({
    symbol: report.symbol, balance: settings.balance, riskPct: settings.riskPct,
    entry: price, stopLoss: plan.stopLoss, takeProfit: plan.takeProfit1,
    dailyLimitPct: settings.dailyLimitPct,
    dayPnl: dayPnl(trades, dayOf(now.toISOString())),
    // A pausa de 2 losses já foi tratada acima com regra de dia seguinte;
    // aqui só passa streak <2 ou streak de dias anteriores.
    consecutiveLosses: 0,
  })
  if (risk.blocked) return { trade: null, reasons: risk.blockReasons }
  if (dailyLimitAmount > 0 && openRisk + risk.riskAmount > dailyLimitAmount)
    return { trade: null, reasons: ["Esta abertura faria o risco aberto total passar o limite diário."] }

  const riskAmount = Math.round(Math.abs(price - plan.stopLoss) * CONTRACT_SIZE[report.symbol] * risk.lot * 100) / 100
  return {
    reasons: [],
    trade: {
      id: args.id, symbol: report.symbol, direction: dir, lot: risk.lot,
      entry: price, stopLoss: plan.stopLoss, takeProfit: plan.takeProfit1,
      openedAt: now.toISOString(), closedAt: null, exit: null, pnl: null,
      timeframe: report.primaryTf, auto: true, riskAmount, rMultiple: null,
      closeReason: null, score: report.score, invalidation: plan.invalidation,
    },
  }
}

export interface PriceTick {
  symbol: SymbolId
  price: number | null
  mock: boolean
  /** Score atual do TF da posição, quando há relatório desse símbolo+TF. */
  score?: number | null
  verdict?: Verdict | null
}

export function evaluateAutoClose(
  t: PaperTrade, tick: PriceTick, now: Date,
): { exit: number; reason: CloseReason } | null {
  if (!t.auto || t.closedAt || tick.symbol !== t.symbol) return null
  if (tick.mock || tick.price == null || !Number.isFinite(tick.price)) return null
  const price = tick.price
  const buy = t.direction === "BUY"
  // SL: stop-market, sai ao preço observado. TP: limite, sai ao nível.
  if (buy ? price <= t.stopLoss : price >= t.stopLoss) return { exit: price, reason: "SL" }
  if (t.takeProfit != null && (buy ? price >= t.takeProfit : price <= t.takeProfit))
    return { exit: t.takeProfit, reason: "TP" }
  const flipped = tick.score != null && (buy ? tick.score <= -INVALIDATION_SCORE : tick.score >= INVALIDATION_SCORE)
  const opposite = tick.verdict != null && tick.verdict !== "WAIT" && tick.verdict !== "BLOCKED" && tick.verdict !== t.direction
  if (flipped || opposite) return { exit: price, reason: "invalidation" }
  const heldMin = (now.getTime() - new Date(t.openedAt).getTime()) / 60_000
  if (heldMin >= timeStopMinutes(t.timeframe ?? "15m")) return { exit: price, reason: "time-stop" }
  return null
}

export function closeTrade(t: PaperTrade, exit: number, reason: CloseReason, now: Date): PaperTrade {
  const pnl = paperPnl(t, exit)
  const risk = tradeRiskAmount(t)
  return {
    ...t, closedAt: now.toISOString(), exit, pnl, closeReason: reason,
    rMultiple: risk > 0 ? Math.round((pnl / risk) * 100) / 100 : null,
  }
}

const REASON_LABEL: Record<CloseReason, string> = {
  SL: "stop loss", TP: "take profit", invalidation: "invalidação do sinal",
  "time-stop": "time-stop", manual: "fecho manual",
}
export const closeReasonLabel = (r: CloseReason | null | undefined) => (r ? REASON_LABEL[r] : "—")

function closeEvent(t: PaperTrade): AutoEvent {
  const r = rMultiple(t)
  return {
    at: t.closedAt ?? new Date().toISOString(), kind: "closed",
    text: `Fechou ${t.direction} ${t.symbol} ${t.timeframe ?? ""} por ${closeReasonLabel(t.closeReason)}: `
      + `${(t.pnl ?? 0) >= 0 ? "+" : ""}${(t.pnl ?? 0).toFixed(2)} €${r != null ? ` (${r >= 0 ? "+" : ""}${r.toFixed(2)}R)` : ""} (paper)`,
  }
}

/** Fecha posições auto com os ticks dados (SL/TP/invalidação/time-stop). */
export function runAutoCloses(
  trades: PaperTrade[], ticks: PriceTick[], now: Date,
): { trades: PaperTrade[]; events: AutoEvent[] } {
  const events: AutoEvent[] = []
  const next = trades.map((t) => {
    if (!t.auto || t.closedAt) return t
    // Tick com score (relatório do TF certo) tem prioridade para invalidação.
    const candidates = ticks.filter((k) => k.symbol === t.symbol)
    const tick = candidates.find((k) => k.score != null) ?? candidates[0]
    if (!tick) return t
    const decision = evaluateAutoClose(t, tick, now)
    if (!decision) return t
    const closed = closeTrade(t, decision.exit, decision.reason, now)
    events.push(closeEvent(closed))
    return closed
  })
  return { trades: next, events }
}

/**
 * Ciclo completo a partir de relatórios frescos: primeiro gere fechos
 * (invalidação só no TF do relatório; SL/TP/time-stop por preço do símbolo),
 * depois tenta abrir por relatório. Fecho e reabertura no mesmo ciclo no
 * mesmo símbolo+TF são impedidos pelo cooldown.
 */
export function runAutoCycle(args: {
  enabled: boolean
  reports: AutoReport[]
  checklistOk: boolean
  settings: AutoRiskSettings
  trades: PaperTrade[]
  now: Date
  newId: () => string
}): { trades: PaperTrade[]; events: AutoEvent[]; blockReasons: string[] } {
  // Invalidação exige score do TF da posição: sem relatório desse TF, tick sem score.
  let { trades, events } = runAutoClosesWithTf(args.trades, args.reports, args.now)
  const blockReasons: string[] = []
  for (const report of args.reports) {
    const decision = evaluateAutoOpen({
      enabled: args.enabled, report, checklistOk: args.checklistOk,
      settings: args.settings, trades, now: args.now, id: args.newId(),
    })
    if (decision.trade) {
      trades = [decision.trade, ...trades]
      events = [...events, {
        at: args.now.toISOString(), kind: "opened",
        text: `Abriu ${decision.trade.direction} ${decision.trade.symbol} ${decision.trade.timeframe} `
          + `${decision.trade.lot} @ ${decision.trade.entry} · SL ${decision.trade.stopLoss} · TP ${decision.trade.takeProfit} `
          + `· risco ${decision.trade.riskAmount?.toFixed(2)} € (paper, score ${report.score})`,
      }]
    } else if (args.enabled && (report.verdict === "BUY" || report.verdict === "SELL")) {
      blockReasons.push(`${report.symbol} ${report.primaryTf}: ${decision.reasons.join(" ")}`)
    }
  }
  return { trades, events, blockReasons }
}

function runAutoClosesWithTf(
  trades: PaperTrade[], reports: AutoReport[], now: Date,
): { trades: PaperTrade[]; events: AutoEvent[] } {
  const events: AutoEvent[] = []
  const next = trades.map((t) => {
    if (!t.auto || t.closedAt) return t
    const sameTf = reports.find((r) => r.symbol === t.symbol && r.primaryTf === t.timeframe)
    const sameSymbol = reports.find((r) => r.symbol === t.symbol)
    const report = sameTf ?? sameSymbol
    if (!report) return t
    const tick: PriceTick = {
      symbol: t.symbol, price: report.price, mock: report.mock,
      score: sameTf ? report.score : null,
      verdict: sameTf ? report.verdict : null,
    }
    const decision = evaluateAutoClose(t, tick, now)
    if (!decision) return t
    const closed = closeTrade(t, decision.exit, decision.reason, now)
    events.push(closeEvent(closed))
    return closed
  })
  return { trades: next, events }
}
