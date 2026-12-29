/**
 * Motor de sinais transparente: score ponderado com componentes visíveis.
 * Nenhum componente promete resultado — é leitura probabilística do passado recente.
 * Mock nunca produz BUY/SELL (regra herdada do cockpit).
 */
import {
  adxSeries, atrSeries, bollingerSeries, clamp, closes, correlation, emaSeries, last,
  liquiditySweeps, macdSeries, marketStructure, rsiSeries, sessionAt, supportResistance,
  volatilityRegime, vwapSeries, type Candle, type Level, type SessionName, type Structure, type Sweep,
} from "./indicators.ts"
import type { CalendarState, Direction, FeedQuality, SymbolId, Verdict } from "./cockpit.ts"
import { entryFill, exitFill, costModelLabel } from "./execution.ts"

export const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"] as const
export type Timeframe = (typeof TIMEFRAMES)[number]
/** Peso base de confluência (contexto maior pesa mais). O TF principal escolhido
 *  recebe 50% do score; os restantes partilham 50% proporcionalmente a estes pesos. */
export const TF_WEIGHT: Record<Timeframe, number> = {
  "1m": 0.05, "5m": 0.1, "15m": 0.15, "30m": 0.15, "1h": 0.2, "4h": 0.2, "1d": 0.15,
}
export const PRIMARY_WEIGHT = 0.5

export interface Component { key: string; label: string; weight: number; value: number; detail: string }
export interface TfAnalysis {
  tf: Timeframe
  score: number // -100..100
  components: Component[]
  price: number | null
  ema9: number | null; ema21: number | null; ema50: number | null
  rsi: number | null; macdHist: number | null; adx: number | null; plusDi: number | null; minusDi: number | null
  atr: number | null; atrPct: number | null
  pctB: number | null; bandwidth: number | null; vwap: number | null
  structure: Structure; structureDetail: string
  levels: Level[]; sweeps: Sweep[]
  volatility: ReturnType<typeof volatilityRegime>
  candles: number
}

const norm = (v: number, scale: number) => clamp(v / scale, -1, 1)

