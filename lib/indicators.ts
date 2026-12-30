/** Indicadores técnicos puros (sem dependências). Séries alinhadas ao input; null = aquecimento insuficiente. */
export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number }

export const closes = (cs: Candle[]) => cs.map((c) => c.c)
export const last = <T,>(a: (T | null)[]): T | null => { for (let i = a.length - 1; i >= 0; i--) if (a[i] != null) return a[i]; return null }
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
export { clamp }

export function emaSeries(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = values.map(() => null)
  if (values.length < period) return out
  const k = 2 / (period + 1)
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period
  out[period - 1] = prev
  for (let i = period; i < values.length; i++) { prev = values[i] * k + prev * (1 - k); out[i] = prev }
  return out
}

export function smaSeries(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = values.map(() => null)
  let sum = 0
  for (let i = 0; i < values.length; i++) {
    sum += values[i]; if (i >= period) sum -= values[i - period]
    if (i >= period - 1) out[i] = sum / period
  }
  return out
}

/** RSI de Wilder. */
export function rsiSeries(values: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = values.map(() => null)
  if (values.length <= period) return out
  let gain = 0, loss = 0
  for (let i = 1; i <= period; i++) { const d = values[i] - values[i - 1]; if (d > 0) gain += d; else loss -= d }
  gain /= period; loss /= period
  out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss)
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1]
    gain = (gain * (period - 1) + Math.max(d, 0)) / period
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss)
  }
  return out
}

export interface Macd { macd: (number | null)[]; signal: (number | null)[]; hist: (number | null)[] }
export function macdSeries(values: number[], fast = 12, slow = 26, sig = 9): Macd {
  const ef = emaSeries(values, fast), es = emaSeries(values, slow)
  const macd = values.map((_, i) => (ef[i] != null && es[i] != null ? (ef[i] as number) - (es[i] as number) : null))
  const compact = macd.filter((v): v is number => v != null)
  const sigCompact = emaSeries(compact, sig)
  const signal: (number | null)[] = values.map(() => null)
  const hist: (number | null)[] = values.map(() => null)
  let j = 0
  for (let i = 0; i < values.length; i++) {
    if (macd[i] == null) continue
    signal[i] = sigCompact[j]
    if (signal[i] != null) hist[i] = (macd[i] as number) - (signal[i] as number)
    j++
  }
  return { macd, signal, hist }
}

export function trueRanges(cs: Candle[]): number[] {
  return cs.map((c, i) => i === 0 ? c.h - c.l : Math.max(c.h - c.l, Math.abs(c.h - cs[i - 1].c), Math.abs(c.l - cs[i - 1].c)))
}

/** ATR de Wilder. */
export function atrSeries(cs: Candle[], period = 14): (number | null)[] {
  const tr = trueRanges(cs)
  const out: (number | null)[] = cs.map(() => null)
  if (cs.length <= period) return out
  let prev = tr.slice(1, period + 1).reduce((a, b) => a + b, 0) / period
  out[period] = prev
  for (let i = period + 1; i < cs.length; i++) { prev = (prev * (period - 1) + tr[i]) / period; out[i] = prev }
  return out
}

export interface Adx { adx: (number | null)[]; plusDi: (number | null)[]; minusDi: (number | null)[] }
/** ADX/+DI/−DI de Wilder. */
export function adxSeries(cs: Candle[], period = 14): Adx {
  const n = cs.length
  const adx: (number | null)[] = cs.map(() => null), plusDi: (number | null)[] = cs.map(() => null), minusDi: (number | null)[] = cs.map(() => null)
  if (n < period * 2) return { adx, plusDi, minusDi }
  const tr = trueRanges(cs)
  let sTr = 0, sP = 0, sM = 0
  const dx: (number | null)[] = cs.map(() => null)
  for (let i = 1; i < n; i++) {
    const up = cs[i].h - cs[i - 1].h, down = cs[i - 1].l - cs[i].l
    const pDm = up > down && up > 0 ? up : 0
    const mDm = down > up && down > 0 ? down : 0
    if (i <= period) { sTr += tr[i]; sP += pDm; sM += mDm }
    else { sTr = sTr - sTr / period + tr[i]; sP = sP - sP / period + pDm; sM = sM - sM / period + mDm }
    if (i >= period && sTr > 0) {
      const p = (100 * sP) / sTr, m = (100 * sM) / sTr
      plusDi[i] = p; minusDi[i] = m
      dx[i] = p + m === 0 ? 0 : (100 * Math.abs(p - m)) / (p + m)
    }
  }
  const dxVals = dx.filter((v): v is number => v != null)
  if (dxVals.length >= period) {
    let prev = dxVals.slice(0, period).reduce((a, b) => a + b, 0) / period
    let seen = 0
    for (let i = 0; i < n; i++) {
      if (dx[i] == null) continue
      seen++
      if (seen === period) adx[i] = prev
      else if (seen > period) { prev = (prev * (period - 1) + (dx[i] as number)) / period; adx[i] = prev }
    }
  }
  return { adx, plusDi, minusDi }
}

