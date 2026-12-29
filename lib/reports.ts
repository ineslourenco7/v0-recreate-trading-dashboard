/**
 * Relatórios Diário / Semanal / Registo completo do auto-paper.
 * Funções puras e testadas — sem performance inventada.
 *
 * Normalização banca 1000 €: todo o PnL dos relatórios é expresso como se
 * a banca fosse 1000 €. Trades novos registam `bankEur` (banca à entrada)
 * e o PnL escala por 1000/bankEur. Trades antigos sem `bankEur` foram
 * dimensionados na escala antiga de 10000 € ⇒ dividem por 10 e ficam
 * assinalados como legado (nunca escondido: registo mostra bruto+normalizado).
 * O R não muda com a escala. Dias/semanas em Europe/Lisbon (semana ISO,
 * segunda a domingo), pelo momento do fecho.
 */
import type { PaperTrade } from "./cockpit.ts"
import { closeReasonLabel, rMultiple } from "./autopaper.ts"
import {
  computeStats, statsBySymbol, statsByTimeframe,
  type GroupStats, type TradeStats,
} from "./results.ts"

export const REPORT_BANK_EUR = 1000
/** Escala dos trades antigos (sem bankEur registado). */
export const LEGACY_BANK_EUR = 10000
export const REPORT_TIMEZONE = "Europe/Lisbon"

const round2 = (n: number) => Math.round(n * 100) / 100

/** Banca de referência do trade; antigos assumem 10000 (assinalado). */
export const tradeBankEur = (t: PaperTrade): number =>
  t.bankEur && t.bankEur > 0 ? t.bankEur : LEGACY_BANK_EUR
/** Trade antigo sem banca registada ⇒ escala 10000 assumida (÷10). */
export const isLegacyScale = (t: PaperTrade): boolean => !(t.bankEur && t.bankEur > 0)
/** Fator para exprimir valores € do trade na banca de 1000 €. */
export const normalizeFactor = (t: PaperTrade): number => REPORT_BANK_EUR / tradeBankEur(t)
export const normalizedEur = (t: PaperTrade, eur: number | null | undefined): number | null =>
  eur == null ? null : round2(eur * normalizeFactor(t))
export const normalizedPnl = (t: PaperTrade): number | null => normalizedEur(t, t.pnl)

/** Cópia do trade com valores € normalizados (R intacto) p/ stats/curvas. */
export function normalizedTrade(t: PaperTrade): PaperTrade {
  const f = normalizeFactor(t)
  if (f === 1) return t
  const scale = (n: number | null | undefined) => (n == null ? n : round2(n * f))
  return {
    ...t,
    pnl: scale(t.pnl),
    riskAmount: t.riskAmount == null ? t.riskAmount : round2(t.riskAmount * f),
    realizedPnl: t.realizedPnl == null ? t.realizedPnl : round2(t.realizedPnl * f),
    costsEur: t.costsEur == null ? t.costsEur : round2(t.costsEur * f),
  }
}
export const normalizedTrades = (trades: PaperTrade[]): PaperTrade[] => trades.map(normalizedTrade)

/* ---------------- Dias/semanas Europe/Lisbon ---------------- */
const dayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: REPORT_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
})
/** Dia civil Europe/Lisbon (YYYY-MM-DD) de um instante ISO. */
export function lisbonDay(iso: string): string {
  return dayFmt.format(new Date(iso))
}
export const todayLisbon = (now = new Date()): string => dayFmt.format(now)

