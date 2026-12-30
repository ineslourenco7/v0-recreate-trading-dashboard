export type SymbolId = "BTCUSD" | "XAUUSD" | "US100" | "US30"
/** Ordem do cockpit/scan: XAU/BTC primeiro (auto já existente), depois índices. */
export const SYMBOLS: SymbolId[] = ["XAUUSD", "BTCUSD", "US100", "US30"]
export const isSymbolId = (s: string): s is SymbolId =>
  (SYMBOLS as string[]).includes(s)
/** Índices cash NY: feed/sessão próprios (ver lib/feed.ts, indicators.nyCashSessionAt). */
export const isIndexSymbol = (s: SymbolId): boolean => s === "US100" || s === "US30"
export type Verdict = "BUY" | "SELL" | "WAIT" | "BLOCKED"
export type Direction = "BUY" | "SELL"

export interface FeedSnapshot {
  symbol: SymbolId
  price: number | null
  change24hPct: number | null
  closes: number[]
  mock: boolean
  source: string
  updatedAt: string
  note?: string
}

/** Qualidade medida do feed/proxy gratuito (ver lib/feed-quality.ts). */
export interface FeedQuality {
  grade: "A" | "B" | "C" | "blocked"
  /** 0–100, penalizações transparentes em `issues`. */
  score: number
  issues: string[]
  /** |preço − fecho proxy| / fecho proxy, em %. Null = sem referência. */
  proxyDivergencePct: number | null
  /** Spread do proxy Binance (bookTicker) em bps. Null = desconhecido. */
  proxySpreadBps: number | null
  /** Atraso da última vela fechada dos TFs do auto (1/5/15m), minutos. */
  staleMinutes: number | null
  checkedAt: string
}

export interface CalendarState {
  available: boolean
  blocked: boolean
  nextEvent: { title: string; date: string; impact: string; country: string } | null
  minutesToNext: number | null
  source: string
}

export interface Analysis {
  symbol: SymbolId
  verdict: Verdict
  score: number
  reasons: string[]
  price: number | null
  change24hPct: number | null
  emaFast: number | null
  emaSlow: number | null
  rsi: number | null
  mock: boolean
  source: string
  calendar: CalendarState
  updatedAt: string
}

export function ema(values: number[], period: number): number | null {
  if (values.length < period) return null
  const k = 2 / (period + 1)
  let out = values.slice(0, period).reduce((a, b) => a + b, 0) / period
  for (const v of values.slice(period)) out = v * k + out * (1 - k)
  return out
}

export function rsi(values: number[], period = 14): number | null {
  if (values.length <= period) return null
  let gain = 0, loss = 0
  for (let i = values.length - period; i < values.length; i++) {
    const d = values[i] - values[i - 1]
    if (d >= 0) gain += d; else loss -= d
  }
  if (loss === 0) return 100
  const rs = gain / period / (loss / period)
  return 100 - 100 / (1 + rs)
}

export function analyze(feed: FeedSnapshot, calendar: CalendarState): Analysis {
  const reasons: string[] = []
  const fast = ema(feed.closes, 9)
  const slow = ema(feed.closes, 21)
  const r = rsi(feed.closes)
  let score = 0
  if (fast != null && slow != null) {
    const spreadPct = ((fast - slow) / slow) * 100
    score += Math.max(-50, Math.min(50, spreadPct * 25))
    reasons.push(fast > slow ? `EMA9 acima da EMA21 (${spreadPct.toFixed(3)}%)` : `EMA9 abaixo da EMA21 (${spreadPct.toFixed(3)}%)`)
  }
  if (r != null) {
    score += (r - 50) * 0.7
    reasons.push(`RSI14 ${r.toFixed(1)}${r >= 70 ? " (sobrecomprado)" : r <= 30 ? " (sobrevendido)" : ""}`)
  }
  if (feed.change24hPct != null) {
    score += Math.max(-15, Math.min(15, feed.change24hPct * 3))
    reasons.push(`Variação 24h ${feed.change24hPct >= 0 ? "+" : ""}${feed.change24hPct.toFixed(2)}%`)
  }
  score = Math.round(Math.max(-100, Math.min(100, score)))

  let verdict: Verdict
  if (feed.mock || feed.price == null) {
    verdict = "BLOCKED"
    reasons.unshift("Sem feed real — veredito bloqueado, dados mock não operam.")
  } else if (calendar.blocked) {
    verdict = "BLOCKED"
    reasons.unshift(`Janela de notícia de alto impacto: ${calendar.nextEvent?.title ?? "evento USD"}.`)
  } else if (!calendar.available) {
    verdict = "WAIT"
    reasons.unshift("Calendário económico indisponível — sem BUY/SELL sem confirmar notícias.")
  } else if (fast == null || slow == null || r == null) {
    verdict = "WAIT"
    reasons.unshift("Histórico insuficiente para tendência/RSI.")
  } else if (score >= 35 && r < 72) verdict = "BUY"
  else if (score <= -35 && r > 28) verdict = "SELL"
  else {
    verdict = "WAIT"
    reasons.push(r >= 72 || r <= 28 ? "RSI em extremo — esperar arrefecimento, não perseguir preço." : "Sinal sem força/confirmação suficiente (limiar ±35).")
  }
  if (calendar.available && calendar.nextEvent && calendar.minutesToNext != null)
    reasons.push(`Próxima notícia USD alto impacto: ${calendar.nextEvent.title} em ${calendar.minutesToNext} min.`)
  if (feed.note) reasons.push(feed.note)

  return {
    symbol: feed.symbol, verdict, score, reasons,
    price: feed.price, change24hPct: feed.change24hPct,
    emaFast: fast, emaSlow: slow, rsi: r,
    mock: feed.mock, source: feed.source, calendar, updatedAt: feed.updatedAt,
  }
}