export interface Bollinger { mid: (number | null)[]; upper: (number | null)[]; lower: (number | null)[]; pctB: (number | null)[]; bandwidth: (number | null)[] }
export function bollingerSeries(values: number[], period = 20, mult = 2): Bollinger {
  const mid = smaSeries(values, period)
  const upper: (number | null)[] = values.map(() => null), lower: (number | null)[] = values.map(() => null)
  const pctB: (number | null)[] = values.map(() => null), bandwidth: (number | null)[] = values.map(() => null)
  for (let i = period - 1; i < values.length; i++) {
    const slice = values.slice(i - period + 1, i + 1)
    const m = mid[i] as number
    const sd = Math.sqrt(slice.reduce((s, v) => s + (v - m) ** 2, 0) / period)
    upper[i] = m + mult * sd; lower[i] = m - mult * sd
    pctB[i] = sd === 0 ? 0.5 : (values[i] - (lower[i] as number)) / ((upper[i] as number) - (lower[i] as number))
    bandwidth[i] = m === 0 ? null : (((upper[i] as number) - (lower[i] as number)) / m) * 100
  }
  return { mid, upper, lower, pctB, bandwidth }
}

/** VWAP ancorado ao início da série (sessão = janela carregada; rotulado na UI). */
export function vwapSeries(cs: Candle[]): (number | null)[] {
  let pv = 0, vol = 0
  return cs.map((c) => {
    const tp = (c.h + c.l + c.c) / 3
    pv += tp * c.v; vol += c.v
    return vol > 0 ? pv / vol : null
  })
}

export interface Swing { i: number; t: number; price: number; kind: "high" | "low" }
export function swings(cs: Candle[], look = 2): Swing[] {
  const out: Swing[] = []
  for (let i = look; i < cs.length - look; i++) {
    const win = cs.slice(i - look, i + look + 1)
    if (cs[i].h === Math.max(...win.map((c) => c.h))) out.push({ i, t: cs[i].t, price: cs[i].h, kind: "high" })
    if (cs[i].l === Math.min(...win.map((c) => c.l))) out.push({ i, t: cs[i].t, price: cs[i].l, kind: "low" })
  }
  return out
}

export type Structure = "HH/HL" | "LH/LL" | "misto" | "insuficiente"
export function marketStructure(cs: Candle[]): { structure: Structure; bias: number; lastHigh: number | null; lastLow: number | null; detail: string } {
  const sw = swings(cs)
  const highs = sw.filter((s) => s.kind === "high"), lows = sw.filter((s) => s.kind === "low")
  if (highs.length < 2 || lows.length < 2)
    return { structure: "insuficiente", bias: 0, lastHigh: highs.at(-1)?.price ?? null, lastLow: lows.at(-1)?.price ?? null, detail: "Swings insuficientes" }
  const hh = highs.at(-1)!.price > highs.at(-2)!.price
  const hl = lows.at(-1)!.price > lows.at(-2)!.price
  const lh = highs.at(-1)!.price < highs.at(-2)!.price
  const ll = lows.at(-1)!.price < lows.at(-2)!.price
  const structure: Structure = hh && hl ? "HH/HL" : lh && ll ? "LH/LL" : "misto"
  const bias = structure === "HH/HL" ? 1 : structure === "LH/LL" ? -1 : (hh || hl ? 0.4 : 0) - (lh || ll ? 0.4 : 0)
  return {
    structure, bias, lastHigh: highs.at(-1)!.price, lastLow: lows.at(-1)!.price,
    detail: `${hh ? "HH" : lh ? "LH" : "topo igual"} + ${hl ? "HL" : ll ? "LL" : "fundo igual"}`,
  }
}