const DAY_MS = 86_400_000
const ymdToUtc = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`)
const utcToYmd = (ms: number) => new Date(ms).toISOString().slice(0, 10)
export const addDays = (ymd: string, days: number) => utcToYmd(ymdToUtc(ymd) + days * DAY_MS)

/** Segunda-feira (YYYY-MM-DD) da semana ISO que contém o dia dado. */
export function weekStartOf(day: string): string {
  const dow = new Date(ymdToUtc(day)).getUTCDay() // 0=dom … 6=sáb
  return addDays(day, -((dow + 6) % 7))
}
export const weekEndOf = (weekStart: string) => addDays(weekStart, 6)

/* ---------------- Relatórios por período ---------------- */
export interface PeriodReport {
  /** Dia YYYY-MM-DD ou segunda-feira da semana. */
  key: string
  label: string
  fromDay: string
  toDay: string
  /** Trades fechados no período (valores já normalizados banca 1000). */
  closed: PaperTrade[]
  /** Trades abertos no período (ainda abertos ou não). */
  opened: PaperTrade[]
  stats: TradeStats
  bySymbol: GroupStats[]
  byTimeframe: GroupStats[]
  /** PnL normalizado do período em % da banca de 1000 €. */
  returnPct: number
  /** Banca normalizada no fim do período: 1000 + acumulado até ao fim. */
  bankAfter: number
  legacyClosed: number
}

function buildPeriods(
  trades: PaperTrade[],
  periodOfDay: (day: string) => string,
  labelOf: (key: string) => string,
  spanOf: (key: string) => { fromDay: string; toDay: string },
  includeKey: string,
): PeriodReport[] {
  const norm = normalizedTrades(trades)
  const keys = new Set<string>([includeKey])
  for (const t of norm) {
    keys.add(periodOfDay(lisbonDay(t.openedAt)))
    if (t.closedAt) keys.add(periodOfDay(lisbonDay(t.closedAt)))
  }
  // Acumulado normalizado por dia de fecho, para a banca no fim de cada período.
  const cumByDay = new Map<string, number>()
  let cum = 0
  const closedSorted = norm.filter((t) => t.closedAt && t.pnl != null)
    .sort((a, b) => (a.closedAt ?? "").localeCompare(b.closedAt ?? ""))
  for (const t of closedSorted) {
    cum = round2(cum + (t.pnl ?? 0))
    cumByDay.set(lisbonDay(t.closedAt!), cum)
  }
  const cumUntil = (day: string) => {
    let v = 0
    for (const [d, c] of cumByDay) if (d <= day) v = c
    return v
  }
  return [...keys].sort().reverse().map((key) => {
    const { fromDay, toDay } = spanOf(key)
    const inSpan = (iso: string) => {
      const d = lisbonDay(iso)
      return d >= fromDay && d <= toDay
    }
    const closed = norm.filter((t) => t.closedAt && t.pnl != null && inSpan(t.closedAt))
      .sort((a, b) => (a.closedAt ?? "").localeCompare(b.closedAt ?? ""))
    const opened = norm.filter((t) => inSpan(t.openedAt))
      .sort((a, b) => a.openedAt.localeCompare(b.openedAt))
    const stats = computeStats(closed)
    return {
      key, label: labelOf(key), fromDay, toDay, closed, opened, stats,
      bySymbol: statsBySymbol(closed),
      byTimeframe: statsByTimeframe(closed),
      returnPct: round2((stats.netPnl / REPORT_BANK_EUR) * 100),
      bankAfter: round2(REPORT_BANK_EUR + cumUntil(toDay)),
      legacyClosed: closed.filter(isLegacyScale).length,
    }
  })
}

/** Relatórios diários (mais recente primeiro), incluindo hoje mesmo vazio. */
export function dailyReports(trades: PaperTrade[], now = new Date()): PeriodReport[] {
  return buildPeriods(trades, (d) => d, (d) => d, (d) => ({ fromDay: d, toDay: d }), todayLisbon(now))
}

/** Balanços semanais ISO seg–dom (mais recente primeiro), incl. semana atual. */
export function weeklyReports(trades: PaperTrade[], now = new Date()): PeriodReport[] {
  return buildPeriods(
    trades, weekStartOf,
    (monday) => `${monday} → ${weekEndOf(monday)}`,
    (monday) => ({ fromDay: monday, toDay: weekEndOf(monday) }),
    weekStartOf(todayLisbon(now)),
  )
}

/* ---------------- Registo de decisões/gates ---------------- */
export type DecisionKind = "opened" | "closed" | "partial" | "breakeven" | "trailing" | "paused" | "gate"
export interface DecisionEntry {
  at: string
  kind: DecisionKind
  /** Símbolo+TF quando aplicável (ex.: "XAUUSD 15m"). */
  slot?: string
  text: string
}
export const MAX_DECISIONS = 500

/** Categoria estável de um motivo de gate (sem números que mudam a cada poll). */
export const decisionCategory = (text: string): string =>
  text.replace(/[+-]?\d+(?:[.,]\d+)?/g, "#").replace(/\s+/g, " ").trim()

/** "XAUUSD 15m: À espera: score …" ⇒ entrada de gate desse slot. */
export function gateDecision(reason: string, at: string): DecisionEntry {
  const m = reason.match(/^(\S+ \S+):\s*(.*)$/)
  return m
    ? { at, kind: "gate", slot: m[1], text: m[2] }
    : { at, kind: "gate", text: reason }
}

/**
 * Junta decisões novas ao registo (mais recentes primeiro, cap 500):
 * eventos repetidos (mesmo instante+texto) não duplicam; gates só entram
 * quando a categoria muda para esse slot — senão o log enchia a cada poll
 * de 30s com o mesmo «à espera» e números ligeiramente diferentes.
 */
export function mergeDecisions(
  existing: DecisionEntry[], incoming: DecisionEntry[], cap = MAX_DECISIONS,
): DecisionEntry[] {
  const out = [...existing]
  let added = false
  for (const entry of incoming) {
    if (entry.kind === "gate") {
      const lastForSlot = out.find((e) => e.kind === "gate" && e.slot === entry.slot)
      if (lastForSlot && decisionCategory(lastForSlot.text) === decisionCategory(entry.text)) continue
    } else if (out.some((e) => e.at === entry.at && e.text === entry.text)) {
      continue
    }
    out.unshift(entry)
    added = true
  }
  // Sem novidades devolve a mesma referência (evita re-render/persist a cada poll).
  return added || out.length > cap ? out.slice(0, cap) : existing
}

/** Resumo de gates de um trade para o registo (honesto nos antigos). */
export function tradeDecisionSummary(t: PaperTrade): string {
  if (t.gateSummary) return t.gateSummary
  const parts: string[] = []
  if (t.score != null) parts.push(`score ${t.score > 0 ? "+" : ""}${t.score}`)
  if (t.confidence != null) parts.push(`confiança ${t.confidence}`)
  if (t.invalidation) parts.push(`invalidação: ${t.invalidation}`)
  return parts.length
    ? `${t.auto ? "AUTO" : "manual"} · ${parts.join(" · ")} (gates completos não registados neste trade)`
    : "Sem registo de gates (trade antigo/manual anterior ao registo de decisões)."
}

/* ---------------- Export CSV / Markdown ---------------- */
const csvCell = (v: string | number | null | undefined) => {
  const s = v == null ? "" : String(v)
  return /[";\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
}
const num2 = (n: number | null | undefined) => (n == null ? "" : n.toFixed(2))

/** Registo completo em CSV (separador ;, abre no Excel pt-PT). */
export function buildTradesCsv(trades: PaperTrade[], notes: Record<string, string> = {}): string {
  const header = [
    "abertura", "fecho", "dia_lisboa_fecho", "semana_inicio", "simbolo", "tf", "origem",
    "direcao", "lote_inicial", "lote_restante", "entrada", "sl_inicial", "sl_final",
    "tp1_tp2", "saida", "banca_entrada_eur", "escala_legado_10000_div10",
    "pnl_bruto_eur", "pnl_normalizado_banca1000_eur", "risco_normalizado_eur", "r",
    "custos_simulados_normalizados_eur", "parcial_realizado_normalizado_eur",
    "score_entrada", "confianca_entrada", "motivo_fecho", "decisao_gates", "nota",
  ]
  const rows = [...trades]
    .sort((a, b) => a.openedAt.localeCompare(b.openedAt))
    .map((t) => [
      t.openedAt, t.closedAt ?? "",
      t.closedAt ? lisbonDay(t.closedAt) : "",
      t.closedAt ? weekStartOf(lisbonDay(t.closedAt)) : "",
      t.symbol, t.timeframe ?? "", t.auto ? "AUTO" : "manual", t.direction,
      t.originalLot ?? t.lot, t.lot, t.entry, t.initialStopLoss ?? t.stopLoss, t.stopLoss,
      [t.takeProfit ?? "", t.takeProfit2 ?? ""].join("/"), t.exit ?? "",
      tradeBankEur(t), isLegacyScale(t) ? "sim" : "nao",
      num2(t.pnl), num2(normalizedPnl(t)),
      num2(normalizedEur(t, t.riskAmount)), num2(rMultiple(t)),
      num2(normalizedEur(t, t.costsEur)), num2(normalizedEur(t, t.realizedPnl)),
      t.score ?? "", t.confidence ?? "",
      t.closedAt ? closeReasonLabel(t.closeReason) : "aberta",
      tradeDecisionSummary(t), notes[t.id] ?? "",
    ])
  return [header, ...rows].map((r) => r.map(csvCell).join(";")).join("\n") + "\n"
}

const signed2 = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(2)}`
const pfLabel = (s: TradeStats) =>
  s.trades === 0 ? "—" : s.profitFactor != null ? s.profitFactor.toFixed(2)
    : s.grossProfit > 0 ? "∞ (sem losses)" : "—"