export function analyzeTimeframe(tf: Timeframe, cs: Candle[]): TfAnalysis {
  const cl = closes(cs)
  const price = cl.at(-1) ?? null
  const ema9 = last(emaSeries(cl, 9)), ema21 = last(emaSeries(cl, 21)), ema50 = last(emaSeries(cl, 50))
  const rsi = last(rsiSeries(cl))
  const macd = macdSeries(cl); const macdHist = last(macd.hist); const macdVal = last(macd.macd)
  const adxS = adxSeries(cs); const adx = last(adxS.adx), plusDi = last(adxS.plusDi), minusDi = last(adxS.minusDi)
  const atr = last(atrSeries(cs))
  const bb = bollingerSeries(cl); const pctB = last(bb.pctB), bandwidth = last(bb.bandwidth)
  const vwap = last(vwapSeries(cs))
  const st = marketStructure(cs)
  const vol = volatilityRegime(cs)
  const levels = price != null ? supportResistance(cs, price) : []
  const sweeps = liquiditySweeps(cs)
  const comp: Component[] = []
  const push = (key: string, label: string, weight: number, value: number, detail: string) =>
    comp.push({ key, label, weight, value: Math.round(clamp(value, -1, 1) * 100) / 100, detail })

  // Tendência EMA (30%): alinhamento 9>21>50 e distância normalizada por ATR
  if (price != null && ema9 != null && ema21 != null && atr) {
    const align = (ema9 > ema21 ? 0.5 : -0.5) + (ema50 != null ? (ema21 > ema50 ? 0.3 : -0.3) : 0) + (price > ema21 ? 0.2 : -0.2)
    push("ema", "Tendência EMA 9/21/50", 0.3, clamp(align * 0.7 + norm((ema9 - ema21) / atr, 1.5) * 0.3, -1, 1),
      `EMA9 ${ema9.toFixed(2)} ${ema9 > ema21 ? ">" : "<"} EMA21 ${ema21.toFixed(2)}${ema50 != null ? `, EMA50 ${ema50.toFixed(2)}` : ""}`)
  } else push("ema", "Tendência EMA 9/21/50", 0.3, 0, "Histórico insuficiente")

  // Estrutura (20%)
  push("structure", "Estrutura HH/HL · LH/LL", 0.2, st.bias, `${st.structure} (${st.detail})`)

  // Momentum RSI+MACD (20%): RSI centrado, penaliza extremos (não perseguir)
  if (rsi != null) {
    const rsiScore = rsi >= 72 ? 0.25 : rsi <= 28 ? -0.25 : norm(rsi - 50, 22)
    const macdScore = macdHist != null && atr ? norm(macdHist / atr, 0.35) : 0
    push("momentum", "Momentum RSI/MACD", 0.2, clamp(rsiScore * 0.6 + macdScore * 0.4, -1, 1),
      `RSI14 ${rsi.toFixed(1)}${rsi >= 72 ? " sobrecomprado" : rsi <= 28 ? " sobrevendido" : ""} · MACD hist ${macdHist?.toFixed(3) ?? "—"}${macdVal != null ? ` (MACD ${macdVal.toFixed(3)})` : ""}`)
  } else push("momentum", "Momentum RSI/MACD", 0.2, 0, "Histórico insuficiente")

  // Força ADX/DI (10%): direção dos DI escalada pela força; ADX<18 = range, sinal fraco
  if (adx != null && plusDi != null && minusDi != null) {
    const strength = clamp((adx - 15) / 25, 0, 1)
    push("adx", "Força ADX/+DI/−DI", 0.1, norm(plusDi - minusDi, 20) * strength,
      `ADX ${adx.toFixed(1)} (${adx < 18 ? "range/sem tendência" : adx > 30 ? "tendência forte" : "tendência moderada"}) · +DI ${plusDi.toFixed(1)} / −DI ${minusDi.toFixed(1)}`)
  } else push("adx", "Força ADX/+DI/−DI", 0.1, 0, "Histórico insuficiente")

  // Posição: Bollinger %B + VWAP (10%)
  if (price != null && pctB != null) {
    const bbScore = pctB > 1 ? 0.3 : pctB < 0 ? -0.3 : norm(pctB - 0.5, 0.5) * 0.7
    const vwapScore = vwap != null && atr ? norm((price - vwap) / atr, 2) : 0
    push("position", "Posição Bollinger/VWAP", 0.1, clamp(bbScore * 0.5 + vwapScore * 0.5, -1, 1),
      `%B ${pctB.toFixed(2)} · largura BB ${bandwidth?.toFixed(2) ?? "—"}% · preço ${vwap != null ? (price > vwap ? "acima" : "abaixo") : "—"} do VWAP ${vwap?.toFixed(2) ?? "—"}`)
  } else push("position", "Posição Bollinger/VWAP", 0.1, 0, "Histórico insuficiente")

  // Liquidez/sweeps recentes (10%): sweep buy-side rejeitado = viés vendedor e vice-versa
  const recent = sweeps.filter((s) => cs.length === 0 || s.at >= cs[Math.max(0, cs.length - 12)].t)
  const sweepBias = recent.reduce((s, x) => s + (x.kind === "sell-side" ? 0.6 : -0.6), 0)
  push("liquidity", "Liquidez / sweeps", 0.1, clamp(sweepBias, -1, 1),
    recent.length ? recent.map((s) => `${s.kind} @ ${s.level.toFixed(2)}`).join(" · ") : "Sem sweep recente (últimas 12 velas)")

  const score = Math.round(comp.reduce((s, c) => s + c.weight * c.value, 0) * 100)
  return {
    tf, score, components: comp, price, ema9, ema21, ema50, rsi, macdHist, adx, plusDi, minusDi,
    atr, atrPct: vol.atrPct, pctB, bandwidth, vwap,
    structure: st.structure, structureDetail: st.detail, levels, sweeps, volatility: vol, candles: cs.length,
  }
}

