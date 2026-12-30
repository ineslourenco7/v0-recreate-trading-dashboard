/**
 * Qualidade do feed/proxy: mede o que dá para medir no feed gratuito e
 * classifica A (bom) / B (usável com cautela) / C (fraco) / blocked.
 * O auto-paper não abre com C/blocked; a UI mostra o grau e os motivos.
 *
 * Mede: velas por TF (contagem, gaps, duplicados, OHLC inválido, idade da
 * última vela), divergência preço spot/ticker vs último fecho do proxy
 * (PAXG vs ouro spot; BTCUSDT ticker vs fecho) e spread do proxy Binance
 * (bookTicker) quando disponível. Não mede o feed do broker — nunca o
 * substitui.
 */
import type { FeedQuality, SymbolId } from "./cockpit.ts"
import type { Candle } from "./indicators.ts"

export const TF_MINUTES_Q: Record<string, number> = {
  "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240, "1d": 1440,
}

/** Divergência spot↔proxy acima disto (%) bloqueia aberturas auto. */
export const MAX_PROXY_DIVERGENCE_PCT: Record<SymbolId, number> = {
  XAUUSD: 0.35, // PAXG pode divergir alguns $ do spot; >0.35% já é muito
  BTCUSD: 0.2,
  // Índices: preço e velas da mesma fonte (Yahoo cash); divergência é
  // movimento desde o fecho 15m — 0.35% já é movimento forte em 15m.
  US100: 0.35,
  US30: 0.35,
}

export interface FeedQualityInput {
  symbol: SymbolId
  price: number | null
  candlesByTf: Partial<Record<string, Candle[]>>
  /** Spread do proxy em bps (bookTicker Binance), null = desconhecido. */
  proxySpreadBps?: number | null
  nowMs?: number
  /**
   * Mercado de sessão (índices cash NY): fechado ⇒ gaps overnight/fim de
   * semana e velas paradas no último fecho são esperados e NÃO penalizam
   * (o veredito/auto bloqueiam por sessão). Aberto ⇒ atraso penaliza como
   * nos outros símbolos (feriado/early-close cai aqui e bloqueia).
   * Default true (XAU/BTC 24/7 ou quase).
   */
  marketOpen?: boolean
}

