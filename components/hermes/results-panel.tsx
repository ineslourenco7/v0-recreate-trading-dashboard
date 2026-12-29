"use client"

import { useMemo, useState } from "react"
import { SYMBOLS, type PaperTrade, type SymbolId } from "@/lib/cockpit"
import { closeReasonLabel, openPnl, rMultiple } from "@/lib/autopaper"
import {
  calibrationByScore, calibrationSummary, computeStats, equityCurve,
  filterTrades, profitFactorLabel, statsBySymbol, statsByTimeframe,
  type GroupStats, type TradeFilter, type TradeStats,
} from "@/lib/results"
import {
  REPORT_BANK_EUR, buildMarkdownReport, buildTradesCsv, dailyReports,
  isLegacyScale, lisbonDay, normalizedPnl, normalizedTrade, normalizedTrades,
  todayLisbon, tradeBankEur, tradeDecisionSummary, weekStartOf, weeklyReports,
  type DecisionEntry, type PeriodReport,
} from "@/lib/reports"

const fmt = (n: number | null | undefined, d = 2) =>
  n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("pt-PT", { minimumFractionDigits: d, maximumFractionDigits: d })
const signed = (n: number, d = 2) => `${n > 0 ? "+" : ""}${fmt(n, d)}`
const pnlClass = (n: number) => (n >= 0 ? "text-emerald-400" : "text-red-400")
const when = (iso: string) => new Date(iso).toLocaleString("pt-PT", {
  timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
})

type Metric = "pnl" | "r"
type Tab = "diario" | "semanal" | "registo" | "geral"
const TABS: { key: Tab; label: string }[] = [
  { key: "diario", label: "Diário" },
  { key: "semanal", label: "Semanal" },
  { key: "registo", label: "Registo completo" },
  { key: "geral", label: "Visão geral" },
]

function download(name: string, content: string, type: string) {
  const blob = new Blob([content], { type })
  const a = document.createElement("a")
  a.href = URL.createObjectURL(blob); a.download = name; a.click()
  URL.revokeObjectURL(a.href)
}

/** Curva acumulada SVG (PnL € normalizado ou R), linha do zero e extremos. */
function EquityChart({ trades, metric }: { trades: PaperTrade[]; metric: Metric }) {
  const curve = equityCurve(trades)
  if (curve.length === 0)
    return <p className="text-sm text-muted-foreground">Sem trades fechados neste filtro — a curva aparece com o primeiro fecho.</p>
  const values = [0, ...curve.map((p) => (metric === "pnl" ? p.cumPnl : p.cumR))]
  const lo = Math.min(...values), hi = Math.max(...values), range = hi - lo || 1
  const W = 720, H = 220, PAD = 8
  const x = (i: number) => PAD + (i / Math.max(1, values.length - 1)) * (W - PAD * 2)
  const y = (v: number) => PAD + (1 - (v - lo) / range) * (H - PAD * 2)
  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")
  const last = values.at(-1)!
  const color = last >= 0 ? "#2fbf71" : "#e5484d"
  const unit = metric === "pnl" ? "€" : "R"
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img"
        aria-label={`Curva acumulada ${metric === "pnl" ? "PnL normalizado" : "R"}: ${signed(last)}${unit} em ${curve.length} trades`}>
        <line x1={PAD} x2={W - PAD} y1={y(0)} y2={y(0)} stroke="#3f4652" strokeDasharray="4 4" />
        <polyline points={`${x(0)},${y(0)} ${pts} ${x(values.length - 1)},${y(0)}`}
          fill={last >= 0 ? "rgba(47,191,113,0.12)" : "rgba(229,72,77,0.12)"} stroke="none" />
        <polyline points={pts} fill="none" stroke={color} strokeWidth={2.2} strokeLinejoin="round" />
        {curve.map((p, i) => (
          <circle key={p.tradeId} cx={x(i + 1)} cy={y(metric === "pnl" ? p.cumPnl : p.cumR)} r={3}
            fill={(metric === "pnl" ? p.pnl : p.r ?? 0) >= 0 ? "#2fbf71" : "#e5484d"}>
            <title>{`${when(p.at)} · trade ${signed(p.pnl)} € norm.${p.r != null ? ` (${signed(p.r)}R)` : ""} · acumulado ${signed(metric === "pnl" ? p.cumPnl : p.cumR)}${unit}`}</title>
          </circle>
        ))}
        <text x={PAD} y={14} fontSize={12} fill="#8b93a1">máx {signed(hi)}{unit}</text>
        <text x={PAD} y={H - 4} fontSize={12} fill="#8b93a1">mín {signed(lo)}{unit}</text>
        <text x={W - PAD} y={14} fontSize={13} fontWeight={800} fill={color} textAnchor="end">
          {signed(last)}{unit} · {curve.length} trades
        </text>
      </svg>
    </div>
  )
}

