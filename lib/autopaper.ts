/**
 * Auto-paper: segue trades SIMULADOS automaticamente a partir do veredito.
 * Sem MT5 real, sem execução — só registo paper ao preço do feed gratuito.
 *
 * Regras (todas verificadas aqui, funções puras e testadas):
 * - Entradas apertadas (pedido da utilizadora: «entrar só quando o sinal
 *   der SELL ou BUY»): abre SÓ em transição fresca para BUY/SELL forte,
 *   confirmada por fecho de vela do TF — o veredito registado na vela
 *   fechada anterior desse símbolo+TF não era esse BUY/SELL (era
 *   WAIT/BLOCKED/oposto) e na vela fechada atual passou a ser. Sinal
 *   contínuo já em BUY/SELL nunca abre tarde (não perseguir). Sem registo
 *   anterior (primeira vez, página reaberta com intervalo >1 vela) só se
 *   regista a base; não abre. A tentativa é única por vela fechada: se um
 *   gate falhar nessa vela, não se tenta outra vez dentro da mesma vela.
 * - Gates de força, todos obrigatórios: |score| ≥ 55, confiança ≥ 65,
 *   maioria estrita dos TFs alinhada com a direção, RSI do TF fora de
 *   extremo (BUY bloqueado com RSI ≥ 70, SELL com RSI ≤ 30), preço atual
 *   a ≤ 0.15R da entrada planeada. WAIT/BLOCKED/neutro e score
 *   fraco/moderado nunca abrem.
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
/** Gates de entrada apertados: força mínima para o auto abrir. */
export const AUTO_MIN_SCORE = 55
export const AUTO_MIN_CONFIDENCE = 65
/** Distância máxima preço↔entrada planeada, em R. Acima disto é perseguir. */
export const AUTO_MAX_ENTRY_DISTANCE_R = 0.15
/** RSI extremo bloqueia entrada na direção do extremo. */
export const AUTO_RSI_BUY_MAX = 70
export const AUTO_RSI_SELL_MIN = 30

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
  /** Confiança 0–100 (concordância entre TFs, não probabilidade de ganho). */
  confidence: number
  /** TFs alinhados com a direção do score / total avaliado. */
  confluence: { aligned: number; total: number }
  /** RSI do TF principal (vela fechada). Null = desconhecido ⇒ não abre. */
  rsi: number | null
  /**
   * Fecho (epoch ms) da última vela fechada do TF principal usada no sinal.
   * O scan calcula score/veredito/confiança/RSI excluindo a vela em
   * formação de todos os TFs; sem isto (ex.: relatório principal intra-vela)
   * o auto nunca abre — só gere fechos de posições abertas.
   */
  closedCandleAt: number | null
  signalOnClosedCandle: boolean
  mock: boolean
  price: number | null
  calendar: CalendarState
  plan: TradePlan | null
  updatedAt: string
}

/**
 * Último veredito registado por símbolo+TF, na última vela fechada
 * verificada. Persistido em localStorage pela UI; é a base da deteção de
 * transição fresca. Sem registo (ou com intervalo >1 vela) não há
 * transição demonstrável ⇒ não abre, só regista a base.
 */
