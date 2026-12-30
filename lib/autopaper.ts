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
 *   checklist pré-trade completa e risco válido (lote, R:R ≥ 1.5 já com
 *   custos simulados).
 * - Filtros de contexto: sessão (XAU fora de sessão não abre; Ásia só 15m
 *   forte; US100/US30 só na sessão cash NY 09:30–16:00 ET — fora dela o
 *   índice cash está parado), volatilidade (extrema nunca; baixa/alta
 *   bloqueiam 1m) e
 *   qualidade do feed/proxy (grau A/B obrigatório; C/blocked não abre).
 * - Exposição: máx. 1 posição por símbolo+TF, nunca direções opostas no
 *   mesmo símbolo, cap de risco agregado (≤ 4× risco/trade) e cap por
 *   símbolo (≤ 2× risco/trade) contando também trades
 *   manuais abertos. Se o cap restante for menor que o risco pretendido,
 *   o lote é reduzido para caber (mín. 0.01 e ≥25% do pretendido) em vez
 *   de duplicar exposição ao tamanho inteiro em 1m+5m+15m.
 * - Custos simulados (lib/execution.ts): spread+slippage assumidos nos
 *   fills de entrada/saída; custo ida+volta > 0.2R bloqueia (stop curto
 *   demais para pagar custos). Não é cotação do broker.
 * - Pausa de novas aberturas após 2 losses consecutivos (até ao dia
 *   seguinte). Sem outro limite de perda: o travão é o piso diário
 *   FIXO = banca de início do dia × 0,94 (reset Europe/Lisbon,
 *   lib/cockpit.ts) — subir intradia não sobe o piso; equity ≤ piso
 *   bloqueia novas entradas auto/manual nesse dia. Posições abertas
 *   continuam vigiadas (SL/TP/breakeven/trailing) mesmo bloqueado.
 * - Gestão: a +1R o SL sobe para breakeven (entrada + custo de saída) e
 *   passa a trailing a 1R atrás do melhor preço observado (só aperta,
 *   nunca alarga); no TP1 fecha 50% (parcial, se houver TP2 e lote >0.01),
 *   protege o resto em breakeven e aponta ao TP2. Fecha ainda por SL/TP,
 *   invalidação (score inverte além do limiar oposto) ou time-stop
 *   (48 velas do TF, máx. 7 dias). Gestão corre mesmo com toggle desligado.
 * - Mock/sem preço nunca fecha nem gere: sem preço real não se inventa saída.
 * - Regista PnL (incl. parcial realizado e custos), múltiplo R e motivo.
 *
 * Limites honestos: corre no browser com a página aberta (poll ~15–30s);
 * movimentos entre polls podem não ser apanhados (peak/trailing só vê
 * preços observados). TP preenche ao nível menos meio spread (limite);
 * SL/invalidação/time-stop ao preço observado menos custo de mercado.
 */
import {
  CONTRACT_SIZE, SYMBOLS, calcRisk, consecutiveLosses, drawdownBlockReason,
  drawdownStatus, isIndexSymbol, paperPnl, withUpdatedDayStart,
  type CalendarState, type CloseReason, type Direction, type DrawdownState,
  type DrawdownStatus, type FeedQuality, type PaperTrade, type SymbolId,
  type Verdict,
} from "./cockpit.ts"
import {
  costInR, entryFill, exitFill, limitFillCost, marketFillCost, MAX_COST_R,
} from "./execution.ts"
import { feedQualityOkForAuto } from "./feed-quality.ts"
import type { Timeframe, TradePlan } from "./signals.ts"