export interface TradePlan {
  direction: Direction
  entry: number; stopLoss: number; takeProfit1: number; takeProfit2: number
  riskReward1: number; riskReward2: number
  invalidation: string; basis: string
}

/** Plano a partir de ATR (15m) + nível estrutural mais próximo; SL nunca dentro do ruído (<0.8×ATR). */
export function buildPlan(direction: Direction, price: number, atr: number, levels: Level[], structureDetail: string, tf: Timeframe = "15m"): TradePlan {
  const dir = direction === "BUY" ? 1 : -1
  // Nível tem de estar do lado certo da entrada (spot pode divergir do proxy das velas)
  const guard = levels
    .filter((l) => (direction === "BUY" ? l.price < price : l.price > price))
    .sort((a, b) => Math.abs(a.distancePct) - Math.abs(b.distancePct))[0]
  const atrStop = price - dir * 1.2 * atr
  let stop = atrStop
  let basis = `SL a 1.2×ATR ${tf} (${atr.toFixed(2)})`
  if (guard && Math.abs(price - guard.price) >= 0.8 * atr && Math.abs(price - guard.price) <= 2.5 * atr) {
    stop = guard.price - dir * 0.25 * atr
    basis = `SL além ${guard.kind === "support" ? "do suporte" : "da resistência"} ${guard.price.toFixed(2)} (${guard.touches} toques) + 0.25×ATR`
  }
  const risk = Math.abs(price - stop)
  const target = levels
    .filter((l) => (direction === "BUY" ? l.price > price : l.price < price) && Math.abs(l.price - price) >= 1.2 * risk && Math.abs(l.price - price) <= 4 * risk)
    .sort((a, b) => Math.abs(a.distancePct) - Math.abs(b.distancePct))[0]
  const tp1 = target ? target.price : price + dir * 1.5 * risk
  const tp2 = price + dir * Math.max(2.5 * risk, Math.abs(tp1 - price) * 1.6)
  return {
    direction, entry: price, stopLoss: stop, takeProfit1: tp1, takeProfit2: tp2,
    riskReward1: Math.round((Math.abs(tp1 - price) / risk) * 100) / 100,
    riskReward2: Math.round((Math.abs(tp2 - price) / risk) * 100) / 100,
    invalidation: `Fecho ${tf} ${direction === "BUY" ? "abaixo" : "acima"} de ${stop.toFixed(2)} invalida a leitura (${structureDetail}).`,
    basis: `${basis} · TP1 ${target ? `no nível ${target.price.toFixed(2)} (${target.touches} toques)` : "a 1.5R (sem nível estrutural ≥1.2R)"}`,
  }
}

export interface SignalReport {
  symbol: SymbolId
  primaryTf: Timeframe
  verdict: Verdict
  score: number
  confidence: number // 0-100: concordância entre TFs + força, NÃO probabilidade de ganho
  confluence: { aligned: number; total: number; label: string }
  timeframes: TfAnalysis[]
  components: Component[] // média ponderada por TF
  reasons: string[]
  warnings: string[]
  plan: TradePlan | null
  session: { name: SessionName; note: string }
  correlations: { label: string; value: number | null; n: number; note: string }[]
  price: number | null
  change24hPct: number | null
  mock: boolean
  source: string
  calendar: CalendarState
  updatedAt: string
  /** Qualidade medida do feed/proxy (null em inputs de teste/antigos). */
  quality: FeedQuality | null
}

