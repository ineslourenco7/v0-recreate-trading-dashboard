"use client"

import { useMemo, useState } from "react"
import type { PaperTrade, SymbolId } from "@/lib/cockpit"
import { closeReasonLabel, openPnl, rMultiple } from "@/lib/autopaper"
import {
  calibrationByScore, calibrationSummary, computeStats, equityCurve,
  filterTrades, profitFactorLabel, statsBySymbol, statsByTimeframe,
  type GroupStats, type TradeFilter,
} from "@/lib/results"

const fmt = (n: number | null | undefined, d = 2) =>
  n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("pt-PT", { minimumFractionDigits: d, maximumFractionDigits: d })
const signed = (n: number, d = 2) => `${n > 0 ? "+" : ""}${fmt(n, d)}`
const pnlClass = (n: number) => (n >= 0 ? "text-emerald-400" : "text-red-400")

type Metric = "pnl" | "r"

/** Curva acumulada SVG (PnL € ou R), com linha do zero e extremos. */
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
        aria-label={`Curva acumulada ${metric === "pnl" ? "PnL" : "R"}: ${signed(last)}${unit} em ${curve.length} trades`}>
        <line x1={PAD} x2={W - PAD} y1={y(0)} y2={y(0)} stroke="#3f4652" strokeDasharray="4 4" />
        <polyline points={`${x(0)},${y(0)} ${pts} ${x(values.length - 1)},${y(0)}`}
          fill={last >= 0 ? "rgba(47,191,113,0.12)" : "rgba(229,72,77,0.12)"} stroke="none" />
        <polyline points={pts} fill="none" stroke={color} strokeWidth={2.2} strokeLinejoin="round" />
        {curve.map((p, i) => (
          <circle key={p.tradeId} cx={x(i + 1)} cy={y(metric === "pnl" ? p.cumPnl : p.cumR)} r={3}
            fill={(metric === "pnl" ? p.pnl : p.r ?? 0) >= 0 ? "#2fbf71" : "#e5484d"}>
            <title>{`${new Date(p.at).toLocaleString("pt-PT")} · trade ${signed(p.pnl)} €${p.r != null ? ` (${signed(p.r)}R)` : ""} · acumulado ${signed(metric === "pnl" ? p.cumPnl : p.cumR)}${unit}`}</title>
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
              <title>{`${new Date(p.at).toLocaleString("pt-PT")} · ${signed(p.pnl)} €${p.r != null ? ` (${signed(p.r)}R)` : ""}`}</title>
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
            <th>PnL</th><th>R total</th><th>R médio</th><th>Max drawdown</th>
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

export function ResultsPanel({ trades, prices }: {
  trades: PaperTrade[]
  prices: Partial<Record<SymbolId, number | null>>
}) {
  const [metric, setMetric] = useState<Metric>("pnl")
  const [filter, setFilter] = useState<TradeFilter>({ timeframe: "all", symbol: "all", state: "all" })
  // TF/símbolo filtram gráfico+stats+tabela; estado filtra só a tabela.
  const scoped = useMemo(
    () => filterTrades(trades, { ...filter, state: "all" }), [trades, filter])
  const rows = useMemo(() => filterTrades(trades, filter)
    .sort((a, b) => (b.closedAt ?? b.openedAt).localeCompare(a.closedAt ?? a.openedAt)), [trades, filter])
  const stats = useMemo(() => computeStats(scoped), [scoped])
  const card = "rounded-xl border border-border/70 bg-panel/60 p-4"
  const select = "rounded-md border border-border bg-background/60 px-2 py-1.5 text-sm"
  const tfOptions = ["all", "1m", "5m", "15m",
    ...[...new Set(trades.map((t) => t.timeframe ?? "sem TF"))].filter((tf) => !["1m", "5m", "15m"].includes(tf))]

  return (
    <div className="space-y-3">
      <section className={card}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-black uppercase tracking-wide">Resultados paper</h2>
          <label className="text-[12px] text-muted-foreground">TF{" "}
            <select aria-label="Filtrar timeframe" className={select} value={filter.timeframe}
              onChange={(e) => setFilter({ ...filter, timeframe: e.target.value })}>
              {tfOptions.map((tf) => <option key={tf} value={tf}>{tf === "all" ? "Todos" : tf}</option>)}
            </select></label>
          <label className="text-[12px] text-muted-foreground">Símbolo{" "}
            <select aria-label="Filtrar símbolo" className={select} value={filter.symbol}
              onChange={(e) => setFilter({ ...filter, symbol: e.target.value })}>
              <option value="all">Todos</option><option value="XAUUSD">XAUUSD</option><option value="BTCUSD">BTCUSD</option>
            </select></label>
          <label className="text-[12px] text-muted-foreground">Estado (tabela){" "}
            <select aria-label="Filtrar estado" className={select} value={filter.state}
              onChange={(e) => setFilter({ ...filter, state: e.target.value as TradeFilter["state"] })}>
              <option value="all">Todas</option><option value="open">Abertas</option><option value="closed">Fechadas</option>
            </select></label>
          <div className="ml-auto flex gap-1" role="group" aria-label="Métrica do gráfico">
            {(["pnl", "r"] as Metric[]).map((m) => (
              <button key={m} onClick={() => setMetric(m)} aria-pressed={metric === m}
                className={`rounded-md px-3 py-1.5 text-xs font-bold ${metric === m ? "bg-cyan-400 text-black" : "text-muted-foreground hover:bg-secondary/60"}`}>
                {m === "pnl" ? "PnL €" : "R"}
              </button>
            ))}
          </div>
        </div>
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          Estatísticas e curva só com trades fechados registados neste browser (auto + manuais). Sem performance inventada.
        </p>
        <div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4 lg:grid-cols-8">
          {[
            ["Trades fechados", String(stats.trades)],
            ["Winrate", stats.winRate == null ? "—" : `${fmt(stats.winRate, 1)}% (${stats.wins}W/${stats.losses}L)`],
            ["Profit factor", profitFactorLabel(stats)],
            ["PnL líquido", `${signed(stats.netPnl)} €`],
            ["R total", `${signed(stats.totalR)}R`],
            ["R médio/trade", stats.avgR == null ? "—" : `${signed(stats.avgR)}R`],
            ["Max drawdown", `-${fmt(stats.maxDrawdown)} €`],
            ["Melhor / pior", stats.best == null ? "—" : `${signed(stats.best)} / ${signed(stats.worst ?? 0)} €`],
          ].map(([k, v]) => (
            <p key={k} className="rounded-lg border border-border/60 p-2">
              <span className="block text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">{k}</span>
              <b className="font-mono">{v}</b>
            </p>
          ))}
        </div>
        <h3 className="mb-1 mt-4 text-[12px] font-black uppercase tracking-wide text-muted-foreground">
          Curva acumulada {metric === "pnl" ? "PnL €" : "R"}
        </h3>
        <EquityChart trades={scoped} metric={metric} />
        <h3 className="mb-1 mt-3 text-[12px] font-black uppercase tracking-wide text-muted-foreground">
          Resultado por trade ({metric === "pnl" ? "€" : "R"}, cronológico)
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

      <section className={card}>
        <h3 className="mb-2 text-[12px] font-black uppercase tracking-wide text-muted-foreground">
          Todas as trades ({rows.length})
        </h3>
        {rows.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma trade neste filtro.</p>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-[12.5px]">
            <thead>
              <tr className="text-muted-foreground">
                <th className="py-1 pr-2">Abertura → fecho</th><th>Símbolo</th><th>TF</th><th>Direção</th>
                <th>Origem</th><th>Lote</th><th>Entrada</th><th>Saída/atual</th><th>PnL</th><th>R</th><th>Estado/motivo</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => {
                const live = !t.closedAt && prices[t.symbol] != null ? openPnl(t, prices[t.symbol]!) : null
                const pnl = t.pnl ?? live
                const r = rMultiple(t)
                return (
                  <tr key={t.id} className="border-t border-border/50">
                    <td className="py-1.5 pr-2 whitespace-nowrap text-muted-foreground">
                      {t.openedAt.slice(5, 16).replace("T", " ")}
                      {t.closedAt ? ` → ${t.closedAt.slice(5, 16).replace("T", " ")}` : " → aberta"}
                    </td>
                    <td className="font-bold">{t.symbol}</td>
                    <td>{t.timeframe ?? "—"}</td>
                    <td className={t.direction === "BUY" ? "font-bold text-emerald-400" : "font-bold text-red-400"}>{t.direction}</td>
                    <td>{t.auto ? "AUTO" : "manual"}</td>
                    <td className="font-mono">{t.lot}</td>
                    <td className="font-mono">{fmt(t.entry)}</td>
                    <td className="font-mono">{fmt(t.exit ?? prices[t.symbol])}</td>
                    <td className={`font-mono font-bold ${pnl == null ? "" : pnlClass(pnl)}`}>
                      {pnl == null ? "—" : `${signed(pnl)} €${live != null ? " (aberta)" : ""}`}
                    </td>
                    <td className="font-mono">{r == null ? "—" : `${signed(r)}R`}</td>
                    <td>{t.closedAt ? closeReasonLabel(t.closeReason) : "aberta"}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