export const TF_MINUTES: Record<Timeframe, number> = {
  "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240, "1d": 1440,
}
export const TIME_STOP_BARS = 48
/** TFs seguidos simultaneamente pelo auto (4 símbolos × 3 TFs). */
export const AUTO_TIMEFRAMES: Timeframe[] = ["1m", "5m", "15m"]
/** 1 por símbolo+TF: XAU/BTC/US100/US30 × 1m/5m/15m (caps de risco mandam). */
export const MAX_OPEN_AUTO = 12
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
/** Caps de exposição (múltiplos do risco/trade; ver cabeçalho). */
export const MAX_AGGREGATE_RISK_MULT = 4
export const MAX_SYMBOL_RISK_MULT = 2
/** Gestão: breakeven/trailing a partir de +1R; parcial de 50% no TP1. */
export const BREAKEVEN_R = 1
export const TRAILING_R = 1
export const PARTIAL_FRACTION = 0.5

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
  /** Sessão de mercado (indicators.sessionAt). Null = desconhecida ⇒ não abre. */
  session?: string | null
  /** Regime de volatilidade do TF principal. Null = desconhecido ⇒ não abre. */
  volatility?: { regime: string; percentile: number | null; atrPct: number | null } | null
  /** Qualidade do feed/proxy. Sem grau A/B não abre. */
  quality?: FeedQuality | null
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
  /** Equity atual (€): banca base + PnL fechado desde a base. */
  balance: number
  riskPct: number
  /** Estado persistente do piso diário (base/dia/banca de início). Obrigatório:
   *  sem ele não há gate — quem chama tem de o passar sempre. */
  drawdown: DrawdownState
  /** Caps opcionais (% do saldo); por omissão 4×/2× o risco/trade. */
  maxAggregateRiskPct?: number
  maxSymbolRiskPct?: number
}

export interface AutoEvent {
  at: string
  kind: "opened" | "closed" | "paused" | "partial" | "breakeven" | "trailing"
  text: string
}

const dayOf = (iso: string) => iso.slice(0, 10)
export const isOpen = (t: PaperTrade) => !t.closedAt
export const openAuto = (trades: PaperTrade[]) => trades.filter((t) => t.auto && isOpen(t))

/** Risco inicial real do trade (€), do registo ou recalculado do SL inicial. */
export function tradeRiskAmount(t: PaperTrade): number {
  if (t.riskAmount && t.riskAmount > 0) return t.riskAmount
  return Math.abs(t.entry - (t.initialStopLoss ?? t.stopLoss))
    * CONTRACT_SIZE[t.symbol] * (t.originalLot ?? t.lot)
}

/**
 * Risco ainda em aberto (€): lote restante × distância entrada→SL atual.
 * SL em breakeven/trailing além da entrada ⇒ risco ≈ 0 (lucro protegido),
 * o que liberta cap para outras posições sem duplicar exposição real.
 */
export function openRiskAmount(t: PaperTrade): number {
  if (t.closedAt) return 0
  const downside = t.direction === "BUY" ? t.entry - t.stopLoss : t.stopLoss - t.entry
  return Math.max(0, downside) * CONTRACT_SIZE[t.symbol] * t.lot
}

export interface Exposure {
  openCount: number
  aggregateRisk: number
  bySymbol: Record<SymbolId, number>
  aggregateCap: number
  symbolCap: number
}

/** Caps em €: agregado ≤ 4× risco/trade, por símbolo ≤ 2× (sem daily). */
export function riskCaps(s: AutoRiskSettings): { aggregateCap: number; symbolCap: number } {
  if (!(s.balance > 0) || !(s.riskPct > 0)) return { aggregateCap: 0, symbolCap: 0 }
  const aggPct = s.maxAggregateRiskPct ?? MAX_AGGREGATE_RISK_MULT * s.riskPct
  const symPct = Math.min(s.maxSymbolRiskPct ?? MAX_SYMBOL_RISK_MULT * s.riskPct, aggPct)
  return {
    aggregateCap: Math.round(s.balance * aggPct) / 100,
    symbolCap: Math.round(s.balance * symPct) / 100,
  }
}