export function assessFeedQuality(input: FeedQualityInput): FeedQuality {
  const nowMs = input.nowMs ?? Date.now()
  const issues: string[] = []
  let score = 100
  const penalize = (pts: number, issue: string) => { score -= pts; issues.push(issue) }

  if (input.price == null || !Number.isFinite(input.price) || input.price <= 0) {
    return {
      grade: "blocked", score: 0, issues: ["Sem preço válido do feed."],
      proxyDivergencePct: null, proxySpreadBps: input.proxySpreadBps ?? null,
      staleMinutes: null, checkedAt: new Date(nowMs).toISOString(),
    }
  }

  const tfs = Object.keys(TF_MINUTES_Q)
  let usableTfs = 0
  let worstStaleMin: number | null = null
  for (const tf of tfs) {
    const cs = input.candlesByTf[tf] ?? []
    if (cs.length >= 55) usableTfs++
    if (cs.length === 0) { penalize(12, `Sem velas ${tf}.`); continue }
    if (cs.length < 55) penalize(8, `Poucas velas ${tf} (${cs.length} < 55).`)
    const tfMs = TF_MINUTES_Q[tf] * 60_000
    let gaps = 0, dupes = 0, invalid = 0
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i]
      if (![c.o, c.h, c.l, c.c].every((v) => Number.isFinite(v) && v > 0)
        || c.h < Math.max(c.o, c.c) || c.l > Math.min(c.o, c.c) || c.h < c.l) invalid++
      if (i > 0) {
        const dt = c.t - cs[i - 1].t
        if (dt === 0) dupes++
        else if (dt > tfMs * 1.5) gaps++
        else if (dt < 0) invalid++
      }
    }
    if (invalid > 0) penalize(Math.min(25, invalid * 5), `${invalid} vela(s) ${tf} com OHLC inválido/fora de ordem.`)
    if (dupes > 0) penalize(Math.min(10, dupes * 2), `${dupes} timestamp(s) duplicado(s) em ${tf}.`)
    // Gaps são normais em fim de semana/feriado no ouro e TODAS as noites
    // nos índices cash (sessão 09:30–16:00 ET); penaliza pouco, mas
    // muitos gaps num feed 24/7 = proxy com buracos.
    const sessionBound = input.marketOpen !== undefined
    if (!sessionBound && gaps > 3) penalize(Math.min(10, gaps), `${gaps} gaps de velas em ${tf}.`)
    const lastCloseAt = cs.at(-1)!.t + tfMs
    const staleMin = (nowMs - lastCloseAt) / 60_000
    // TFs do auto (1/5/15m) têm de estar frescos; TF maior pode estar a meio.
    if (["1m", "5m", "15m"].includes(tf)) {
      worstStaleMin = Math.max(worstStaleMin ?? 0, staleMin)
      // Mercado de sessão fechado: velas paradas são o esperado (sem
      // penalização; sessão bloqueia no veredito/auto). Aberto e atrasado
      // = feed partido/feriado ⇒ penaliza e bloqueia aberturas.
      if (input.marketOpen !== false && staleMin > TF_MINUTES_Q[tf] * 2 + 2)
        penalize(30, `Velas ${tf} atrasadas ${Math.round(staleMin)} min.`)
    }
  }
  if (usableTfs < 3) penalize(40, `Só ${usableTfs} TFs utilizáveis (mínimo 3 para confluência).`)

  // Divergência spot/ticker vs fecho do proxy (15m, senão 1m).
  const ref = (input.candlesByTf["15m"]?.at(-1) ?? input.candlesByTf["1m"]?.at(-1))?.c ?? null
  const divergencePct = ref && ref > 0
    ? Math.round(Math.abs(input.price - ref) / ref * 100 * 1000) / 1000 : null
  const maxDiv = MAX_PROXY_DIVERGENCE_PCT[input.symbol]
  if (divergencePct == null) penalize(10, "Sem fecho do proxy para comparar com o preço.")
  else if (divergencePct > maxDiv * 2)
    penalize(45, `Divergência spot↔proxy ${divergencePct.toFixed(3)}% > ${maxDiv * 2}% — proxy não serve para níveis/timing.`)
  else if (divergencePct > maxDiv)
    penalize(25, `Divergência spot↔proxy ${divergencePct.toFixed(3)}% > ${maxDiv}% — níveis transladados pelo offset, cautela.`)
  else if (divergencePct > maxDiv / 2)
    penalize(12, `Divergência spot↔proxy ${divergencePct.toFixed(3)}% (limite ${maxDiv}%).`)

  const spreadBps = input.proxySpreadBps ?? null
  if (spreadBps == null) penalize(5, "Spread do proxy desconhecido (sem bid/ask na fonte gratuita).")
  else if (spreadBps > 25) penalize(20, `Spread do proxy largo: ${spreadBps.toFixed(1)} bps.`)
  else if (spreadBps > 10) penalize(8, `Spread do proxy ${spreadBps.toFixed(1)} bps.`)

  if (input.marketOpen === false)
    issues.push("Mercado cash NY fechado — velas paradas no último fecho (esperado; não operar).")
  score = Math.max(0, Math.min(100, score))
  const grade = score >= 85 ? "A" : score >= 65 ? "B" : score >= 40 ? "C" : "blocked"
  return {
    grade, score, issues,
    proxyDivergencePct: divergencePct, proxySpreadBps: spreadBps,
    staleMinutes: worstStaleMin == null ? null : Math.round(worstStaleMin * 10) / 10,
    checkedAt: new Date(nowMs).toISOString(),
  }
}

/** Grau mínimo para o auto abrir (A/B). C/blocked nunca abre. */
export const feedQualityOkForAuto = (q: FeedQuality | null | undefined): boolean =>
  Boolean(q && (q.grade === "A" || q.grade === "B"))