export interface Level { price: number; touches: number; kind: "support" | "resistance"; distancePct: number }
/** Suporte/resistência por agrupamento de swings (tolerância relativa ao ATR/preço). */
export function supportResistance(cs: Candle[], price: number, tolPct = 0.15): Level[] {
  const pts = swings(cs).map((s) => s.price).sort((a, b) => a - b)
  const clusters: { price: number; touches: number }[] = []
  for (const p of pts) {
    const hit = clusters.find((c) => Math.abs(c.price - p) / price * 100 <= tolPct)
    if (hit) { hit.price = (hit.price * hit.touches + p) / (hit.touches + 1); hit.touches++ }
    else clusters.push({ price: p, touches: 1 })
  }
  return clusters
    .map((c) => ({ price: c.price, touches: c.touches, kind: (c.price <= price ? "support" : "resistance") as Level["kind"], distancePct: ((c.price - price) / price) * 100 }))
    .sort((a, b) => Math.abs(a.distancePct) - Math.abs(b.distancePct))
    .slice(0, 6)
}

export interface Sweep { kind: "buy-side" | "sell-side"; level: number; at: number; detail: string }
/** Sweep: pavio além de swing antigo (>=5 velas, sem fecho além dele = liquidez em repouso)
 *  com fecho de volta para dentro. Evita contar cada novo máximo de uma tendência como sweep. */
export function liquiditySweeps(cs: Candle[], lookback = 60): Sweep[] {
  const out: Sweep[] = []
  const sw = swings(cs)
  const atr = last(atrSeries(cs)) ?? 0
  const start = Math.max(15, cs.length - lookback)
  for (let i = start; i < cs.length; i++) {
    const hiSw = sw.filter((x) => x.kind === "high" && x.i <= i - 5 && x.i >= i - 45)
      .sort((a, b) => b.price - a.price)[0]
    const loSw = sw.filter((x) => x.kind === "low" && x.i <= i - 5 && x.i >= i - 45)
      .sort((a, b) => a.price - b.price)[0]
    if (hiSw && cs[i].h > hiSw.price + 0.05 * atr && cs[i].c < hiSw.price
      && cs.slice(hiSw.i + 1, i).every((c) => c.c <= hiSw.price))
      out.push({ kind: "buy-side", level: hiSw.price, at: cs[i].t, detail: "Pavio acima de topo anterior e fecho abaixo — liquidez de compras tomada e rejeitada" })
    if (loSw && cs[i].l < loSw.price - 0.05 * atr && cs[i].c > loSw.price
      && cs.slice(loSw.i + 1, i).every((c) => c.c >= loSw.price))
      out.push({ kind: "sell-side", level: loSw.price, at: cs[i].t, detail: "Pavio abaixo de fundo anterior e fecho acima — liquidez de vendas tomada e rejeitada" })
  }
  return out.slice(-4)
}

export type SessionName =
  | "Ásia" | "Londres" | "Nova Iorque" | "sobreposição Londres/NY" | "fora de sessão"
  | "Nova Iorque (cash)" | "fora da sessão cash NY"
export function sessionAt(date = new Date()): { name: SessionName; utcHour: number; note: string } {
  const h = date.getUTCHours() + date.getUTCMinutes() / 60
  // Janelas UTC aproximadas (sem ajuste DST fino): Ásia 0–8, Londres 8–16:30, NY 13:30–21
  if (h >= 13.5 && h < 16.5) return { name: "sobreposição Londres/NY", utcHour: h, note: "Maior liquidez típica; movimentos mais limpos, mas notícias USD pesam." }
  if (h >= 8 && h < 13.5) return { name: "Londres", utcHour: h, note: "Sessão europeia ativa." }
  if (h >= 16.5 && h < 21) return { name: "Nova Iorque", utcHour: h, note: "Sessão americana ativa." }
  if (h < 8) return { name: "Ásia", utcHour: h, note: "Liquidez tipicamente menor; ranges mais frequentes em ouro." }
  return { name: "fora de sessão", utcHour: h, note: "Baixa liquidez típica — spreads/slippage podem piorar no broker." }
}