const wrLabel = (s: TradeStats) => (s.winRate == null ? "—" : `${s.winRate.toFixed(1)}%`)

function periodTable(title: string, periods: PeriodReport[], firstCol: string): string[] {
  const lines = [`## ${title}`, "",
    `| ${firstCol} | Fechados | W/L | Winrate | PF | PnL norm. € | % banca | R | DD € | Banca fim € |`,
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|"]
  for (const p of periods) {
    const s = p.stats
    lines.push(`| ${p.label} | ${s.trades} | ${s.wins}/${s.losses} | ${wrLabel(s)} | ${pfLabel(s)} | ${signed2(s.netPnl)} | ${signed2(p.returnPct)}% | ${signed2(s.totalR)}R | -${s.maxDrawdown.toFixed(2)} | ${p.bankAfter.toFixed(2)} |`)
  }
  return [...lines, ""]
}

/** Relatório completo em Markdown: diário, semanal, registo e decisões. */
export function buildMarkdownReport(
  trades: PaperTrade[], decisions: DecisionEntry[] = [],
  notes: Record<string, string> = {}, generatedAt = new Date(),
): string {
  const daily = dailyReports(trades, generatedAt)
  const weekly = weeklyReports(trades, generatedAt)
  const total = computeStats(normalizedTrades(trades))
  const legacy = trades.filter((t) => t.closedAt && isLegacyScale(t)).length
  const lines: string[] = [
    "# TradingRoom — Relatório auto-paper (banca normalizada 1000 €)",
    "",
    `Gerado em ${generatedAt.toISOString()} · dias/semanas em Europe/Lisbon (semana ISO seg–dom) · só paper, sem MT5 real, custos simulados incluídos.`,
    `PnL normalizado para banca de ${REPORT_BANK_EUR} €; trades antigos sem banca registada assumem escala ${LEGACY_BANK_EUR} € (÷10, assinalados «legado»): ${legacy} fechado(s). R não muda com a escala.`,
    "",
    `**Total:** ${total.trades} fechados · winrate ${wrLabel(total)} (${total.wins}W/${total.losses}L) · PF ${pfLabel(total)} · PnL ${signed2(total.netPnl)} € (${signed2(round2((total.netPnl / REPORT_BANK_EUR) * 100))}% da banca) · ${signed2(total.totalR)}R · max DD -${total.maxDrawdown.toFixed(2)} € · banca normalizada ${round2(REPORT_BANK_EUR + total.netPnl).toFixed(2)} €`,
    "",
    ...periodTable("Diário", daily, "Dia"),
    ...periodTable("Semanal (balanço)", weekly, "Semana"),
    "## Registo completo de trades",
    "",
    "| Abertura | Fecho | Símbolo | TF | Origem | Dir. | Lote | Entrada | Saída | PnL bruto € | PnL norm. € | R | Escala | Motivo fecho | Decisão/gates |",
    "|---|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---|---|---|",
  ]
  for (const t of [...trades].sort((a, b) => a.openedAt.localeCompare(b.openedAt))) {
    const r = rMultiple(t)
    lines.push(`| ${t.openedAt.slice(0, 16).replace("T", " ")} | ${t.closedAt ? t.closedAt.slice(0, 16).replace("T", " ") : "aberta"} | ${t.symbol} | ${t.timeframe ?? "—"} | ${t.auto ? "AUTO" : "manual"} | ${t.direction} | ${t.originalLot ?? t.lot} | ${t.entry} | ${t.exit ?? "—"} | ${t.pnl == null ? "—" : signed2(t.pnl)} | ${normalizedPnl(t) == null ? "—" : signed2(normalizedPnl(t)!)} | ${r == null ? "—" : `${signed2(r)}R`} | ${isLegacyScale(t) ? "legado 10000 ÷10" : `banca ${tradeBankEur(t)}`} | ${t.closedAt ? closeReasonLabel(t.closeReason) : "aberta"} | ${tradeDecisionSummary(t).replaceAll("|", "/")}${notes[t.id] ? ` · nota: ${notes[t.id].replaceAll("|", "/")}` : ""} |`)
  }
  lines.push("", "## Decisões e gates (registo)", "")
  if (decisions.length === 0) {
    lines.push("Sem decisões registadas ainda (o registo começa com o auto ligado nesta versão).")
  } else {
    for (const d of [...decisions].sort((a, b) => a.at.localeCompare(b.at))) {
      lines.push(`- ${d.at.slice(0, 16).replace("T", " ")} · ${d.kind}${d.slot ? ` · ${d.slot}` : ""} · ${d.text}`)
    }
  }
  lines.push("")
  return lines.join("\n")
}