/**
 * Contract sizes: XAUUSD 1 lot = 100 oz; BTCUSD 1 lot = 1 BTC;
 * US100/US30 1 lot = 1 unidade do índice (1 ponto = 1 $/lote, convenção
 * Hantec/MT5 medida para estes símbolos). Confirmar sempre na
 * especificação do símbolo no broker — índices variam (1/5/10) por broker.
 */
export const CONTRACT_SIZE: Record<SymbolId, number> = {
  XAUUSD: 100, BTCUSD: 1, US100: 1, US30: 1,
}

export interface RiskInput {
  symbol: SymbolId
  /** Equity atual (€) — base do risco/trade (compõe com PnL fechado). */
  balance: number
  riskPct: number
  entry: number
  stopLoss: number
  takeProfit?: number
  /**
   * Piso diário fixo (ver drawdownStatus, reset Europe/Lisbon):
   * banca de início do dia × 0,94. Sem outro limite — só bloqueia novas
   * entradas quando a equity cai a esse piso.
   */
  drawdown?: Pick<DrawdownStatus, "blocked" | "equityEur" | "dayStartEquityEur" | "floorEur"> | null
  consecutiveLosses: number
}

export interface RiskResult {
  riskAmount: number
  stopDistance: number
  lot: number
  rewardRisk: number | null
  blocked: boolean
  blockReasons: string[]
}

export function calcRisk(i: RiskInput): RiskResult {
  const riskAmount = Math.max(0, (i.balance * i.riskPct) / 100)
  const stopDistance = Math.abs(i.entry - i.stopLoss)
  const perLot = stopDistance * CONTRACT_SIZE[i.symbol]
  const lot = perLot > 0 ? Math.floor((riskAmount / perLot) * 100) / 100 : 0
  const rewardRisk = i.takeProfit && stopDistance > 0 ? Math.abs(i.takeProfit - i.entry) / stopDistance : null
  const blockReasons: string[] = []
  if (!(i.balance > 0)) blockReasons.push("Saldo inválido.")
  if (!(stopDistance > 0)) blockReasons.push("Stop loss igual à entrada.")
  if (lot < 0.01) blockReasons.push("Lote calculado abaixo do mínimo 0.01 — risco demasiado alto para este stop.")
  if (i.drawdown?.blocked) blockReasons.push(drawdownBlockReason(i.drawdown))
  if (i.consecutiveLosses >= 2) blockReasons.push("Pausa após 2 losses consecutivos.")
  if (rewardRisk != null && rewardRisk < 1.5) blockReasons.push(`Rácio risco/retorno ${rewardRisk.toFixed(2)} abaixo de 1.5.`)
  return { riskAmount, stopDistance, lot, rewardRisk, blocked: blockReasons.length > 0, blockReasons }
}

export type CloseReason =
  | "SL" | "TP" | "invalidation" | "time-stop" | "manual"
  | "breakeven" | "trailing-stop"

export interface PaperTrade {
  id: string
  symbol: SymbolId
  direction: Direction
  lot: number
  entry: number
  stopLoss: number
  takeProfit: number | null
  openedAt: string
  closedAt: string | null
  exit: number | null
  pnl: number | null
  /** Campos do auto-paper/journal (opcionais: trades antigos não os têm). */
  timeframe?: string
  auto?: boolean
  /** Risco inicial em € (|entrada−SL| × contrato × lote) — base do múltiplo R. */
  riskAmount?: number
  rMultiple?: number | null
  closeReason?: CloseReason | null
  /** Score do veredito à entrada e texto de invalidação do plano. */
  score?: number
  invalidation?: string
  /** Confiança à entrada (calibração; concordância TFs, não prob. de ganho). */
  confidence?: number
  /**
   * Gestão auto (breakeven 1R / TP parcial / trailing):
   * `lot` é o lote RESTANTE aberto; `originalLot` o inicial. PnL já
   * realizado em parcial fica em `realizedPnl` e soma no fecho final.
   */
  originalLot?: number
  initialStopLoss?: number
  takeProfit2?: number | null
  partialTaken?: boolean
  realizedPnl?: number
  breakevenAt?: string | null
  /** Melhor preço observado a favor (base do trailing). */
  peakPrice?: number | null
  /** Custos simulados acumulados em € (spread/slippage, ver execution.ts). */
  costsEur?: number
  /**
   * Banca paper (€) à entrada — base da normalização dos relatórios para
   * banca 1000 (lib/reports.ts). Trades antigos sem este campo foram
   * dimensionados na escala de 10000 e dividem por 10, assinalados.
   */
  bankEur?: number
  /** Resumo dos gates/decisão à entrada (score, transição, sessão, …). */
  gateSummary?: string
}