export interface SignalInput {
  symbol: SymbolId
  price: number | null
  change24hPct: number | null
  candlesByTf: Partial<Record<Timeframe, Candle[]>>
  mock: boolean
  source: string
  note?: string
  correlations?: { label: string; a: Candle[]; b: Candle[]; note: string }[]
  quality?: FeedQuality | null
  now?: Date
  /**
   * Mercado de sessão (US100/US30 cash NY): false ⇒ veredito BLOCKED
   * (índice parado no último fecho não é preço operável), mesmo com
   * score forte. Undefined = 24/7 (BTC) ou quase (ouro, filtro próprio).
   */
  marketOpen?: boolean
  /** Sessão a mostrar (índices: cash NY com DST); default sessionAt UTC. */
  session?: { name: SessionName; note: string }
}

export const BUY_THRESHOLD = 32

export function buildSignal(input: SignalInput, calendar: CalendarState, primaryTf: Timeframe = "15m"): SignalReport {
  const tfs = TIMEFRAMES.filter((tf) => (input.candlesByTf[tf]?.length ?? 0) >= 55)
    .map((tf) => analyzeTimeframe(tf, input.candlesByTf[tf]!))
  const hasPrimary = tfs.some((t) => t.tf === primaryTf)
  const otherBase = tfs.filter((t) => t.tf !== primaryTf).reduce((s, t) => s + TF_WEIGHT[t.tf], 0) || 1
  const effWeight = (tf: Timeframe) => !hasPrimary
    ? TF_WEIGHT[tf] / (tfs.reduce((s, t) => s + TF_WEIGHT[t.tf], 0) || 1)
    : tf === primaryTf ? PRIMARY_WEIGHT : ((1 - PRIMARY_WEIGHT) * TF_WEIGHT[tf]) / otherBase
  const score = Math.round(tfs.reduce((s, t) => s + effWeight(t.tf) * t.score, 0))
  const dir = score >= 0 ? 1 : -1
  const aligned = tfs.filter((t) => Math.sign(t.score) === dir && Math.abs(t.score) >= 12).length
  const agreement = tfs.length ? aligned / tfs.length : 0
  const confidence = Math.round(clamp(Math.abs(score) * 0.65 + agreement * 35, 0, 100))

  const compKeys = ["ema", "structure", "momentum", "adx", "position", "liquidity"]
  const components: Component[] = compKeys.map((key) => {
    const parts = tfs.map((t) => t.components.find((c) => c.key === key)!).filter(Boolean)
    const w = parts[0]?.weight ?? 0
    const value = parts.length
      ? Math.round(tfs.reduce((s, t, i) => s + effWeight(t.tf) * parts[i].value, 0) * 100) / 100 : 0
    return { key, label: parts[0]?.label ?? key, weight: w, value, detail: parts.map((p, i) => `${tfs[i].tf}: ${p.detail}`).join(" | ") }
  })

  const reasons: string[] = []
  const warnings: string[] = []
  const tf15 = tfs.find((t) => t.tf === primaryTf) ?? tfs[0]
  const rsi15 = tf15?.rsi ?? null
  const vol = tf15?.volatility
  if (vol?.regime === "extrema") warnings.push(`Volatilidade extrema (ATR no percentil ${vol.percentile}) — stops curtos são varridos; reduzir tamanho ou esperar.`)
  else if (vol?.regime === "alta") warnings.push(`Volatilidade alta (ATR percentil ${vol.percentile}) — ajustar lote ao ATR, não ao hábito.`)
  if (vol?.regime === "baixa") warnings.push("Volatilidade baixa — movimentos podem não pagar spread; exigir R:R maior.")
  if (rsi15 != null && (rsi15 >= 72 || rsi15 <= 28)) warnings.push(`RSI ${primaryTf} em extremo (${rsi15.toFixed(1)}) — não perseguir; esperar pullback/arrefecimento.`)
  const adx1h = tfs.find((t) => t.tf === "1h")?.adx
  if (adx1h != null && adx1h < 18) warnings.push(`ADX 1h ${adx1h.toFixed(1)} — mercado em range; sinais de tendência valem menos.`)
  const quality = input.quality ?? null
  if (quality && quality.grade !== "A")
    warnings.push(`Qualidade do feed/proxy grau ${quality.grade} (${quality.score}/100)${quality.issues[0] ? `: ${quality.issues[0]}` : ""} Auto-paper só abre com A/B.`)

  let verdict: Verdict
  if (input.mock || input.price == null || tfs.length < 3) {
    verdict = "BLOCKED"
    reasons.unshift(input.mock ? "Sem feed real — veredito bloqueado, dados mock não operam." : `Timeframes insuficientes para confluência (mínimo 3; TF principal ${primaryTf} ${hasPrimary ? "presente" : "em falta"}).`)
  } else if (input.marketOpen === false) {
    verdict = "BLOCKED"
    reasons.unshift("Fora da sessão cash de Nova Iorque (seg–sex 09:30–16:00 ET) — índice parado no último fecho, sem BUY/SELL nem abertura paper.")
  } else if (quality?.grade === "blocked") {
    verdict = "BLOCKED"
    reasons.unshift(`Qualidade do feed/proxy bloqueada (${quality.score}/100): ${quality.issues[0] ?? "dados não fiáveis"} — não operar.`)
  } else if (calendar.blocked) {
    verdict = "BLOCKED"
    reasons.unshift(`Janela de notícia de alto impacto: ${calendar.nextEvent?.title ?? "evento USD"}.`)
  } else if (!calendar.available) {
    verdict = "WAIT"
    reasons.unshift("Calendário económico indisponível — sem BUY/SELL sem confirmar notícias.")
  } else if (score >= BUY_THRESHOLD && aligned >= Math.floor(tfs.length / 2) + 1 && (rsi15 == null || rsi15 < 72)) verdict = "BUY"
  else if (score <= -BUY_THRESHOLD && aligned >= Math.floor(tfs.length / 2) + 1 && (rsi15 == null || rsi15 > 28)) verdict = "SELL"
  else {
    verdict = "WAIT"
    reasons.push(Math.abs(score) >= BUY_THRESHOLD
      ? `Score ${score} mas só ${aligned}/${tfs.length} timeframes alinhados (mínimo ${Math.floor(tfs.length / 2) + 1}, maioria) ou RSI ${primaryTf} em extremo.`
      : `Score ${score} abaixo do limiar ±${BUY_THRESHOLD} — sem confluência suficiente.`)
  }
  reasons.push(`TF principal ${primaryTf} pesa 50% do score; confluência dos restantes: ${tfs.map((t) => `${t.tf}${t.tf === primaryTf ? "★" : ""} ${t.score > 0 ? "+" : ""}${t.score}`).join(" · ")}.`)
  if (calendar.available && calendar.nextEvent && calendar.minutesToNext != null && calendar.minutesToNext >= 0)
    reasons.push(`Próxima notícia USD alto impacto: ${calendar.nextEvent.title} em ${calendar.minutesToNext} min.`)
  if (input.note) reasons.push(input.note)

  // Níveis vêm das velas do proxy (PAXG/BTCUSDT); se o preço spot/ticker
  // diverge do fecho do proxy, translada os níveis pelo offset para o plano
  // não misturar escalas (SL/TP absolutos do proxy com entrada spot).
  const levelOffset = input.price != null && tf15?.price != null ? input.price - tf15.price : 0
  const planLevels = tf15 ? tf15.levels.map((l) => ({ ...l, price: l.price + levelOffset })) : []
  const plan = (verdict === "BUY" || verdict === "SELL") && input.price != null && tf15?.atr
    ? buildPlan(verdict, input.price, tf15.atr, planLevels, tf15.structureDetail, tf15.tf) : null
  if (plan && plan.riskReward1 < 1.5) warnings.push(`R:R do TP1 é ${plan.riskReward1} (<1.5) — plano fraco; a checklist de risco bloqueia.`)

  const session = input.session ?? sessionAt(input.now)
  return {
    symbol: input.symbol, primaryTf, verdict, score, confidence,
    confluence: { aligned, total: tfs.length, label: `${aligned}/${tfs.length} TFs alinhados` },
    timeframes: tfs, components, reasons, warnings, plan,
    session: { name: session.name, note: session.note },
    correlations: (input.correlations ?? []).map((c) => ({ label: c.label, note: c.note, ...correlation(c.a, c.b) })),
    price: input.price, change24hPct: input.change24hPct, mock: input.mock,
    source: input.source, calendar, quality,
    updatedAt: (input.now ?? new Date()).toISOString(),
  }
}