/** Exposição aberta total (auto + manual) vs caps — para gates e UI. */
export function exposure(trades: PaperTrade[], s: AutoRiskSettings): Exposure {
  const open = trades.filter(isOpen)
  const bySymbol = Object.fromEntries(SYMBOLS.map((sym) => [sym, 0])) as Record<SymbolId, number>
  for (const t of open) bySymbol[t.symbol] += openRiskAmount(t)
  const caps = riskCaps(s)
  return {
    openCount: open.length,
    aggregateRisk: Math.round(open.reduce((sum, t) => sum + openRiskAmount(t), 0) * 100) / 100,
    bySymbol: Object.fromEntries(
      SYMBOLS.map((sym) => [sym, Math.round(bySymbol[sym] * 100) / 100]),
    ) as Record<SymbolId, number>,
    ...caps,
  }
}

/** PnL aberto estimado: parcial realizado + restante ao fill de saída de mercado. */
export function openPnl(t: PaperTrade, price: number): number {
  const exit = exitFill(t.symbol, t.direction, price, "market")
  return Math.round(((t.realizedPnl ?? 0) + paperPnl(t, exit)) * 100) / 100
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

/** Estado do piso diário fixo p/ gates/UI (equity/início do dia/piso). */
export function drawdownGate(
  trades: PaperTrade[], s: AutoRiskSettings, now: Date = new Date(),
): DrawdownStatus {
  return drawdownStatus(trades, s.drawdown, now)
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
  // Piso diário fixo atingido: bloqueia já, seja qual for o sinal.
  // (Gestão de posições abertas é separada e continua sempre.)
  const dd = drawdownGate(trades, settings, now)
  if (dd.blocked) return { trade: null, reasons: [drawdownBlockReason(dd)] }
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
    // Filtro de sessão: ouro fora de sessão tem spread/slippage piores e
    // movimentos menos limpos; Ásia só 15m com score extra-forte. BTC é
    // 24/7 — sem bloqueio de sessão (volatilidade/qualidade tratam do resto).
    if (!report.session)
      reasons.push("À espera: sessão de mercado desconhecida — sem abrir às cegas.")
    else if (isIndexSymbol(report.symbol) && report.session !== "Nova Iorque (cash)")
      reasons.push(`Fora da sessão cash NY (${report.symbol} só abre seg–sex 09:30–16:00 ET; índice cash parado fora dela).`)
    else if (report.symbol === "XAUUSD" && report.session === "fora de sessão")
      reasons.push("Fora de sessão (ouro): liquidez baixa — auto não abre.")
    else if (report.symbol === "XAUUSD" && report.session === "Ásia"
      && (report.primaryTf !== "15m" || Math.abs(report.score) < 65))
      reasons.push(`Sessão Ásia (ouro): só 15m com |score| ≥ 65 (este é ${report.primaryTf}, score ${signed(report.score)}).`)
    // Filtro de volatilidade do TF principal.
    const vol = report.volatility
    if (!vol || vol.regime === "insuficiente")
      reasons.push("À espera: volatilidade (ATR) desconhecida — sem abrir às cegas.")
    else if (vol.regime === "extrema")
      reasons.push(`Volatilidade extrema (ATR percentil ${vol.percentile ?? "?"}) — stops são varridos; não abrir.`)
    else if (vol.regime === "baixa" && report.primaryTf === "1m")
      reasons.push("Volatilidade baixa em 1m — movimento pode não pagar spread/slippage; não abrir.")
    else if (vol.regime === "alta" && report.primaryTf === "1m")
      reasons.push("Volatilidade alta em 1m — ruído/slippage demasiado; esperar 5m/15m.")
    // Qualidade do feed/proxy: grau A/B obrigatório.
    if (!feedQualityOkForAuto(report.quality))
      reasons.push(report.quality
        ? `Qualidade do feed/proxy grau ${report.quality.grade} (${report.quality.score}/100) — auto só abre com A/B. ${report.quality.issues[0] ?? ""}`.trim()
        : "Qualidade do feed/proxy desconhecida — sem abrir às cegas.")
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
  // Custos simulados vs tamanho do stop: stop curto demais não paga spread.
  const cR = costInR(report.symbol, riskDist)
  if (cR > MAX_COST_R)
    return { trade: null, reasons: [`Custos simulados (spread+slippage) = ${cR.toFixed(2)}R do stop — acima de ${MAX_COST_R}R, não abrir neste TF.`] }

  const sameSlot = trades.some((t) => isOpen(t) && t.symbol === report.symbol
    && (t.timeframe === report.primaryTf || !t.timeframe))
  if (sameSlot)
    return { trade: null, reasons: [`Já há posição aberta em ${report.symbol} ${report.primaryTf} (máx. 1 por símbolo+TF).`] }
  // Exposição duplicada/hedge inútil: nunca direção oposta no mesmo símbolo.
  const oppositeOpen = trades.some((t) => isOpen(t) && t.symbol === report.symbol && t.direction !== dir)
  if (oppositeOpen)
    return { trade: null, reasons: [`Já há posição ${dir === "BUY" ? "SELL" : "BUY"} aberta em ${report.symbol} — não abrir direção oposta no mesmo símbolo.`] }
  const open = openAuto(trades)
  if (open.length >= MAX_OPEN_AUTO)
    return { trade: null, reasons: [`Máx. ${MAX_OPEN_AUTO} posições auto abertas.`] }
  const exp = exposure(trades, settings)
  if (exp.aggregateCap > 0 && exp.aggregateRisk >= exp.aggregateCap)
    return { trade: null, reasons: [`Cap de risco agregado atingido (${exp.aggregateRisk.toFixed(2)} € / ${exp.aggregateCap.toFixed(2)} €).`] }
  if (exp.symbolCap > 0 && exp.bySymbol[report.symbol] >= exp.symbolCap)
    return { trade: null, reasons: [`Cap de risco em ${report.symbol} atingido (${exp.bySymbol[report.symbol].toFixed(2)} € / ${exp.symbolCap.toFixed(2)} €) — exposição duplicada no símbolo.`] }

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

  // Fill de entrada adverso (spread/slippage simulados) e SL efetivo com
  // custo de saída reservado: lote e R:R já nascem líquidos de custos.
  const fill = entryFill(report.symbol, dir, price)
  const exitCost = marketFillCost(report.symbol)
  const dirSign = dir === "BUY" ? 1 : -1
  const risk = calcRisk({
    symbol: report.symbol, balance: settings.balance, riskPct: settings.riskPct,
    entry: fill, stopLoss: plan.stopLoss - dirSign * exitCost,
    takeProfit: exitFill(report.symbol, dir, plan.takeProfit1, "limit"),
    drawdown: dd,
    // A pausa de 2 losses já foi tratada acima com regra de dia seguinte;
    // aqui só passa streak <2 ou streak de dias anteriores.
    consecutiveLosses: 0,
  })
  if (risk.blocked) return { trade: null, reasons: risk.blockReasons }

  // Caps agregado/por símbolo: reduz o lote para caber no restante em vez
  // de duplicar exposição; abaixo de 25% do pretendido não vale a pena.
  const effRiskDist = Math.abs(fill - plan.stopLoss) + exitCost
  const perLotRisk = effRiskDist * CONTRACT_SIZE[report.symbol]
  let lot = risk.lot
  const intendedRisk = perLotRisk * lot
  const remaining = Math.min(
    exp.aggregateCap - exp.aggregateRisk,
    exp.symbolCap - exp.bySymbol[report.symbol],
  )
  if (remaining < intendedRisk) {
    lot = Math.floor((remaining / perLotRisk) * 100) / 100
    if (lot < 0.01 || perLotRisk * lot < intendedRisk * 0.25)
      return { trade: null, reasons: [`Sem margem nos caps de risco (restam ${Math.max(0, remaining).toFixed(2)} €; agregado ${exp.aggregateRisk.toFixed(2)}/${exp.aggregateCap.toFixed(2)} €, ${report.symbol} ${exp.bySymbol[report.symbol].toFixed(2)}/${exp.symbolCap.toFixed(2)} €).`] }
  }

  const riskAmount = Math.round(perLotRisk * lot * 100) / 100
  const round = (n: number) => Math.round(n * 100000) / 100000
  return {
    reasons: [],
    trade: {
      id: args.id, symbol: report.symbol, direction: dir, lot,
      entry: round(fill), stopLoss: plan.stopLoss, takeProfit: plan.takeProfit1,
      takeProfit2: plan.takeProfit2, initialStopLoss: plan.stopLoss,
      originalLot: lot, partialTaken: false, realizedPnl: 0,
      breakevenAt: null, peakPrice: price,
      costsEur: Math.round(marketFillCost(report.symbol) * CONTRACT_SIZE[report.symbol] * lot * 100) / 100,
      openedAt: now.toISOString(), closedAt: null, exit: null, pnl: null,
      timeframe: report.primaryTf, auto: true, riskAmount, rMultiple: null,
      closeReason: null, score: report.score, confidence: report.confidence,
      invalidation: plan.invalidation,
      // Banca à entrada (normalização relatórios banca 1000) + gates que
      // passaram, para o registo completo documentar a decisão.
      bankEur: settings.balance,
      gateSummary: [
        `AUTO transição fresca ${args.previousSignal?.verdict ?? "?"}→${dir} em fecho de vela ${report.primaryTf}`,
        `score ${report.score > 0 ? "+" : ""}${report.score} (≥${AUTO_MIN_SCORE})`,
        `confiança ${report.confidence} (≥${AUTO_MIN_CONFIDENCE})`,
        `TFs alinhados ${report.confluence.aligned}/${report.confluence.total}`,
        `RSI ${report.primaryTf} ${report.rsi?.toFixed(0) ?? "?"}`,
        `sessão ${report.session ?? "?"}`,
        `volatilidade ${report.volatility?.regime ?? "?"}`,
        `feed grau ${report.quality?.grade ?? "?"} ${report.quality?.score ?? "?"}/100`,
        `custos sim. ${cR.toFixed(2)}R (≤${MAX_COST_R}R)`,
        `equity ${settings.balance} € · risco ${settings.riskPct}% · banca início dia ${dd.dayStartEquityEur} € · piso diário ${dd.floorEur} €`,
        `invalidação: ${plan.invalidation}`,
      ].join(" · "),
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

const dirSignOf = (t: PaperTrade) => (t.direction === "BUY" ? 1 : -1)
/** Distância de risco inicial (entrada→SL inicial), base de 1R. */
export const initialRiskDistance = (t: PaperTrade) =>
  Math.abs(t.entry - (t.initialStopLoss ?? t.stopLoss))
/** Nível de breakeven líquido: entrada + custo de saída de mercado. */
export const breakevenLevel = (t: PaperTrade) =>
  t.entry + dirSignOf(t) * marketFillCost(t.symbol)
/** Parcial no TP1 é possível? (TP2 existe, ainda não feita, lote divisível) */
export const canPartial = (t: PaperTrade) =>
  Boolean(!t.partialTaken && t.takeProfit != null && t.takeProfit2 != null && t.lot > 0.01)

/**
 * Decisão de fecho TOTAL. `exit` é o preço/nível observado (antes de
 * custos); closeTrade aplica o fill simulado. TP1 com parcial possível
 * não fecha total aqui — quem trata é manageAutoTrade.
 */
export function evaluateAutoClose(
  t: PaperTrade, tick: PriceTick, now: Date,
): { exit: number; reason: CloseReason } | null {
  if (!t.auto || t.closedAt || tick.symbol !== t.symbol) return null
  if (tick.mock || tick.price == null || !Number.isFinite(tick.price)) return null
  const price = tick.price
  const buy = t.direction === "BUY"
  // SL primeiro (conservador): stop-market ao preço observado. Se o SL já
  // estava em breakeven/trailing, o motivo diz isso.
  if (buy ? price <= t.stopLoss : price >= t.stopLoss) {
    const locked = dirSignOf(t) * (t.stopLoss - t.entry)
    const reason: CloseReason = locked > marketFillCost(t.symbol) + 1e-9
      ? "trailing-stop" : t.breakevenAt ? "breakeven" : "SL"
    return { exit: price, reason }
  }
  if (t.takeProfit != null && (buy ? price >= t.takeProfit : price <= t.takeProfit)
    && !canPartial(t))
    return { exit: t.takeProfit, reason: "TP" }
  const flipped = tick.score != null && (buy ? tick.score <= -INVALIDATION_SCORE : tick.score >= INVALIDATION_SCORE)
  const opposite = tick.verdict != null && tick.verdict !== "WAIT" && tick.verdict !== "BLOCKED" && tick.verdict !== t.direction
  if (flipped || opposite) return { exit: price, reason: "invalidation" }
  const heldMin = (now.getTime() - new Date(t.openedAt).getTime()) / 60_000
  if (heldMin >= timeStopMinutes(t.timeframe ?? "15m")) return { exit: price, reason: "time-stop" }
  return null
}

/**
 * Fecha o lote restante ao fill simulado a partir do preço/nível observado
 * (`rawExit`): TP paga meio spread (limite), restantes custo de mercado.
 * PnL final = parcial já realizado + restante. Também usado no fecho manual.
 */
export function closeTrade(t: PaperTrade, rawExit: number, reason: CloseReason, now: Date): PaperTrade {
  const fill = exitFill(t.symbol, t.direction, rawExit, reason === "TP" ? "limit" : "market")
  const exitCostEur = (reason === "TP" ? limitFillCost(t.symbol) : marketFillCost(t.symbol))
    * CONTRACT_SIZE[t.symbol] * t.lot
  const pnl = Math.round(((t.realizedPnl ?? 0) + paperPnl(t, fill)) * 100) / 100
  const risk = tradeRiskAmount(t)
  return {
    ...t, closedAt: now.toISOString(), exit: Math.round(fill * 100000) / 100000,
    pnl, closeReason: reason,
    costsEur: Math.round(((t.costsEur ?? 0) + exitCostEur) * 100) / 100,
    rMultiple: risk > 0 ? Math.round((pnl / risk) * 100) / 100 : null,
  }
}

const REASON_LABEL: Record<CloseReason, string> = {
  SL: "stop loss", TP: "take profit", invalidation: "invalidação do sinal",
  "time-stop": "time-stop", manual: "fecho manual",
  breakeven: "breakeven (SL protegido a 1R)", "trailing-stop": "trailing stop",
}
export const closeReasonLabel = (r: CloseReason | null | undefined) => (r ? REASON_LABEL[r] : "—")

function closeEvent(t: PaperTrade): AutoEvent {
  const r = rMultiple(t)
  return {
    at: t.closedAt ?? new Date().toISOString(), kind: "closed",
    text: `Fechou ${t.direction} ${t.symbol} ${t.timeframe ?? ""} por ${closeReasonLabel(t.closeReason)}: `
      + `${(t.pnl ?? 0) >= 0 ? "+" : ""}${(t.pnl ?? 0).toFixed(2)} €${r != null ? ` (${r >= 0 ? "+" : ""}${r.toFixed(2)}R)` : ""} (paper, custos simulados incluídos)`,
  }
}

/**
 * Gestão de uma posição auto num tick de preço real:
 * 1) fecho total (SL/TP/invalidação/time-stop) — SL tem prioridade;
 * 2) TP1 atingido com parcial possível: fecha 50% ao nível (limite),
 *    SL do resto para breakeven, alvo passa a TP2;
 * 3) a +1R: SL para breakeven e trailing a 1R atrás do melhor preço
 *    observado (só aperta). Eventos só em marcos (BE, parcial, trailing
 *    com salto ≥0.25R) para não encher alertas a cada poll.
 * Mock/sem preço: não mexe em nada.
 */
export function manageAutoTrade(
  t: PaperTrade, tick: PriceTick, now: Date,
): { trade: PaperTrade; events: AutoEvent[] } {
  if (!t.auto || t.closedAt || tick.symbol !== t.symbol) return { trade: t, events: [] }
  if (tick.mock || tick.price == null || !Number.isFinite(tick.price)) return { trade: t, events: [] }
  const price = tick.price
  const buy = t.direction === "BUY"
  const peak = t.peakPrice == null ? price
    : buy ? Math.max(t.peakPrice, price) : Math.min(t.peakPrice, price)
  const withPeak: PaperTrade = peak === t.peakPrice ? t : { ...t, peakPrice: peak }

  const decision = evaluateAutoClose(withPeak, tick, now)
  if (decision) {
    const closed = closeTrade(withPeak, decision.exit, decision.reason, now)
    return { trade: closed, events: [closeEvent(closed)] }
  }

  // Parcial no TP1 (evaluateAutoClose não fecha total neste caso).
  if (canPartial(withPeak) && withPeak.takeProfit != null
    && (buy ? price >= withPeak.takeProfit : price <= withPeak.takeProfit)) {
    const partialLot = Math.max(0.01, Math.floor(withPeak.lot * PARTIAL_FRACTION * 100) / 100)
    const fill = exitFill(withPeak.symbol, withPeak.direction, withPeak.takeProfit, "limit")
    const realized = paperPnl({ ...withPeak, lot: partialLot }, fill)
    const be = breakevenLevel(withPeak)
    const stopLoss = buy ? Math.max(withPeak.stopLoss, be) : Math.min(withPeak.stopLoss, be)
    const next: PaperTrade = {
      ...withPeak,
      lot: Math.round((withPeak.lot - partialLot) * 100) / 100,
      partialTaken: true,
      realizedPnl: Math.round(((withPeak.realizedPnl ?? 0) + realized) * 100) / 100,
      takeProfit: withPeak.takeProfit2 ?? null,
      stopLoss,
      breakevenAt: withPeak.breakevenAt ?? now.toISOString(),
      costsEur: Math.round(((withPeak.costsEur ?? 0)
        + limitFillCost(withPeak.symbol) * CONTRACT_SIZE[withPeak.symbol] * partialLot) * 100) / 100,
    }
    return {
      trade: next,
      events: [{
        at: now.toISOString(), kind: "partial",
        text: `Parcial ${next.direction} ${next.symbol} ${next.timeframe ?? ""}: fechou ${partialLot} no TP1 `
          + `(${realized >= 0 ? "+" : ""}${realized.toFixed(2)} € realizados), resto ${next.lot} com SL em breakeven `
          + `e alvo TP2 ${next.takeProfit} (paper)`,
      }],
    }
  }

  // Breakeven a 1R + trailing a 1R atrás do peak observado.
  const riskDist = initialRiskDistance(withPeak)
  if (riskDist > 0) {
    const favorable = dirSignOf(withPeak) * (price - withPeak.entry)
    if (favorable >= BREAKEVEN_R * riskDist) {
      const trail = peak - dirSignOf(withPeak) * TRAILING_R * riskDist
      const be = breakevenLevel(withPeak)
      const desired = buy ? Math.max(trail, be) : Math.min(trail, be)
      const improves = buy ? desired > withPeak.stopLoss + 1e-9 : desired < withPeak.stopLoss - 1e-9
      if (improves) {
        const firstBe = !withPeak.breakevenAt
        const jumpR = Math.abs(desired - withPeak.stopLoss) / riskDist
        const next: PaperTrade = {
          ...withPeak, stopLoss: Math.round(desired * 100000) / 100000,
          breakevenAt: withPeak.breakevenAt ?? now.toISOString(),
        }
        const events: AutoEvent[] = []
        if (firstBe) events.push({
          at: now.toISOString(), kind: "breakeven",
          text: `Breakeven ${next.direction} ${next.symbol} ${next.timeframe ?? ""}: +1R atingido, `
            + `SL subiu para ${next.stopLoss} e passa a trailing a 1R do melhor preço (paper)`,
        })
        else if (jumpR >= 0.25) events.push({
          at: now.toISOString(), kind: "trailing",
          text: `Trailing ${next.direction} ${next.symbol} ${next.timeframe ?? ""}: SL apertou para ${next.stopLoss} (paper)`,
        })
        return { trade: next, events }
      }
    }
  }
  return { trade: withPeak, events: [] }
}

/** Gere posições auto com os ticks dados (fechos, parcial, BE/trailing). */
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
    const managed = manageAutoTrade(t, tick, now)
    events.push(...managed.events)
    return managed.trade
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
 * Devolve também o estado do piso com dia/banca de início atualizados
 * (a UI persiste-o) e o status (equity/início do dia/piso) após os fechos do
 * ciclo: o dimensionamento das aberturas já usa a equity pós-fecho.
 * Com drawdown bloqueado, fechos/gestão correm na mesma — só não abre.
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
  drawdown: DrawdownState; drawdownStatus: DrawdownStatus
} {
  // Invalidação exige score do TF da posição: sem relatório desse TF, tick sem score.
  // Gestão/fechos primeiro, sempre — mesmo com drawdown bloqueado.
  let { trades, events } = runAutoClosesWithTf(args.trades, args.reports, args.now)
  const status = drawdownGate(trades, args.settings, args.now)
  const drawdown = withUpdatedDayStart(args.settings.drawdown, status)
  const settings: AutoRiskSettings = {
    ...args.settings, balance: status.equityEur, drawdown,
  }
  const blockReasons: string[] = []
  const signalStates: AutoSignalStates = { ...(args.signalStates ?? {}) }
  for (const report of args.reports) {
    const key = signalKey(report.symbol, report.primaryTf)
    const decision = evaluateAutoOpen({
      enabled: args.enabled, report, checklistOk: args.checklistOk,
      settings, trades, now: args.now, id: args.newId(),
      previousSignal: signalStates[key] ?? null,
    })
    if (decision.trade) {
      trades = [decision.trade, ...trades]
      events = [...events, {
        at: args.now.toISOString(), kind: "opened",
        text: `Abriu ${decision.trade.direction} ${decision.trade.symbol} ${decision.trade.timeframe} `
          + `${decision.trade.lot} @ ${decision.trade.entry} (fill c/ custos simulados; feed ${report.price}) · SL ${decision.trade.stopLoss} `
          + `· TP1 ${decision.trade.takeProfit} (parcial 50%) · TP2 ${decision.trade.takeProfit2} · BE/trailing a 1R `
          + `· risco ${decision.trade.riskAmount?.toFixed(2)} € (paper, transição fresca score ${report.score}, confiança ${report.confidence})`,
      }]
    } else if (args.enabled) {
      const slotOpen = trades.some((t) => isOpen(t) && t.symbol === report.symbol
        && (t.timeframe === report.primaryTf || !t.timeframe))
      const ddBlocked = decision.reasons[0]?.startsWith("Piso diário")
      blockReasons.push(slotOpen && !ddBlocked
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
  return { trades, events, blockReasons, signalStates, drawdown, drawdownStatus: status }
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
    const managed = manageAutoTrade(t, tick, now)
    events.push(...managed.events)
    return managed.trade
  })
  return { trades: next, events }
}