export function paperPnl(t: Pick<PaperTrade, "symbol" | "direction" | "lot" | "entry">, exit: number): number {
  const diff = t.direction === "BUY" ? exit - t.entry : t.entry - exit
  return Math.round(diff * CONTRACT_SIZE[t.symbol] * t.lot * 100) / 100
}

export function consecutiveLosses(trades: PaperTrade[]): number {
  const closed = trades.filter((t) => t.pnl != null).sort((a, b) => (b.closedAt ?? "").localeCompare(a.closedAt ?? ""))
  let n = 0
  for (const t of closed) { if ((t.pnl ?? 0) < 0) n++; else break }
  return n
}

/**
 * Piso diário FIXO: banca de início do dia × 0,94, reset diário
 * Europe/Lisbon. Não é pico nem trailing: se a equity sobe intradia, o
 * piso NÃO sobe. Sem outro limite de perda (sem limite fixo €/dia nem
 * drawdown desde máximo).
 * Ex.: início do dia 1.000 € → piso 940 € todo o dia, mesmo que a
 * equity suba a 1.100 €; só bloqueia novas entradas (auto e manual
 * paper) se cair a ≤940 €. Hoje/migração: banca 1.023,50 € → piso
 * 962,09 €. No dia seguinte (Europe/Lisbon) a banca de início passa a
 * ser a equity então observada e o piso recalcula (×0,94).
 * Posições abertas não são fechadas por isto — continuam vigiadas
 * (SL/TP/breakeven/trailing/invalidação/time-stop no auto).
 *
 * Modelo de equity (sem duplicar PnL legado):
 *   equity = banca base + PnL fechado desde a base (`baseAt`).
 * A banca base inicial/migração é 1.023,50 € — já é a banca composta
 * atual, por isso o PnL fechado ANTES da base não entra outra vez.
 * Trades abertos a partir da base contam o PnL bruto (€ reais à escala
 * da equity à entrada). Trades abertos antes da base mas fechados
 * depois (legado escala 10.000 sem `bankEur`, ou banca 1.000) contam
 * escalados para a banca base (pnl × base/bancaÀEntrada), para não
 * distorcer a equity com a escala antiga. PnL flutuante de posições
 * abertas e parciais realizados ainda abertos não contam — só fechos.
 * Estado persistente (localStorage na UI): base + dia (Europe/Lisbon) +
 * banca de início desse dia. A banca de início é a equity da primeira
 * observação do dia (abertura da página/ciclo); fica fixa até ao reset.
 */
export const DAILY_FLOOR_PCT = 6
/** Banca paper atual à migração (risco 2%/trade, piso hoje 962,09 €). */
export const DEFAULT_BASE_EQUITY_EUR = 1023.5
/** Escala assumida de trades antigos sem `bankEur` (ver lib/reports.ts). */
const LEGACY_BANK_EUR = 10000

const lisbonDayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit",
})
/** Dia civil Europe/Lisbon (YYYY-MM-DD) de um instante — chave do reset. */
export const lisbonDayKey = (d: Date): string => lisbonDayFmt.format(d)

export interface DrawdownState {
  /** Banca base (€) no instante da base — âncora da equity. */
  baseEquityEur: number
  /** Instante ISO da base: só PnL fechado depois disto conta. */
  baseAt: string
  /** Dia Europe/Lisbon (YYYY-MM-DD) a que a banca de início pertence. */
  day: string
  /** Banca (€) no início desse dia — fixa até ao reset; piso = ×0,94. */
  dayStartEquityEur: number
}

export interface DrawdownStatus {
  baseEquityEur: number
  baseAt: string
  /** Dia Europe/Lisbon atual (YYYY-MM-DD). */
  day: string
  /** PnL fechado desde a base (€, já sem duplicar legado). */
  closedPnlEur: number
  equityEur: number
  /** Banca de início do dia (€); dia novo = equity da 1.ª observação. */
  dayStartEquityEur: number
  /** Piso fixo do dia = banca de início × 0,94. Equity ≤ piso bloqueia. */
  floorEur: number
  /** Queda da equity face ao início do dia, em % (0 se está acima). */
  drawdownPct: number
  /** Distância da equity ao piso (€; ≤0 quando bloqueado). */
  distanceEur: number
  /** Distância ao piso em % da banca de início do dia. */
  distancePct: number
  blocked: boolean
}

