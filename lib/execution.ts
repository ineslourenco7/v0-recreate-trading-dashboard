/**
 * Modelo de custos de execução SIMULADO para o paper/backtest.
 *
 * Não é cotação de broker: são pressupostos conservadores e visíveis para o
 * paper não fingir fills perfeitos ao preço médio do feed gratuito.
 * - Spread assumido (ida+volta ≈ spread inteiro): entrada paga meio spread,
 *   saída paga meio spread.
 * - Slippage assumido por fill de mercado (entrada, SL, invalidação,
 *   time-stop, manual). Saídas em TP são limite: pagam meio spread, sem
 *   slippage (hipótese favorável, assinalada).
 * Confirmar spread real no broker antes de qualquer uso real — aqui é só
 * para penalizar o paper de forma honesta e comparável entre TFs.
 */
import type { Direction, SymbolId } from "./cockpit.ts"

export interface CostModel {
  /** Spread assumido em unidades de preço (XAU: $/oz; BTC: $). */
  spread: number
  /** Slippage assumido por fill de mercado, em unidades de preço. */
  slippage: number
}

export const COST_MODEL: Record<SymbolId, CostModel> = {
  // Ouro retail típico 0.25–0.50 $/oz em sessão líquida; usamos 0.35 + 0.10.
  XAUUSD: { spread: 0.35, slippage: 0.1 },
  // BTCUSD CFD retail varia muito (10–50 $); usamos 25 + 10.
  BTCUSD: { spread: 25, slippage: 10 },
  // Índices CFD em sessão cash: US100 spread típico 1–2 pts, US30 2–4 pts.
  // Assumimos o lado conservador (pontos do índice, não $/oz).
  US100: { spread: 2, slippage: 1 },
  US30: { spread: 4, slippage: 2 },
}

/** Custo de distância de um fill de mercado (meio spread + slippage). */
export const marketFillCost = (symbol: SymbolId, model: CostModel = COST_MODEL[symbol]) =>
  model.spread / 2 + model.slippage

/** Custo de distância de um fill limite/TP (só meio spread). */
export const limitFillCost = (symbol: SymbolId, model: CostModel = COST_MODEL[symbol]) =>
  model.spread / 2

/** Custo total ida+volta em distância de preço (mercado→mercado, pior caso). */
export const roundTripCost = (symbol: SymbolId, model: CostModel = COST_MODEL[symbol]) =>
  2 * marketFillCost(symbol, model)

const dirSign = (d: Direction) => (d === "BUY" ? 1 : -1)

/** Preço de entrada simulado: sempre adverso face ao preço do feed. */
export function entryFill(symbol: SymbolId, direction: Direction, price: number, model?: CostModel): number {
  return price + dirSign(direction) * marketFillCost(symbol, model)
}

/**
 * Preço de saída simulado a partir do preço/nível observado.
 * TP (limite) paga só meio spread; restantes saídas são de mercado.
 */
export function exitFill(
  symbol: SymbolId, direction: Direction, price: number,
  kind: "market" | "limit", model?: CostModel,
): number {
  const cost = kind === "limit" ? limitFillCost(symbol, model) : marketFillCost(symbol, model)
  return price - dirSign(direction) * cost
}

/**
 * Custo ida+volta como fração do risco (R). Acima de ~0.2R o stop é tão
 * curto que os custos comem o plano — o auto bloqueia (ver autopaper).
 */
export function costInR(symbol: SymbolId, riskDistance: number, model?: CostModel): number {
  if (!(riskDistance > 0)) return Infinity
  return roundTripCost(symbol, model) / riskDistance
}

export const MAX_COST_R = 0.2

export function costModelLabel(symbol: SymbolId): string {
  const m = COST_MODEL[symbol]
  return `spread assumido ${m.spread} + slippage ${m.slippage}/fill de mercado (simulado, não é cotação do broker)`
}
