/**
 * Estatísticas de resultados paper (só trades fechados contam para
 * winrate/profit factor/drawdown/curva; abertos aparecem na tabela).
 * Funções puras e testadas — sem performance inventada.
 */
import type { PaperTrade, SymbolId } from "./cockpit.ts"
import { rMultiple } from "./autopaper.ts"

export interface TradeStats {
  trades: number
  wins: number
  losses: number
  /** wins / trades fechados (0-100), null sem trades. */
  winRate: number | null
  grossProfit: number
  grossLoss: number
  /** grossProfit / |grossLoss|; null sem losses (ver profitFactorLabel). */
  profitFactor: number | null
  netPnl: number
  totalR: number
  avgR: number | null
  /** Maior queda pico→vale da curva de PnL acumulado (€, ≥0). */
  maxDrawdown: number
  /** Idem em R acumulado. */
  maxDrawdownR: number
  best: number | null
  worst: number | null
}

const round2 = (n: number) => Math.round(n * 100) / 100

export const closedTrades = (trades: PaperTrade[]): PaperTrade[] =>
  trades.filter((t) => t.closedAt && t.pnl != null)
    .sort((a, b) => (a.closedAt ?? "").localeCompare(b.closedAt ?? ""))

export interface EquityPoint {
  at: string
  tradeId: string
  pnl: number
  r: number | null
  cumPnl: number
  cumR: number
}

/** Curva acumulada (PnL € e R) por ordem de fecho. */
export function equityCurve(trades: PaperTrade[]): EquityPoint[] {
  let cumPnl = 0, cumR = 0
  return closedTrades(trades).map((t) => {
    const r = rMultiple(t)
    cumPnl = round2(cumPnl + (t.pnl ?? 0))
    cumR = round2(cumR + (r ?? 0))
    return { at: t.closedAt!, tradeId: t.id, pnl: t.pnl ?? 0, r, cumPnl, cumR }
  })
}

function maxDrawdown(values: number[]): number {
  let peak = 0, dd = 0
  for (const v of values) {
    peak = Math.max(peak, v)
    dd = Math.max(dd, peak - v)
  }
  return round2(dd)
}

export function computeStats(trades: PaperTrade[]): TradeStats {
  const closed = closedTrades(trades)
  const pnls = closed.map((t) => t.pnl ?? 0)
  const wins = pnls.filter((p) => p > 0).length
  const losses = pnls.filter((p) => p < 0).length
  const grossProfit = round2(pnls.filter((p) => p > 0).reduce((s, p) => s + p, 0))
  const grossLoss = round2(pnls.filter((p) => p < 0).reduce((s, p) => s + p, 0))
  const curve = equityCurve(trades)
  const totalR = round2(curve.reduce((s, p) => s + (p.r ?? 0), 0))
  return {
    trades: closed.length, wins, losses,
    winRate: closed.length ? Math.round((wins / closed.length) * 1000) / 10 : null,
    grossProfit, grossLoss,
    profitFactor: grossLoss < 0 ? round2(grossProfit / Math.abs(grossLoss)) : null,
    netPnl: round2(pnls.reduce((s, p) => s + p, 0)),
    totalR,
    avgR: closed.length ? round2(totalR / closed.length) : null,
    maxDrawdown: maxDrawdown(curve.map((p) => p.cumPnl)),
    maxDrawdownR: maxDrawdown(curve.map((p) => p.cumR)),
    best: pnls.length ? Math.max(...pnls) : null,
    worst: pnls.length ? Math.min(...pnls) : null,
  }
}

export function profitFactorLabel(s: TradeStats): string {
  if (s.trades === 0) return "—"
  if (s.profitFactor != null) return s.profitFactor.toFixed(2)
  return s.grossProfit > 0 ? "∞ (sem losses)" : "—"
}

export interface GroupStats { key: string; label: string; stats: TradeStats }

/** Breakdown por timeframe: 1m/5m/15m sempre; outros TF/sem TF se existirem. */
export function statsByTimeframe(trades: PaperTrade[]): GroupStats[] {
  const fixed = ["1m", "5m", "15m"]
  const others = [...new Set(closedTrades(trades).map((t) => t.timeframe ?? "sem TF"))]
    .filter((tf) => !fixed.includes(tf))
  return [...fixed, ...others].map((tf) => ({
    key: tf, label: tf,
    stats: computeStats(trades.filter((t) => (t.timeframe ?? "sem TF") === tf)),
  }))
}

export function statsBySymbol(trades: PaperTrade[]): GroupStats[] {
  return (["XAUUSD", "BTCUSD"] as SymbolId[]).map((symbol) => ({
    key: symbol, label: symbol,
    stats: computeStats(trades.filter((t) => t.symbol === symbol)),
  }))
}

export interface TradeFilter {
  timeframe: string // "all" | "1m" | "5m" | "15m" | outro
  symbol: string // "all" | SymbolId
  state: "all" | "open" | "closed"
}

export function filterTrades(trades: PaperTrade[], f: TradeFilter): PaperTrade[] {
  return trades.filter((t) =>
    (f.timeframe === "all" || (t.timeframe ?? "sem TF") === f.timeframe)
    && (f.symbol === "all" || t.symbol === f.symbol)
    && (f.state === "all" || (f.state === "open" ? !t.closedAt : Boolean(t.closedAt))))
}