const round2 = (n: number) => Math.round(n * 100) / 100

export function initialDrawdownState(
  now: Date, baseEquityEur: number = DEFAULT_BASE_EQUITY_EUR,
): DrawdownState {
  const base = baseEquityEur > 0 ? round2(baseEquityEur) : DEFAULT_BASE_EQUITY_EUR
  return {
    baseEquityEur: base, baseAt: now.toISOString(),
    day: lisbonDayKey(now), dayStartEquityEur: base,
  }
}

/** Valida estado guardado; inválido/ausente ⇒ migração 1.023,50 € agora. */
export function normalizeDrawdownState(raw: unknown, now: Date): DrawdownState {
  if (raw && typeof raw === "object") {
    const r = raw as Partial<DrawdownState>
    if (typeof r.baseEquityEur === "number" && r.baseEquityEur > 0
      && typeof r.dayStartEquityEur === "number" && r.dayStartEquityEur > 0
      && typeof r.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.day)
      && typeof r.baseAt === "string" && Number.isFinite(Date.parse(r.baseAt))) {
      return {
        baseEquityEur: round2(r.baseEquityEur),
        baseAt: r.baseAt,
        day: r.day,
        dayStartEquityEur: round2(r.dayStartEquityEur),
      }
    }
  }
  return initialDrawdownState(now)
}

/** PnL fechado desde a base, sem duplicar nem distorcer o legado. */
export function closedPnlSinceBase(trades: PaperTrade[], state: DrawdownState): number {
  let sum = 0
  for (const t of trades) {
    if (!t.closedAt || t.pnl == null || t.closedAt <= state.baseAt) continue
    if (t.openedAt >= state.baseAt) {
      sum += t.pnl // aberto já neste regime: € reais à escala da equity
    } else {
      // Aberto antes da base (legado/banca antiga): exprime na banca base.
      const bankAtEntry = t.bankEur && t.bankEur > 0 ? t.bankEur : LEGACY_BANK_EUR
      sum += t.pnl * (state.baseEquityEur / bankAtEntry)
    }
  }
  return round2(sum)
}

export function drawdownStatus(
  trades: PaperTrade[], state: DrawdownState, now: Date = new Date(),
): DrawdownStatus {
  const day = lisbonDayKey(now)
  const closedPnlEur = closedPnlSinceBase(trades, state)
  const equityEur = round2(state.baseEquityEur + closedPnlEur)
  // Reset diário Europe/Lisbon: dia novo ⇒ banca de início = equity da
  // primeira observação; mesmo dia ⇒ banca de início guardada, fixa
  // (subir intradia não mexe no piso).
  const dayStartEquityEur = state.day === day ? state.dayStartEquityEur : equityEur
  const floorEur = round2(dayStartEquityEur * (1 - DAILY_FLOOR_PCT / 100))
  const drawdownPct = dayStartEquityEur > 0
    ? Math.round(Math.max(0, ((dayStartEquityEur - equityEur) / dayStartEquityEur) * 100) * 10000) / 10000
    : 0
  return {
    baseEquityEur: state.baseEquityEur,
    baseAt: state.baseAt,
    day,
    closedPnlEur,
    equityEur,
    dayStartEquityEur,
    floorEur,
    drawdownPct,
    distanceEur: round2(equityEur - floorEur),
    distancePct: dayStartEquityEur > 0
      ? Math.round(((equityEur - floorEur) / dayStartEquityEur) * 100 * 10000) / 10000
      : 0,
    blocked: equityEur <= floorEur,
  }
}

/** Estado com dia/banca de início atualizados (reset) para persistir. */
export function withUpdatedDayStart(state: DrawdownState, status: DrawdownStatus): DrawdownState {
  return status.day !== state.day
    ? { ...state, day: status.day, dayStartEquityEur: status.dayStartEquityEur }
    : state
}

export function drawdownBlockReason(
  s: Pick<DrawdownStatus, "equityEur" | "dayStartEquityEur" | "floorEur">,
): string {
  return `Piso diário atingido (equity ${s.equityEur.toFixed(2)} € ≤ piso `
    + `${s.floorEur.toFixed(2)} € = 94% da banca de início do dia `
    + `${s.dayStartEquityEur.toFixed(2)} €) — novas entradas bloqueadas hoje; `
    + `posições abertas continuam vigiadas (SL/TP/trailing) e o piso `
    + `reinicia no dia seguinte (Europe/Lisbon).`
}