/**
 * Sessão cash de Nova Iorque (US100/US30): seg–sex 09:30–16:00
 * America/New_York, com DST real via Intl (não janela UTC fixa).
 * Feriados/early-close não estão modelados: nesses dias o feed cash
 * fica parado e a qualidade (velas atrasadas) bloqueia aberturas.
 */
export function nyCashSessionAt(date = new Date()): {
  name: SessionName; open: boolean; note: string; nyTime: string
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", weekday: "short",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ""
  const weekday = get("weekday")
  const minutes = Number(get("hour")) * 60 + Number(get("minute"))
  const nyTime = `${get("hour")}:${get("minute")} NY`
  const open = !["Sat", "Sun"].includes(weekday) && minutes >= 570 && minutes < 960
  return open
    ? {
        name: "Nova Iorque (cash)", open, nyTime,
        note: `Sessão cash NY aberta (${nyTime}; 09:30–16:00 ET) — índice cash a negociar; notícias USD pesam.`,
      }
    : {
        name: "fora da sessão cash NY", open, nyTime,
        note: `Fora da sessão cash NY (${nyTime}; seg–sex 09:30–16:00 ET) — índice cash parado no último fecho, não operar.`,
      }
}

export function volatilityRegime(cs: Candle[]): { atrPct: number | null; percentile: number | null; regime: "baixa" | "normal" | "alta" | "extrema" | "insuficiente" } {
  const atr = atrSeries(cs)
  const pcts = atr.map((a, i) => (a != null && cs[i].c > 0 ? (a / cs[i].c) * 100 : null)).filter((v): v is number => v != null)
  if (pcts.length < 20) return { atrPct: pcts.at(-1) ?? null, percentile: null, regime: "insuficiente" }
  const cur = pcts.at(-1)!
  const percentile = Math.round((pcts.filter((v) => v <= cur).length / pcts.length) * 100)
  return { atrPct: cur, percentile, regime: percentile >= 90 ? "extrema" : percentile >= 70 ? "alta" : percentile <= 25 ? "baixa" : "normal" }
}

/**
 * Correlação de Pearson sobre retornos log alinhados por bucket de hora:
 * velas cash NY começam às :30 e as Binance às :00 — alinhar por timestamp
 * exato dava n≈0 nos índices. Bucket = hora UTC da abertura da vela.
 */
export function correlation(a: Candle[], b: Candle[]): { value: number | null; n: number } {
  const align = (key: (t: number) => number) => {
    const bm = new Map(b.map((c) => [key(c.t), c.c]))
    const seen = new Set<number>()
    return a.filter((c) => {
      const k = key(c.t)
      if (!bm.has(k) || seen.has(k)) return false
      seen.add(k); return true
    }).map((c) => [c.c, bm.get(key(c.t))!] as const)
  }
  const exact = align((t) => t)
  const pairs = exact.length >= 21 ? exact : align((t) => Math.floor(t / 3600_000))
  if (pairs.length < 21) return { value: null, n: pairs.length }
  const ra: number[] = [], rb: number[] = []
  for (let i = 1; i < pairs.length; i++) { ra.push(Math.log(pairs[i][0] / pairs[i - 1][0])); rb.push(Math.log(pairs[i][1] / pairs[i - 1][1])) }
  const ma = ra.reduce((s, v) => s + v, 0) / ra.length, mb = rb.reduce((s, v) => s + v, 0) / rb.length
  let cov = 0, va = 0, vb = 0
  for (let i = 0; i < ra.length; i++) { cov += (ra[i] - ma) * (rb[i] - mb); va += (ra[i] - ma) ** 2; vb += (rb[i] - mb) ** 2 }
  return { value: va === 0 || vb === 0 ? null : cov / Math.sqrt(va * vb), n: ra.length }
}