/** Barras por trade fechado (cronológico), verde/vermelho. */
function TradeBars({ trades, metric }: { trades: PaperTrade[]; metric: Metric }) {
  const curve = equityCurve(trades)
  if (curve.length === 0) return null
  const vals = curve.map((p) => (metric === "pnl" ? p.pnl : p.r ?? 0))
  const max = Math.max(...vals.map(Math.abs), 0.01)
  const W = Math.max(360, curve.length * 26), H = 130, mid = H / 2
  const bw = Math.min(20, (W / curve.length) * 0.65)
  const unit = metric === "pnl" ? "€" : "R"
  return (
    <div className="overflow-x-auto">
      <svg viewBox={`0 0 ${W} ${H}`} className="min-w-full" style={{ width: W, maxWidth: "100%" }}
        role="img" aria-label={`Barras por trade (${unit})`}>
        <line x1={0} x2={W} y1={mid} y2={mid} stroke="#3f4652" />
        {curve.map((p, i) => {
          const v = vals[i]
          const h = Math.max(2, (Math.abs(v) / max) * (mid - 8))
          const cx = ((i + 0.5) / curve.length) * W
          return (
            <rect key={p.tradeId} x={cx - bw / 2} y={v >= 0 ? mid - h : mid} width={bw} height={h} rx={2}
              fill={v >= 0 ? "#2fbf71" : "#e5484d"}>
              <title>{`${when(p.at)} · ${signed(p.pnl)} € norm.${p.r != null ? ` (${signed(p.r)}R)` : ""}`}</title>
            </rect>
          )
        })}
      </svg>
    </div>
  )
}