/* ---------------- Backtest walk-forward (paper, com custos) ---------------- */
export interface BacktestTrade {
  at: number; direction: Direction; entry: number; exit: number; r: number
  outcome: "TP" | "SL" | "timeout"; score: number
}
export interface BacktestFold {
  fold: number; from: number | null; to: number | null
  trades: number; wins: number; winRate: number | null
  totalR: number; expectancyR: number | null; maxDrawdownR: number
}
export interface BacktestResult {
  trades: BacktestTrade[]; wins: number; losses: number; winRate: number | null
  totalR: number; expectancyR: number | null; maxDrawdownR: number; bars: number
  /** Folds sequenciais (walk-forward): cada trade usa só velas passadas. */
  folds: BacktestFold[]
  /** Leitura honesta do tamanho da amostra. */
  sample: { trades: number; verdict: string }
  threshold: number
  params: string; disclaimer: string
}

export interface BacktestOptions {
  symbol?: SymbolId
  /** Aplicar spread/slippage simulados (default true se symbol dado). */
  costs?: boolean
  folds?: number
}

const round2 = (n: number) => Math.round(n * 100) / 100
function foldStats(trades: BacktestTrade[]): Omit<BacktestFold, "fold" | "from" | "to"> {
  let equity = 0, peak = 0, maxDd = 0
  for (const t of trades) { equity += t.r; peak = Math.max(peak, equity); maxDd = Math.max(maxDd, peak - equity) }
  const totalR = round2(trades.reduce((sum, t) => sum + t.r, 0))
  const wins = trades.filter((t) => t.r > 0).length
  return {
    trades: trades.length, wins,
    winRate: trades.length ? Math.round((wins / trades.length) * 1000) / 10 : null,
    totalR, expectancyR: trades.length ? round2(totalR / trades.length) : null,
    maxDrawdownR: round2(maxDd),
  }
}