export interface AutoSignalState {
  verdict: Verdict
  score: number
  closedCandleAt: number
  at: string
}
export type AutoSignalStates = Record<string, AutoSignalState>
export const signalKey = (symbol: SymbolId, tf: Timeframe) => `${symbol}:${tf}`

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
  /** Veredito registado na vela fechada anterior deste símbolo+TF. */
  previousSignal?: AutoSignalState | null
}): OpenDecision {
  const { report, settings, trades, now } = args
  const reasons: string[] = []
  const signed = (n: number) => `${n > 0 ? "+" : ""}${n}`
  if (!args.enabled) reasons.push("Auto-paper desligado.")
  if (report.mock || report.price == null)
    reasons.push("Sem feed real (mock) — auto nunca abre com mock.")
  if (report.verdict !== "BUY" && report.verdict !== "SELL") {
    // WAIT/BLOCKED/neutro nunca abre; o motivo diz o que falta em força.
    reasons.push(Math.abs(report.score) < AUTO_MIN_SCORE
      ? `À espera: score ${signed(report.score)} (precisa |score| ≥ ${AUTO_MIN_SCORE} e veredito BUY/SELL).`
      : `Veredito ${report.verdict} — auto só abre em BUY/SELL.`)
  } else {
    if (Math.abs(report.score) < AUTO_MIN_SCORE)
      reasons.push(`À espera: score ${signed(report.score)} < ${AUTO_MIN_SCORE} em força — sinal fraco/moderado não abre.`)
    if (!(report.confidence >= AUTO_MIN_CONFIDENCE))
      reasons.push(`À espera: confiança ${report.confidence} < ${AUTO_MIN_CONFIDENCE}.`)
    const { aligned, total } = report.confluence
    if (!(total > 0) || aligned * 2 <= total)
      reasons.push(`À espera: só ${aligned}/${total} TFs alinhados — precisa maioria com a direção.`)
    if (report.rsi == null)
      reasons.push(`À espera: RSI ${report.primaryTf} desconhecido — sem abrir às cegas.`)
    else if (report.verdict === "BUY" && report.rsi >= AUTO_RSI_BUY_MAX)
      reasons.push(`À espera: RSI ${report.primaryTf} ${report.rsi.toFixed(0)} ≥ ${AUTO_RSI_BUY_MAX} (extremo) — BUY bloqueado.`)
    else if (report.verdict === "SELL" && report.rsi <= AUTO_RSI_SELL_MIN)
      reasons.push(`À espera: RSI ${report.primaryTf} ${report.rsi.toFixed(0)} ≤ ${AUTO_RSI_SELL_MIN} (extremo) — SELL bloqueado.`)
    // Transição fresca confirmada por fecho de vela do TF.
    const tfMs = TF_MINUTES[report.primaryTf] * 60_000
    const prev = args.previousSignal ?? null
    if (!report.signalOnClosedCandle || report.closedCandleAt == null)
      reasons.push(`À espera de fecho de vela ${report.primaryTf} — sinal intra-vela não abre.`)
    else if (report.closedCandleAt > now.getTime() || now.getTime() - report.closedCandleAt > tfMs + 3 * 60_000)
      reasons.push(`Vela ${report.primaryTf} fechada antiga — esperar fecho fresco, não abrir tarde.`)
    else if (!prev)
      reasons.push("Sem transição fresca: sem registo da vela anterior — a registar base, não abrir tarde.")
    else if (prev.closedCandleAt >= report.closedCandleAt)
      reasons.push(`Sem vela ${report.primaryTf} nova fechada desde a última verificação — tentativa é única por vela.`)
    else if (report.closedCandleAt - prev.closedCandleAt !== tfMs)
      reasons.push("Sem transição fresca: intervalo sem registo (>1 vela) — nova base, não perseguir.")
    else if (prev.verdict === report.verdict)
      reasons.push(`Sem transição fresca: já estava ${report.verdict} na vela anterior — não perseguir.`)
  }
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
  const distanceR = Math.abs(price - plan.entry) / riskDist
  if (distanceR > AUTO_MAX_ENTRY_DISTANCE_R)
    return { trade: null, reasons: [`Preço a ${distanceR.toFixed(2)}R da entrada — não perseguir (máx. ${AUTO_MAX_ENTRY_DISTANCE_R}R).`] }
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
 *
 * Estado de sinal: cada relatório com vela fechada nova atualiza o registo
 * desse símbolo+TF (veredito/score/vela) DEPOIS de avaliado — a transição
 * é contra a vela anterior e consome-se nessa verificação, abra ou não
 * (gate falhado não se repete dentro da mesma vela nem na seguinte se o
 * sinal continuar igual). Relatórios intra-vela/sem vela fechada não
 * atualizam o registo. A UI persiste `signalStates` em localStorage.
 * `blockReasons` traz, com o auto ligado, o motivo de espera/skip de cada
 * símbolo+TF (primeiro gate que falhou), para a UI mostrar sem encher.
 */
export function runAutoCycle(args: {
  enabled: boolean
  reports: AutoReport[]
  checklistOk: boolean
  settings: AutoRiskSettings
  trades: PaperTrade[]
  now: Date
  newId: () => string
  signalStates?: AutoSignalStates
}): {
  trades: PaperTrade[]; events: AutoEvent[]; blockReasons: string[]
  signalStates: AutoSignalStates
} {
  // Invalidação exige score do TF da posição: sem relatório desse TF, tick sem score.
  let { trades, events } = runAutoClosesWithTf(args.trades, args.reports, args.now)
  const blockReasons: string[] = []
  const signalStates: AutoSignalStates = { ...(args.signalStates ?? {}) }
  for (const report of args.reports) {
    const key = signalKey(report.symbol, report.primaryTf)
    const decision = evaluateAutoOpen({
      enabled: args.enabled, report, checklistOk: args.checklistOk,
      settings: args.settings, trades, now: args.now, id: args.newId(),
      previousSignal: signalStates[key] ?? null,
    })
    if (decision.trade) {
      trades = [decision.trade, ...trades]
      events = [...events, {
        at: args.now.toISOString(), kind: "opened",
        text: `Abriu ${decision.trade.direction} ${decision.trade.symbol} ${decision.trade.timeframe} `
          + `${decision.trade.lot} @ ${decision.trade.entry} · SL ${decision.trade.stopLoss} · TP ${decision.trade.takeProfit} `
          + `· risco ${decision.trade.riskAmount?.toFixed(2)} € (paper, transição fresca score ${report.score}, confiança ${report.confidence})`,
      }]
    } else if (args.enabled) {
      const slotOpen = trades.some((t) => isOpen(t) && t.symbol === report.symbol
        && (t.timeframe === report.primaryTf || !t.timeframe))
      blockReasons.push(slotOpen
        ? `${report.symbol} ${report.primaryTf}: posição aberta — a gerir SL/TP/invalidação, sem nova entrada.`
        : `${report.symbol} ${report.primaryTf}: ${decision.reasons[0] ?? "À espera de sinal."}`)
    }
    // Regista a base desta vela fechada (só avança, nunca recua).
    if (report.signalOnClosedCandle && report.closedCandleAt != null
      && (!signalStates[key] || report.closedCandleAt > signalStates[key].closedCandleAt)) {
      signalStates[key] = {
        verdict: report.verdict, score: report.score,
        closedCandleAt: report.closedCandleAt, at: args.now.toISOString(),
      }
    }
  }
  return { trades, events, blockReasons, signalStates }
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