function StatsTable({ title, groups }: { title: string; groups: GroupStats[] }) {
  return (
    <div className="overflow-x-auto">
      <h3 className="mb-1 text-[12px] font-black uppercase tracking-wide text-muted-foreground">{title}</h3>
      <table className="w-full min-w-[560px] text-left text-[12.5px]">
        <thead>
          <tr className="text-muted-foreground">
            <th className="py-1 pr-2">{title.includes("timeframe") ? "TF" : "Símbolo"}</th>
            <th>Trades</th><th>W/L</th><th>Winrate</th><th>Profit factor</th>
            <th>PnL norm.</th><th>R total</th><th>R médio</th><th>Max drawdown</th>
          </tr>
        </thead>
        <tbody>
          {groups.map(({ key, label, stats: s }) => (
            <tr key={key} className="border-t border-border/50">
              <td className="py-1.5 pr-2 font-black">{label}</td>
              <td>{s.trades}</td>
              <td>{s.wins}/{s.losses}</td>
              <td>{s.winRate == null ? "—" : `${fmt(s.winRate, 1)}%`}</td>
              <td className="font-mono">{profitFactorLabel(s)}</td>
              <td className={`font-mono font-bold ${pnlClass(s.netPnl)}`}>{signed(s.netPnl)} €</td>
              <td className={`font-mono ${pnlClass(s.totalR)}`}>{signed(s.totalR)}R</td>
              <td className="font-mono">{s.avgR == null ? "—" : `${signed(s.avgR)}R`}</td>
              <td className="font-mono text-red-300">-{fmt(s.maxDrawdown)} € ({fmt(s.maxDrawdownR)}R)</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function StatCards({ stats, extra }: { stats: TradeStats; extra?: [string, string][] }) {
  const items: [string, string][] = [
    ["PnL normalizado", `${signed(stats.netPnl)} €`],
    ["Trades fechados", String(stats.trades)],
    ["Winrate", stats.winRate == null ? "—" : `${fmt(stats.winRate, 1)}% (${stats.wins}W/${stats.losses}L)`],
    ["Profit factor", profitFactorLabel(stats)],
    ["R total", `${signed(stats.totalR)}R`],
    ["R médio/trade", stats.avgR == null ? "—" : `${signed(stats.avgR)}R`],
    ["Max drawdown", `-${fmt(stats.maxDrawdown)} € (${fmt(stats.maxDrawdownR)}R)`],
    ["Melhor / pior", stats.best == null ? "—" : `${signed(stats.best)} / ${signed(stats.worst ?? 0)} €`],
    ...(extra ?? []),
  ]
  return (
    <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
      {items.map(([k, v]) => (
        <p key={k} className="rounded-lg border border-border/60 p-2">
          <span className="block text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">{k}</span>
          <b className="font-mono">{v}</b>
        </p>
      ))}
    </div>
  )
}

/** Linha compacta de trade (valores normalizados; legado assinalado). */
function TradeLine({ trade, raw }: { trade: PaperTrade; raw?: PaperTrade }) {
  const r = rMultiple(trade)
  const legacy = raw ? isLegacyScale(raw) : isLegacyScale(trade)
  return (
    <div className="rounded-lg border border-border/50 p-2 text-[12.5px]">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-muted-foreground">{when(trade.openedAt)} → {trade.closedAt ? when(trade.closedAt) : "aberta"}</span>
        <b className={trade.direction === "BUY" ? "text-emerald-400" : "text-red-400"}>
          {trade.direction} {trade.symbol} {trade.timeframe ?? "sem TF"}
        </b>
        <span>{trade.auto ? "AUTO" : "manual"} · lote {trade.originalLot ?? trade.lot}</span>
        <span className="font-mono">{fmt(trade.entry)} → {fmt(trade.exit)}</span>
        {trade.pnl != null && (
          <b className={`font-mono ${pnlClass(trade.pnl)}`}>{signed(trade.pnl)} € norm.</b>
        )}
        {legacy && raw?.pnl != null && (
          <span className="rounded-full border border-amber-400/60 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
            legado escala 10000 ÷10 (bruto {signed(raw.pnl)} €)
          </span>
        )}
        {r != null && <span className={`font-mono font-bold ${pnlClass(r)}`}>{signed(r)}R</span>}
        <span className="text-muted-foreground">
          {trade.closedAt ? closeReasonLabel(trade.closeReason) : "aberta"}
          {trade.score != null ? ` · score ${signed(trade.score, 0)}` : ""}
          {trade.confidence != null ? ` · conf. ${trade.confidence}` : ""}
        </span>
      </div>
      <p className="mt-0.5 text-[11.5px] text-muted-foreground">{tradeDecisionSummary(raw ?? trade)}</p>
    </div>
  )
}

function DecisionList({ decisions, emptyText }: { decisions: DecisionEntry[]; emptyText: string }) {
  if (decisions.length === 0)
    return <p className="text-[12.5px] text-muted-foreground">{emptyText}</p>
  return (
    <ul className="max-h-80 space-y-1 overflow-y-auto text-[12px]">
      {decisions.map((d, i) => (
        <li key={`${d.at}-${i}`} className="rounded-md border border-border/40 px-2 py-1">
          <span className="text-muted-foreground">{when(d.at)}</span>{" "}
          <b>{d.kind === "gate" ? "gate" : d.kind}</b>
          {d.slot ? <span className="font-semibold"> {d.slot}</span> : null}
          <span className="text-muted-foreground"> · {d.text}</span>
        </li>
      ))}
    </ul>
  )
}

function PeriodDetail({ period, rawById, decisions, title }: {
  period: PeriodReport
  rawById: Map<string, PaperTrade>
  decisions: DecisionEntry[]
  title: string
}) {
  const inPeriod = decisions.filter((d) => {
    const day = lisbonDay(d.at)
    return day >= period.fromDay && day <= period.toDay
  })
  const stillOpen = period.opened.filter((t) => !t.closedAt)
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 className="text-sm font-black uppercase tracking-wide">{title} · {period.label}</h3>
        <span className={`font-mono text-lg font-black ${pnlClass(period.stats.netPnl)}`}>
          {signed(period.stats.netPnl)} € ({signed(period.returnPct)}% da banca)
        </span>
        <span className="text-[12.5px] text-muted-foreground">
          banca normalizada no fim: <b className="text-foreground">{fmt(period.bankAfter)} €</b>
          {period.legacyClosed > 0 ? ` · ${period.legacyClosed} trade(s) legado(s) ÷10` : ""}
          {stillOpen.length > 0 ? ` · ${stillOpen.length} aberta(s) deste período` : ""}
        </span>
      </div>
      <StatCards stats={period.stats} extra={[
        ["Abertos no período", String(period.opened.length)],
        ["Decisões/gates registados", String(inPeriod.length)],
      ]} />
      {period.closed.length === 0
        ? <p className="text-sm text-muted-foreground">Sem trades fechados neste período — resultado 0,00 € (nada inventado).</p>
        : (
          <>
            <div className="grid gap-4 xl:grid-cols-2">
              <StatsTable title="Por timeframe" groups={period.byTimeframe} />
              <StatsTable title="Por símbolo" groups={period.bySymbol} />
            </div>
            <div>
              <h4 className="mb-1 text-[12px] font-black uppercase tracking-wide text-muted-foreground">
                Trades fechados ({period.closed.length})
              </h4>
              <div className="space-y-1.5">
                {period.closed.map((t) => <TradeLine key={t.id} trade={t} raw={rawById.get(t.id)} />)}
              </div>
            </div>
          </>
        )}
      <div>
        <h4 className="mb-1 text-[12px] font-black uppercase tracking-wide text-muted-foreground">
          Decisões e gates do período ({inPeriod.length})
        </h4>
        <DecisionList decisions={inPeriod}
          emptyText="Sem decisões registadas neste período (o registo de gates começou nesta versão; trades antigos mostram o que ficou registado neles)." />
      </div>
    </div>
  )
}

function PeriodTable({ periods, selected, onSelect, firstCol }: {
  periods: PeriodReport[]; selected: string; onSelect: (key: string) => void; firstCol: string
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[760px] text-left text-[12.5px]">
        <thead>
          <tr className="text-muted-foreground">
            <th className="py-1 pr-2">{firstCol}</th><th>Fechados</th><th>W/L</th><th>Winrate</th>
            <th>PF</th><th>PnL norm.</th><th>% banca</th><th>R</th><th>DD</th><th>Banca fim</th>
          </tr>
        </thead>
        <tbody>
          {periods.map((p) => (
            <tr key={p.key}
              className={`cursor-pointer border-t border-border/50 ${p.key === selected ? "bg-cyan-400/10" : "hover:bg-secondary/40"}`}
              onClick={() => onSelect(p.key)}>
              <td className="py-1.5 pr-2 font-bold">{p.label}</td>
              <td>{p.stats.trades}</td>
              <td>{p.stats.wins}/{p.stats.losses}</td>
              <td>{p.stats.winRate == null ? "—" : `${fmt(p.stats.winRate, 1)}%`}</td>
              <td className="font-mono">{profitFactorLabel(p.stats)}</td>
              <td className={`font-mono font-bold ${pnlClass(p.stats.netPnl)}`}>{signed(p.stats.netPnl)} €</td>
              <td className="font-mono">{signed(p.returnPct)}%</td>
              <td className={`font-mono ${pnlClass(p.stats.totalR)}`}>{signed(p.stats.totalR)}R</td>
              <td className="font-mono text-red-300">-{fmt(p.stats.maxDrawdown)} €</td>
              <td className="font-mono font-bold">{fmt(p.bankAfter)} €</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-[11.5px] text-muted-foreground">Clica num período para ver trades, TF/símbolo e decisões desse período.</p>
    </div>
  )
}

export function ResultsPanel({ trades, prices, decisions = [], notes = {} }: {
  trades: PaperTrade[]
  prices: Partial<Record<SymbolId, number | null>>
  decisions?: DecisionEntry[]
  notes?: Record<string, string>
}) {
  const [tab, setTab] = useState<Tab>("diario")
  const [metric, setMetric] = useState<Metric>("pnl")
  const [filter, setFilter] = useState<TradeFilter>({ timeframe: "all", symbol: "all", state: "all" })
  const today = todayLisbon()
  const [dayKey, setDayKey] = useState(today)
  const [weekKey, setWeekKey] = useState(() => weekStartOf(today))

  const norm = useMemo(() => normalizedTrades(trades), [trades])
  const rawById = useMemo(() => new Map(trades.map((t) => [t.id, t])), [trades])
  const daily = useMemo(() => dailyReports(trades), [trades])
  const weekly = useMemo(() => weeklyReports(trades), [trades])
  const day = daily.find((d) => d.key === dayKey) ?? daily[0]
  const week = weekly.find((w) => w.key === weekKey) ?? weekly[0]
  const legacyCount = trades.filter((t) => isLegacyScale(t)).length

  // Visão geral/registo: TF/símbolo filtram stats+curva; estado filtra a tabela.
  const scoped = useMemo(
    () => filterTrades(norm, { ...filter, state: "all" }), [norm, filter])
  const rows = useMemo(() => filterTrades(trades, filter)
    .sort((a, b) => (b.closedAt ?? b.openedAt).localeCompare(a.closedAt ?? a.openedAt)), [trades, filter])
  const stats = useMemo(() => computeStats(scoped), [scoped])
  const card = "rounded-xl border border-border/70 bg-panel/60 p-4"
  const select = "rounded-md border border-border bg-background/60 px-2 py-1.5 text-sm"
  const tfOptions = ["all", "1m", "5m", "15m",
    ...[...new Set(trades.map((t) => t.timeframe ?? "sem TF"))].filter((tf) => !["1m", "5m", "15m"].includes(tf))]

  const filterBar = (
    <div className="flex flex-wrap items-center gap-2">
      <label className="text-[12px] text-muted-foreground">TF{" "}
        <select aria-label="Filtrar timeframe" className={select} value={filter.timeframe}
          onChange={(e) => setFilter({ ...filter, timeframe: e.target.value })}>
          {tfOptions.map((tf) => <option key={tf} value={tf}>{tf === "all" ? "Todos" : tf}</option>)}
        </select></label>
      <label className="text-[12px] text-muted-foreground">Símbolo{" "}
        <select aria-label="Filtrar símbolo" className={select} value={filter.symbol}
          onChange={(e) => setFilter({ ...filter, symbol: e.target.value })}>
          <option value="all">Todos</option>{SYMBOLS.map((s) => <option key={s} value={s}>{s}</option>)}
        </select></label>
      <label className="text-[12px] text-muted-foreground">Estado (tabela){" "}
        <select aria-label="Filtrar estado" className={select} value={filter.state}
          onChange={(e) => setFilter({ ...filter, state: e.target.value as TradeFilter["state"] })}>
          <option value="all">Todas</option><option value="open">Abertas</option><option value="closed">Fechadas</option>
        </select></label>
    </div>
  )

  return (
    <div className="space-y-3">
      <section className={card}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-black uppercase tracking-wide">
            Relatórios paper — banca normalizada {REPORT_BANK_EUR} €
          </h2>
          <div className="ml-auto flex gap-1.5">
            <button
              onClick={() => download(`registo-paper-banca1000-${today}.csv`, buildTradesCsv(trades, notes), "text/csv")}
              className="rounded-md border border-cyan-400/50 px-3 py-1.5 text-xs font-bold text-cyan-300">
              Exportar registo CSV
            </button>
            <button
              onClick={() => download(`relatorio-paper-banca1000-${today}.md`, buildMarkdownReport(trades, decisions, notes), "text/markdown")}
              className="rounded-md border border-cyan-400/50 px-3 py-1.5 text-xs font-bold text-cyan-300">
              Exportar relatório MD
            </button>
          </div>
        </div>
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          Resultado diário, balanço semanal (ISO seg–dom) e registo completo, em Europe/Lisbon.
          Todo o PnL é normalizado para banca de {REPORT_BANK_EUR} €; trades antigos da escala 10000
          dividem por 10 e ficam assinalados «legado»{legacyCount > 0 ? ` (${legacyCount} neste browser)` : ""} —
          o registo e os exports mostram bruto e normalizado. R não muda com a escala.
          Só trades registados neste browser (auto + manuais), custos simulados incluídos, sem performance inventada.
        </p>
        <div className="mt-3 flex flex-wrap gap-1" role="group" aria-label="Relatórios">
          {TABS.map(({ key, label }) => (
            <button key={key} onClick={() => setTab(key)} aria-pressed={tab === key}
              className={`rounded-lg px-4 py-2 text-sm font-bold transition ${tab === key ? "bg-cyan-400/15 ring-1 ring-cyan-400/50" : "text-muted-foreground hover:bg-secondary/60"}`}>
              {label}
            </button>
          ))}
        </div>
      </section>

      {tab === "diario" && day && (
        <section className={`${card} space-y-4`}>
          <PeriodDetail period={day} rawById={rawById} decisions={decisions}
            title={day.key === today ? "Resultado de hoje" : "Dia"} />
          <div>
            <h3 className="mb-1 text-[12px] font-black uppercase tracking-wide text-muted-foreground">Dias</h3>
            <PeriodTable periods={daily} selected={day.key} onSelect={setDayKey} firstCol="Dia (Lisboa)" />
          </div>
        </section>
      )}

      {tab === "semanal" && week && (
        <section className={`${card} space-y-4`}>
          <PeriodDetail period={week} rawById={rawById} decisions={decisions}
            title={week.key === weekStartOf(today) ? "Balanço da semana atual" : "Semana"} />
          <div>
            <h3 className="mb-1 text-[12px] font-black uppercase tracking-wide text-muted-foreground">Semanas</h3>
            <PeriodTable periods={weekly} selected={week.key} onSelect={setWeekKey} firstCol="Semana (seg–dom)" />
          </div>
        </section>
      )}

      {tab === "registo" && (
        <>
          <section className={card}>
            <div className="mb-2 flex flex-wrap items-center gap-3">
              <h3 className="text-[12px] font-black uppercase tracking-wide text-muted-foreground">
                Registo completo — todas as trades ({rows.length})
              </h3>
              {filterBar}
            </div>
            {rows.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma trade neste filtro.</p>}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1080px] text-left text-[12.5px]">
                <thead>
                  <tr className="text-muted-foreground">
                    <th className="py-1 pr-2">Abertura → fecho (Lisboa)</th><th>Símbolo</th><th>TF</th><th>Dir.</th>
                    <th>Origem</th><th>Lote</th><th>Entrada</th><th>Saída/atual</th>
                    <th>PnL bruto</th><th>PnL norm. banca1000</th><th>R</th><th>Escala</th><th>Estado/motivo</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((t) => {
                    const price = prices[t.symbol]
                    const live = !t.closedAt && price != null
                      ? openPnl(normalizedTrade(t), price) : null
                    const pnlNorm = normalizedPnl(t) ?? live
                    const r = rMultiple(t)
                    return (
                      <tr key={t.id} className="border-t border-border/50 align-top">
                        <td className="py-1.5 pr-2 whitespace-nowrap text-muted-foreground">
                          {when(t.openedAt)} → {t.closedAt ? when(t.closedAt) : "aberta"}
                        </td>
                        <td className="font-bold">{t.symbol}</td>
                        <td>{t.timeframe ?? "—"}</td>
                        <td className={t.direction === "BUY" ? "font-bold text-emerald-400" : "font-bold text-red-400"}>{t.direction}</td>
                        <td>{t.auto ? "AUTO" : "manual"}</td>
                        <td className="font-mono">{t.originalLot ?? t.lot}{t.originalLot && t.originalLot !== t.lot ? `→${t.lot}` : ""}</td>
                        <td className="font-mono">{fmt(t.entry)}</td>
                        <td className="font-mono">{fmt(t.exit ?? price)}</td>
                        <td className="font-mono text-muted-foreground">{t.pnl == null ? "—" : `${signed(t.pnl)} €`}</td>
                        <td className={`font-mono font-bold ${pnlNorm == null ? "" : pnlClass(pnlNorm)}`}>
                          {pnlNorm == null ? "—" : `${signed(pnlNorm)} €${live != null ? " (aberta)" : ""}`}
                        </td>
                        <td className="font-mono">{r == null ? "—" : `${signed(r)}R`}</td>
                        <td>{isLegacyScale(t)
                          ? <span className="rounded-full border border-amber-400/60 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">legado 10000 ÷10</span>
                          : `banca ${fmt(tradeBankEur(t), 0)}`}</td>
                        <td>
                          {t.closedAt ? closeReasonLabel(t.closeReason) : "aberta"}
                          <span className="block max-w-72 text-[11px] text-muted-foreground">{tradeDecisionSummary(t)}</span>
                          {notes[t.id] && <span className="block max-w-72 text-[11px] text-muted-foreground">Nota: {notes[t.id]}</span>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
          <section className={card}>
            <h3 className="mb-1 text-[12px] font-black uppercase tracking-wide text-muted-foreground">
              Decisões e gates registados ({decisions.length})
            </h3>
            <p className="mb-2 text-[11.5px] text-muted-foreground">
              Aberturas/fechos/gestão do auto e mudanças de motivo de gate por símbolo+TF
              (o mesmo «à espera» não se repete a cada poll). Guardado neste browser, máx. 500 entradas.
            </p>
            <DecisionList decisions={decisions}
              emptyText="Ainda sem decisões registadas — o registo começa com o auto-paper ligado nesta versão." />
          </section>
        </>
      )}

      {tab === "geral" && (
        <>
          <section className={card}>
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="text-[12px] font-black uppercase tracking-wide text-muted-foreground">Visão geral (normalizado)</h3>
              {filterBar}
              <div className="ml-auto flex gap-1" role="group" aria-label="Métrica do gráfico">
                {(["pnl", "r"] as Metric[]).map((m) => (
                  <button key={m} onClick={() => setMetric(m)} aria-pressed={metric === m}
                    className={`rounded-md px-3 py-1.5 text-xs font-bold ${metric === m ? "bg-cyan-400 text-black" : "text-muted-foreground hover:bg-secondary/60"}`}>
                    {m === "pnl" ? "PnL € norm." : "R"}
                  </button>
                ))}
              </div>
            </div>
            <div className="mt-3">
              <StatCards stats={stats} extra={[
                ["Banca normalizada", `${fmt(REPORT_BANK_EUR + stats.netPnl)} €`],
              ]} />
            </div>
            <h3 className="mb-1 mt-4 text-[12px] font-black uppercase tracking-wide text-muted-foreground">
              Curva acumulada {metric === "pnl" ? "PnL € normalizado" : "R"}
            </h3>
            <EquityChart trades={scoped} metric={metric} />
            <h3 className="mb-1 mt-3 text-[12px] font-black uppercase tracking-wide text-muted-foreground">
              Resultado por trade ({metric === "pnl" ? "€ norm." : "R"}, cronológico)
            </h3>
            <TradeBars trades={scoped} metric={metric} />
          </section>

          <section className={`${card} grid gap-4 xl:grid-cols-2`}>
            <StatsTable title="Por timeframe" groups={statsByTimeframe(scoped)} />
            <StatsTable title="Por símbolo" groups={statsBySymbol(scoped)} />
          </section>

          <section className={card}>
            <h3 className="mb-1 text-[12px] font-black uppercase tracking-wide text-muted-foreground">
              Calibração do score (resultados registados)
            </h3>
            <p className="text-[12.5px] text-muted-foreground">{calibrationSummary(scoped)}</p>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-[12.5px]">
                <thead><tr className="text-muted-foreground">
                  <th className="py-1 pr-2">Bucket à entrada</th><th>Trades</th><th>Winrate</th>
                  <th>R médio</th><th>R total</th><th>Leitura</th>
                </tr></thead>
                <tbody>
                  {calibrationByScore(scoped).map((b) => (
                    <tr key={b.key} className="border-t border-border/50">
                      <td className="py-1.5 pr-2 font-bold">{b.label}</td>
                      <td>{b.stats.trades}{b.conclusive ? "" : " (amostra curta)"}</td>
                      <td>{b.stats.winRate == null ? "—" : `${fmt(b.stats.winRate, 1)}%`}</td>
                      <td className="font-mono">{b.stats.avgR == null ? "—" : `${signed(b.stats.avgR)}R`}</td>
                      <td className={`font-mono ${pnlClass(b.stats.totalR)}`}>{signed(b.stats.totalR)}R</td>
                      <td className="text-muted-foreground">{b.verdict}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-1 text-[11.5px] text-muted-foreground">
              Calibração lê os registos paper (com custos simulados); não ajusta limiares sozinha nem promete resultado.
            </p>
          </section>
        </>
      )}
    </div>
  )
}