/**
 * Replay walk-forward vela-a-vela: em cada fecho, o score do TF é calculado
 * só com a janela passada (sem lookahead; limiar fixo, sem otimização por
 * fold — não há parâmetros ajustados ao futuro). Entrada só em transição
 * fresca para |score| ≥ limiar (vela anterior ainda não estava além do
 * limiar na mesma direção), na abertura seguinte, com fill adverso de
 * custos simulados; SL 1.2×ATR / TP 1.8R / timeout 48 velas, resolvido
 * por high/low (SL primeiro se ambos na mesma vela = conservador).
 * Resultados divididos em folds sequenciais para ver estabilidade entre
 * regimes, com veredito de amostra. É score de UM TF sobre proxy: não
 * replica confluência multi-TF, calendário, sessão nem gestão BE/parcial
 * do auto-paper — serve para calibrar, não para prometer.
 */
export function backtest(
  cs: Candle[], tf: Timeframe = "15m", threshold = 55, opts: BacktestOptions = {},
): BacktestResult {
  const symbol = opts.symbol ?? "XAUUSD"
  const useCosts = opts.costs ?? true
  const trades: BacktestTrade[] = []
  const WINDOW = 160, TIMEOUT = 48
  let prevScore: number | null = null
  let i = WINDOW
  while (i < cs.length - 1) {
    const window = cs.slice(i - WINDOW + 1, i + 1)
    const a = analyzeTimeframe(tf, window)
    const fresh = Math.abs(a.score) >= threshold
      && (prevScore == null || Math.sign(prevScore) !== Math.sign(a.score) || Math.abs(prevScore) < threshold)
    prevScore = a.score
    if (!fresh || a.atr == null || a.atr <= 0) { i++; continue }
    const direction: Direction = a.score > 0 ? "BUY" : "SELL"
    const dir = direction === "BUY" ? 1 : -1
    const rawEntry = cs[i + 1].o
    const entry = useCosts ? entryFill(symbol, direction, rawEntry) : rawEntry
    const riskDist = 1.2 * a.atr
    const sl = entry - dir * riskDist
    const tp = entry + dir * 1.8 * riskDist
    let rawExit = cs[Math.min(i + TIMEOUT, cs.length - 1)].c
    let outcome: BacktestTrade["outcome"] = "timeout"
    let end = Math.min(i + TIMEOUT, cs.length - 1)
    for (let j = i + 1; j <= Math.min(i + TIMEOUT, cs.length - 1); j++) {
      const hitSl = direction === "BUY" ? cs[j].l <= sl : cs[j].h >= sl
      const hitTp = direction === "BUY" ? cs[j].h >= tp : cs[j].l <= tp
      if (hitSl) { rawExit = sl; outcome = "SL"; end = j; break }
      if (hitTp) { rawExit = tp; outcome = "TP"; end = j; break }
    }
    const exit = useCosts
      ? exitFill(symbol, direction, rawExit, outcome === "TP" ? "limit" : "market")
      : rawExit
    const r = round2(((exit - entry) * dir) / riskDist)
    trades.push({ at: cs[i + 1].t, direction, entry, exit, r, outcome, score: a.score })
    i = end + 1
    prevScore = null // após trade, exige nova transição (não reentra contínuo)
  }
  const stats = foldStats(trades)
  // Folds sequenciais por tempo sobre o período negociável.
  const nFolds = Math.max(1, Math.min(6, opts.folds ?? 4))
  const t0 = cs[WINDOW]?.t ?? cs[0]?.t ?? 0
  const t1 = cs.at(-1)?.t ?? t0
  const folds: BacktestFold[] = Array.from({ length: nFolds }, (_, f) => {
    const from = t0 + ((t1 - t0) * f) / nFolds
    const to = t0 + ((t1 - t0) * (f + 1)) / nFolds
    const inFold = trades.filter((t) => t.at >= from && (f === nFolds - 1 ? t.at <= to : t.at < to))
    return { fold: f + 1, from: Math.round(from), to: Math.round(to), ...foldStats(inFold) }
  })
  const sampleVerdict = trades.length === 0
    ? "Sem trades neste limiar/TF — amostra vazia, nada a concluir."
    : trades.length < 30
      ? `Amostra pequena (${trades.length} trades < 30) — não ajustar limiares com isto; é ruído até haver mais dados.`
      : trades.length < 100
        ? `Amostra limitada (${trades.length} trades) — leitura indicativa; confirmar com mais histórico/paper antes de mexer em limiares.`
        : `Amostra razoável (${trades.length} trades) para este TF/proxy — continua a não ser promessa nem réplica do auto multi-TF.`
  return {
    trades, wins: stats.wins, losses: trades.length - stats.wins,
    winRate: stats.winRate, totalR: stats.totalR, expectancyR: stats.expectancyR,
    maxDrawdownR: stats.maxDrawdownR, bars: cs.length, folds,
    sample: { trades: trades.length, verdict: sampleVerdict },
    threshold,
    params: `Walk-forward ${tf}: transição fresca score ≥ ±${threshold} · SL 1.2×ATR · TP 1.8R · timeout ${TIMEOUT} velas · 1 posição de cada vez · ${useCosts ? `custos simulados (${costModelLabel(symbol)})` : "sem custos"} · ${nFolds} folds sequenciais`,
    disclaimer: "Backtest sobre proxy gratuito, score de um só TF (sem confluência multi-TF, calendário, sessão, BE/parcial/trailing do auto). Custos são pressupostos, não cotação do broker. Passado não garante futuro — calibrar, não prometer.",
  }
}
