"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  calcRisk, consecutiveLosses, dayPnl, paperPnl,
  type Direction, type PaperTrade, type SymbolId,
} from "@/lib/cockpit"
import type { BacktestResult, SignalReport, Timeframe } from "@/lib/signals"
import type { Candle } from "@/lib/indicators"
import { CandleChartPro, type ChartToggles } from "./candle-chart-pro"

type Report = SignalReport & { candlesByTf: Partial<Record<Timeframe, Candle[]>> }
type Section = "Cockpit" | "Gráficos" | "Sinais" | "Risco" | "Paper" | "Journal"
const SECTIONS: Section[] = ["Cockpit", "Gráficos", "Sinais", "Risco", "Paper", "Journal"]
const STORE = "tradingroom-paper-v1"
const NOTES = "tradingroom-journal-notes-v1"
const TF_STORE = "tradingroom-primary-tf-v1"
const ALL_TF: Timeframe[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"]
const CHECKS = ["Plano definido (entrada/SL/TP)", "Sem notícia de alto impacto na janela", "Risco dentro do limite", "Estado emocional calmo"]

const fmt = (n: number | null | undefined, d = 2) =>
  n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("pt-PT", { minimumFractionDigits: d, maximumFractionDigits: d })
const signed = (n: number, d = 0) => `${n > 0 ? "+" : ""}${fmt(n, d)}`
const tone = (v: number) => (v > 8 ? "text-emerald-400" : v < -8 ? "text-red-400" : "text-amber-300")
const barColor = (v: number) => (v > 0.08 ? "#2fbf71" : v < -0.08 ? "#e5484d" : "#f5b544")
function num(v: string, fallback = 0) { const n = Number(v.replace(",", ".")); return Number.isFinite(n) ? n : fallback }

function Gauge({ score }: { score: number }) {
  const angle = -90 + ((score + 100) / 200) * 180
  const color = score >= 32 ? "#2fbf71" : score <= -32 ? "#e5484d" : "#f5b544"
  return (
    <svg viewBox="0 0 200 112" className="w-44" role="img" aria-label={`Score ${score}`}>
      <path d="M14 100 A86 86 0 0 1 186 100" fill="none" stroke="#262b33" strokeWidth={14} strokeLinecap="round" />
      <path d="M14 100 A86 86 0 0 1 186 100" fill="none" stroke={color} strokeWidth={14} strokeLinecap="round"
        strokeDasharray={`${((score + 100) / 200) * 270} 270`} className="transition-all duration-700" />
      <line x1={100} y1={100} x2={100 + 62 * Math.cos((angle * Math.PI) / 180)} y2={100 + 62 * Math.sin((angle * Math.PI) / 180)}
        stroke="#e4e4e7" strokeWidth={3} strokeLinecap="round" className="transition-all duration-700" />
      <circle cx={100} cy={100} r={6} fill="#e4e4e7" />
      <text x={100} y={92} textAnchor="middle" fontSize={26} fontWeight={800} fill={color}>{signed(score)}</text>
      <text x={18} y={112} fontSize={10} fill="#8b93a1">-100 SELL</text>
      <text x={150} y={112} fontSize={10} fill="#8b93a1">BUY +100</text>
    </svg>
  )
}

function Donut({ value, label }: { value: number; label: string }) {
  const c = 2 * Math.PI * 30
  return (
    <div className="flex flex-col items-center">
      <svg viewBox="0 0 80 80" className="w-20 -rotate-90" role="img" aria-label={`${label} ${value}%`}>
        <circle cx={40} cy={40} r={30} fill="none" stroke="#262b33" strokeWidth={9} />
        <circle cx={40} cy={40} r={30} fill="none" stroke="#22d3ee" strokeWidth={9} strokeLinecap="round"
          strokeDasharray={`${(value / 100) * c} ${c}`} className="transition-all duration-700" />
      </svg>
      <p className="-mt-12 text-lg font-black">{value}%</p>
      <p className="mt-5 text-center text-[10.5px] leading-tight text-muted-foreground">{label}</p>
    </div>
  )
}

function Sparkline({ candles, w = 120, h = 34 }: { candles: Candle[]; w?: number; h?: number }) {
  if (candles.length < 2) return <span className="text-muted-foreground">—</span>
  const cl = candles.map((c) => c.c)
  const lo = Math.min(...cl), hi = Math.max(...cl), range = hi - lo || 1
  const pts = cl.map((v, i) => `${((i / (cl.length - 1)) * w).toFixed(1)},${(h - 3 - ((v - lo) / range) * (h - 6)).toFixed(1)}`).join(" ")
  const up = cl.at(-1)! >= cl[0]
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full" aria-hidden>
      <polyline points={pts} fill="none" stroke={up ? "#2fbf71" : "#e5484d"} strokeWidth={1.6} />
      <polyline points={`0,${h} ${pts} ${w},${h}`} fill={up ? "rgba(47,191,113,0.12)" : "rgba(229,72,77,0.12)"} stroke="none" />
    </svg>
  )
}

function ComponentBars({ report }: { report: Report }) {
  return (
    <div className="space-y-2">
      {report.components.map((c) => (
        <div key={c.key}>
          <div className="flex items-baseline justify-between gap-2 text-[12px]">
            <span className="font-semibold">{c.label} <span className="font-normal text-muted-foreground">peso {Math.round(c.weight * 100)}%</span></span>
            <span className={`font-mono font-bold ${tone(c.value * 100)}`}>{signed(Math.round(c.value * 100))}</span>
          </div>
          <div className="relative h-2 overflow-hidden rounded-full bg-zinc-800" role="img" aria-label={`${c.label}: ${Math.round(c.value * 100)}`}>
            <div className="absolute left-1/2 top-0 h-full w-px bg-zinc-500" />
            <div className="absolute top-0 h-full rounded-full transition-all duration-500"
              style={{
                background: barColor(c.value),
                left: c.value < 0 ? `${50 + c.value * 50}%` : "50%",
                width: `${Math.abs(c.value) * 50}%`,
              }} />
          </div>
        </div>
      ))}
      <p className="text-[11px] text-muted-foreground">Score = Σ peso × componente (−100…+100). TF principal ★ pesa 50%; os outros 6 partilham 50% (contexto maior pesa mais). Transparente, não é promessa.</p>
    </div>
  )
}

function Heatmap({ report }: { report: Report }) {
  const cell = (v: number | null, text: string) => {
    const bg = v == null ? "rgba(255,255,255,0.04)"
      : v > 0.08 ? `rgba(47,191,113,${0.15 + Math.min(0.55, v * 0.55)})`
      : v < -0.08 ? `rgba(229,72,77,${0.15 + Math.min(0.55, -v * 0.55)})`
      : "rgba(245,181,68,0.18)"
    return <td className="rounded-md px-2 py-1.5 text-center font-mono text-[11.5px] font-semibold" style={{ background: bg }}>{text}</td>
  }
  const comp = (tf: Report["timeframes"][number], key: string) => tf.components.find((c) => c.key === key)?.value ?? null
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] border-separate" style={{ borderSpacing: 3 }}>
        <thead>
          <tr className="text-[11px] uppercase tracking-wide text-muted-foreground">
            <th className="text-left">TF</th><th>Score</th><th>EMA</th><th>Estrutura</th><th>RSI</th><th>MACD</th><th>ADX</th><th>%B</th><th>ATR%</th>
          </tr>
        </thead>
        <tbody>
          {report.timeframes.map((t) => (
            <tr key={t.tf}>
              <td className={`pr-1 font-black ${t.tf === report.primaryTf ? "text-cyan-300" : ""}`}>{t.tf}{t.tf === report.primaryTf ? " ★" : ""}</td>
              {cell(t.score / 100, signed(t.score))}
              {cell(comp(t, "ema"), t.ema9 != null && t.ema21 != null ? (t.ema9 > t.ema21 ? "9>21" : "9<21") : "—")}
              {cell(comp(t, "structure"), t.structure)}
              {cell(t.rsi == null ? null : (t.rsi - 50) / 50, fmt(t.rsi, 0))}
              {cell(t.macdHist == null || !t.atr ? null : Math.max(-1, Math.min(1, t.macdHist / t.atr / 0.35)), t.macdHist == null ? "—" : t.macdHist >= 0 ? "▲" : "▼")}
              {cell(t.plusDi == null || t.minusDi == null ? null : Math.max(-1, Math.min(1, (t.plusDi - t.minusDi) / 20)), fmt(t.adx, 0))}
              {cell(t.pctB == null ? null : (t.pctB - 0.5) * 2, fmt(t.pctB))}
              {cell(t.volatility.regime === "extrema" ? -0.9 : t.volatility.regime === "alta" ? -0.4 : 0.15, fmt(t.atrPct, 3))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function CockpitPro() {
  const [section, setSection] = useState<Section>("Cockpit")
  const [symbol, setSymbol] = useState<SymbolId>("XAUUSD")
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [primaryTf, setPrimaryTf] = useState<Timeframe>("15m")
  const [range, setRange] = useState(120)
  const [toggles, setToggles] = useState<ChartToggles>({ ema: true, bb: true, vwap: true, levels: true, volume: true })
  const [balance, setBalance] = useState("10000")
  const [riskPct, setRiskPct] = useState("1")
  const [dailyLimit, setDailyLimit] = useState("3")
  const [sl, setSl] = useState("")
  const [tp, setTp] = useState("")
  const [checks, setChecks] = useState<boolean[]>(CHECKS.map(() => false))
  const [trades, setTrades] = useState<PaperTrade[]>([])
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [btTf, setBtTf] = useState<Timeframe>("15m")
  const [bt, setBt] = useState<(BacktestResult & { symbol: string; tf: string; source: string; from: number; to: number }) | null>(null)
  const [btBusy, setBtBusy] = useState(false)
  const [btError, setBtError] = useState<string | null>(null)

  useEffect(() => {
    const id = setTimeout(() => {
      try { setTrades(JSON.parse(localStorage.getItem(STORE) ?? "[]")) } catch { setTrades([]) }
      try { setNotes(JSON.parse(localStorage.getItem(NOTES) ?? "{}")) } catch { setNotes({}) }
      const savedTf = localStorage.getItem(TF_STORE) as Timeframe | null
      if (savedTf && ALL_TF.includes(savedTf)) setPrimaryTf(savedTf)
    }, 0)
    return () => clearTimeout(id)
  }, [])
  useEffect(() => { if (trades.length) localStorage.setItem(STORE, JSON.stringify(trades)) }, [trades])
  useEffect(() => { localStorage.setItem(NOTES, JSON.stringify(notes)) }, [notes])
  useEffect(() => { localStorage.setItem(TF_STORE, primaryTf) }, [primaryTf])

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/copilot/analyze?symbol=${symbol}&tf=${primaryTf}`, { cache: "no-store" })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setReport(await res.json()); setError(null)
    } catch (e) { setError(e instanceof Error ? e.message : "erro de rede") }
  }, [symbol, primaryTf])
  useEffect(() => {
    const first = setTimeout(refresh, 0)
    const id = setInterval(refresh, 30_000)
    return () => { clearTimeout(first); clearInterval(id) }
  }, [refresh])

  const price = report?.price ?? null
  const risk = useMemo(() => price == null ? null : calcRisk({
    symbol, balance: num(balance), riskPct: num(riskPct, 1), entry: price,
    stopLoss: num(sl, price), takeProfit: tp ? num(tp) : undefined,
    dailyLimitPct: num(dailyLimit, 3), dayPnl: dayPnl(trades), consecutiveLosses: consecutiveLosses(trades),
  }), [symbol, balance, riskPct, dailyLimit, sl, tp, price, trades])

  const open = trades.filter((t) => !t.closedAt)
  const closed = trades.filter((t) => t.closedAt)
  const sessionPnl = Math.round(closed.reduce((s, t) => s + (t.pnl ?? 0), 0) * 100) / 100
  const canPaper = Boolean(report && price != null && risk && !risk.blocked && checks.every(Boolean)
    && (report.verdict === "BUY" || report.verdict === "SELL"))

  function applyPlan() {
    if (!report?.plan) return
    setSl(String(Math.round(report.plan.stopLoss * 100) / 100))
    setTp(String(Math.round(report.plan.takeProfit1 * 100) / 100))
    setSection("Risco")
  }
  function openPaper(direction: Direction) {
    if (price == null || !risk) return
    setTrades((t) => [{
      id: crypto.randomUUID(), symbol, direction, lot: risk.lot, entry: price,
      stopLoss: num(sl, price), takeProfit: tp ? num(tp) : null,
      openedAt: new Date().toISOString(), closedAt: null, exit: null, pnl: null,
    }, ...t])
    setChecks(CHECKS.map(() => false)); setSection("Paper")
  }
  function closePaper(id: string) {
    if (price == null) return
    setTrades((ts) => ts.map((t) => t.id === id && !t.closedAt
      ? { ...t, closedAt: new Date().toISOString(), exit: price, pnl: paperPnl(t, price) } : t))
  }
  async function runBacktest() {
    setBtBusy(true); setBtError(null)
    try {
      const res = await fetch(`/api/backtest?symbol=${symbol}&tf=${btTf}`, { cache: "no-store" })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
      setBt(data)
    } catch (e) { setBtError(e instanceof Error ? e.message : "erro") } finally { setBtBusy(false) }
  }
  function exportJournal() {
    const rows = [["fecho", "simbolo", "direcao", "lote", "entrada", "saida", "pnl_eur", "nota"],
      ...closed.map((t) => [t.closedAt ?? "", t.symbol, t.direction, String(t.lot), String(t.entry), String(t.exit ?? ""), String(t.pnl ?? ""), (notes[t.id] ?? "").replaceAll(";", ",")])]
    const blob = new Blob([rows.map((r) => r.join(";")).join("\n")], { type: "text/csv" })
    const a = document.createElement("a")
    a.href = URL.createObjectURL(blob); a.download = "journal-paper.csv"; a.click()
    URL.revokeObjectURL(a.href)
  }

  const verdictStyle: Record<string, string> = {
    BUY: "bg-emerald-400 text-black", SELL: "bg-red-400 text-black",
    WAIT: "bg-amber-400 text-black", BLOCKED: "bg-zinc-600 text-white",
  }
  const input = "w-full rounded-md border border-border bg-background/60 px-2 py-1.5 text-sm"
  const label = "block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
  const card = "rounded-xl border border-border/70 bg-panel/60 p-4"
  const chartCandles = (report?.candlesByTf[primaryTf] ?? []).slice(-range)
  const chartLevels = report?.timeframes.find((t) => t.tf === primaryTf)?.levels ?? []

  return (
    <div className="space-y-3">
      {/* Cabeçalho do veredito */}
      <section className={`${card} border-cyan-400/25`}>
        <div className="flex flex-wrap items-center gap-4">
          <span className={`animate-in rounded-lg px-4 py-2 text-xl font-black tracking-wide ${verdictStyle[report?.verdict ?? "WAIT"]}`}>
            {report?.verdict ?? "…"}
          </span>
          <div className="min-w-52 flex-1">
            <p className="text-base font-bold">
              Posso operar agora? {symbol} · {fmt(price, symbol === "XAUUSD" ? 2 : 1)}
              {report?.change24hPct != null && (
                <span className={report.change24hPct >= 0 ? " text-emerald-400" : " text-red-400"}>
                  {" "}{signed(report.change24hPct, 2)}% 24h
                </span>
              )}
            </p>
            <p className="text-[12px] text-muted-foreground">
              {report ? `${report.confluence.label} · TF principal ${report.primaryTf} · sessão ${report.session.name} · ${report.source}` : "A ligar feed real…"}
              {report?.mock && <span className="ml-2 rounded-full border border-amber-400/60 px-2 py-0.5 font-bold text-amber-300">MOCK — NÃO OPERAR</span>}
            </p>
            <p className="text-[11.5px] text-muted-foreground">
              Sem MT5 ligado — só paper. Sinais são leitura probabilística transparente, sem promessa de resultado.
              {report && <> Atualizado {new Date(report.updatedAt).toLocaleTimeString("pt-PT")}.</>}
            </p>
          </div>
          {report && <Gauge score={report.score} />}
          {report && <Donut value={report.confidence} label="confiança (concordância TFs, não prob. de ganho)" />}
          <div className="flex gap-1" role="group" aria-label="Símbolo">
            {([ "XAUUSD", "BTCUSD"] as SymbolId[]).map((s) => (
              <button key={s} onClick={() => setSymbol(s)} aria-pressed={symbol === s}
                className={`rounded-lg px-3 py-2 text-xs font-bold transition ${symbol === s ? "bg-cyan-400/15 ring-1 ring-cyan-400/50" : "text-muted-foreground hover:bg-secondary/60"}`}>{s}</button>
            ))}
            <button onClick={refresh} className="rounded-lg px-3 py-2 text-xs font-bold text-muted-foreground hover:bg-secondary/60">Atualizar</button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Timeframe principal">
          <span className="text-[11px] font-black uppercase tracking-wide text-muted-foreground">Timeframe principal</span>
          {ALL_TF.map((tf) => {
            const t = report?.timeframes.find((x) => x.tf === tf)
            return (
              <button key={tf} onClick={() => setPrimaryTf(tf)} aria-pressed={primaryTf === tf}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${primaryTf === tf ? "bg-cyan-400 text-black" : "bg-zinc-800/70 text-muted-foreground hover:bg-zinc-700/70"}`}>
                {tf}{t ? <span className={primaryTf === tf ? "" : tone(t.score)}> {signed(t.score)}</span> : ""}
              </button>
            )
          })}
          <span className="text-[11.5px] text-muted-foreground">
            ★ {primaryTf} manda no gráfico, indicadores, veredito e entrada/SL/TP (50% do score); os outros TFs ficam visíveis como confluência. Escolha guardada neste browser.
          </span>
        </div>
        {error && <p className="mt-2 text-sm font-semibold text-red-400">Falha ao analisar: {error}. Veredito não deve ser usado.</p>}
        {report?.warnings.map((w) => <p key={w} className="mt-1.5 text-[12.5px] font-semibold text-amber-300">⚠ {w}</p>)}
      </section>

      {/* Secções */}
      <nav className="flex gap-1 overflow-x-auto" aria-label="Secções do cockpit">
        {SECTIONS.map((s) => (
          <button key={s} onClick={() => setSection(s)} aria-pressed={section === s}
            className={`shrink-0 rounded-lg px-4 py-2 text-sm font-bold transition ${section === s ? "bg-cyan-400/15 text-foreground ring-1 ring-cyan-400/50" : "text-muted-foreground hover:bg-secondary/60"}`}>
            {s}{s === "Paper" && open.length > 0 ? ` (${open.length})` : ""}
          </button>
        ))}
      </nav>

      {!report && <p className="p-6 text-sm text-muted-foreground">A obter velas 1m/5m/15m/30m/1h/4h/1d do feed gratuito…</p>}

      {report && section === "Cockpit" && (
        <div className="grid gap-3 xl:grid-cols-2">
          <section className={card}>
            <h2 className="mb-2 text-sm font-black uppercase tracking-wide">Score ponderado — componentes</h2>
            <ComponentBars report={report} />
            <ul className="mt-3 list-disc space-y-1 pl-5 text-[12.5px] text-muted-foreground">
              {report.reasons.map((r) => <li key={r}>{r}</li>)}
            </ul>
          </section>
          <div className="space-y-3">
            <section className={card}>
              <h2 className="mb-2 text-sm font-black uppercase tracking-wide">Heatmap multi-timeframe</h2>
              <Heatmap report={report} />
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
                {report.timeframes.map((t) => (
                  <div key={t.tf}>
                    <p className={`text-[11px] font-bold ${t.tf === report.primaryTf ? "text-cyan-300" : "text-muted-foreground"}`}>{t.tf}{t.tf === report.primaryTf ? " ★" : ""} · <span className={tone(t.score)}>{signed(t.score)}</span> · {t.structure}</p>
                    <Sparkline candles={(report.candlesByTf[t.tf] ?? []).slice(-60)} />
                  </div>
                ))}
              </div>
            </section>
            {report.plan ? (
              <section className={`${card} ${report.plan.direction === "BUY" ? "border-emerald-400/40" : "border-red-400/40"}`}>
                <h2 className="text-sm font-black uppercase tracking-wide">Plano {report.plan.direction} (paper)</h2>
                <div className="mt-2 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                  <p>Entrada<br /><b className="font-mono">{fmt(report.plan.entry)}</b></p>
                  <p>Stop loss<br /><b className="font-mono text-red-400">{fmt(report.plan.stopLoss)}</b></p>
                  <p>TP1 · R:R {report.plan.riskReward1}<br /><b className="font-mono text-emerald-400">{fmt(report.plan.takeProfit1)}</b></p>
                  <p>TP2 · R:R {report.plan.riskReward2}<br /><b className="font-mono text-emerald-400">{fmt(report.plan.takeProfit2)}</b></p>
                </div>
                <p className="mt-2 text-[12px] text-muted-foreground">{report.plan.basis}</p>
                <p className="text-[12px] font-semibold text-amber-300">Invalidação: {report.plan.invalidation}</p>
                <button onClick={applyPlan} className="mt-3 rounded-lg bg-cyan-400 px-4 py-2 text-sm font-black text-black transition hover:bg-cyan-300">
                  Usar no risco/checklist →
                </button>
              </section>
            ) : (
              <section className={card}>
                <h2 className="text-sm font-black uppercase tracking-wide">Plano</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Sem plano enquanto o veredito for {report.verdict}. Plano (entrada/SL/TP/R:R/invalidação) só aparece com BUY/SELL confirmado por maioria de TFs alinhados, calendário ok e RSI do TF principal fora de extremo.
                </p>
              </section>
            )}
            <section className={card}>
              <h2 className="mb-1 text-sm font-black uppercase tracking-wide">Contexto</h2>
              <p className="text-[12.5px] text-muted-foreground">Sessão: <b className="text-foreground">{report.session.name}</b> — {report.session.note}</p>
              {report.correlations.map((c) => (
                <p key={c.label} className="mt-1 text-[12.5px] text-muted-foreground">
                  Correlação {c.label}: <b className={c.value == null ? "" : Math.abs(c.value) > 0.5 ? "text-cyan-300" : "text-foreground"}>
                    {c.value == null ? "indisponível" : fmt(c.value)}</b> (n={c.n}) — {c.note}
                </p>
              ))}
              <p className="mt-1 text-[12.5px] text-muted-foreground">
                Níveis {report.primaryTf} ★: {report.timeframes.find((t) => t.tf === report.primaryTf)?.levels.map((l) =>
                  `${l.kind === "support" ? "S" : "R"} ${fmt(l.price)} (${signed(l.distancePct, 2)}%, ×${l.touches})`).join(" · ") || "—"}
              </p>
            </section>
          </div>
        </div>
      )}

      {report && section === "Gráficos" && (
        <section className={card}>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <div className="flex gap-1" role="group" aria-label="Timeframe do gráfico">
              {ALL_TF.map((tf) => (
                <button key={tf} onClick={() => setPrimaryTf(tf)} aria-pressed={primaryTf === tf}
                  className={`rounded-md px-3 py-1.5 text-xs font-bold ${primaryTf === tf ? "bg-cyan-400 text-black" : "text-muted-foreground hover:bg-secondary/60"}`}>{tf}</button>
              ))}
            </div>
            <div className="flex gap-1" role="group" aria-label="Velas visíveis">
              {[60, 120, 220].map((r) => (
                <button key={r} onClick={() => setRange(r)} aria-pressed={range === r}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-bold ${range === r ? "bg-zinc-700" : "text-muted-foreground hover:bg-secondary/60"}`}>{r} velas</button>
              ))}
            </div>
            <div className="flex flex-wrap gap-3 text-[12px]">
              {(Object.keys(toggles) as (keyof ChartToggles)[]).map((k) => (
                <label key={k} className="flex items-center gap-1.5">
                  <input type="checkbox" checked={toggles[k]} onChange={(e) => setToggles({ ...toggles, [k]: e.target.checked })} />
                  {{ ema: "EMA", bb: "Bollinger", vwap: "VWAP", levels: "S/R", volume: "Volume" }[k]}
                </label>
              ))}
            </div>
          </div>
          <CandleChartPro candles={chartCandles} levels={chartLevels} toggles={toggles} plan={report.plan} />
          <p className="mt-1 text-[11.5px] text-muted-foreground">
            {symbol === "XAUUSD" ? "Velas PAXGUSDT (proxy do ouro) — o preço spot Gold-API pode diferir do último fecho do proxy." : "Velas BTCUSDT Binance (proxy BTCUSD)."}
            {" "}Score {primaryTf} ★: <b className={tone(report.timeframes.find((t) => t.tf === primaryTf)?.score ?? 0)}>
              {signed(report.timeframes.find((t) => t.tf === primaryTf)?.score ?? 0)}</b> · trocar TF aqui recalcula também veredito e plano.
          </p>
        </section>
      )}

      {report && section === "Sinais" && (
        <div className="space-y-3">
          <section className={card}>
            <h2 className="mb-2 text-sm font-black uppercase tracking-wide">Componentes por timeframe (detalhe auditável)</h2>
            <div className="space-y-3">
              {report.timeframes.map((t) => (
                <details key={t.tf} className={`rounded-lg border p-3 ${t.tf === report.primaryTf ? "border-cyan-400/50" : "border-border/60"}`} open={t.tf === report.primaryTf}>
                  <summary className="cursor-pointer text-sm font-bold">
                    {t.tf}{t.tf === report.primaryTf ? " ★ principal" : ""} · score <span className={tone(t.score)}>{signed(t.score)}</span> · {t.structure} ({t.structureDetail})
                    · RSI {fmt(t.rsi, 1)} · ADX {fmt(t.adx, 1)} · ATR {fmt(t.atr)} ({fmt(t.atrPct, 3)}%, vol {t.volatility.regime})
                  </summary>
                  <ul className="mt-2 space-y-1 text-[12.5px] text-muted-foreground">
                    {t.components.map((c) => (
                      <li key={c.key}><b className="text-foreground">{c.label}</b> ({Math.round(c.weight * 100)}%):{" "}
                        <span className={`font-mono font-bold ${tone(c.value * 100)}`}>{signed(Math.round(c.value * 100))}</span> — {c.detail}</li>
                    ))}
                    <li><b className="text-foreground">Sweeps:</b> {t.sweeps.length
                      ? t.sweeps.map((s) => `${s.kind} @ ${fmt(s.level)} (${new Date(s.at).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })})`).join(" · ")
                      : "nenhum nas últimas 60 velas"}</li>
                    <li><b className="text-foreground">Níveis:</b> {t.levels.map((l) =>
                      `${l.kind === "support" ? "Suporte" : "Resistência"} ${fmt(l.price)} (${signed(l.distancePct, 2)}%, ${l.touches} toques)`).join(" · ") || "—"}</li>
                  </ul>
                </details>
              ))}
            </div>
          </section>
          <section className={card}>
            <h2 className="text-sm font-black uppercase tracking-wide">Backtest histórico (paper, simplificado)</h2>
            <p className="mt-1 text-[12.5px] text-muted-foreground">
              Replay do score deste TF sobre ~1000 velas do proxy gratuito. Sem spread/slippage/comissões/notícias — calibrar, não prometer.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {ALL_TF.map((tf) => (
                <button key={tf} onClick={() => setBtTf(tf)} aria-pressed={btTf === tf}
                  className={`rounded-md px-3 py-1.5 text-xs font-bold ${btTf === tf ? "bg-cyan-400/15 ring-1 ring-cyan-400/50" : "text-muted-foreground hover:bg-secondary/60"}`}>{tf}</button>
              ))}
              <button onClick={runBacktest} disabled={btBusy}
                className="rounded-lg bg-cyan-400 px-4 py-2 text-sm font-black text-black transition hover:bg-cyan-300 disabled:opacity-40">
                {btBusy ? "A correr…" : `Correr backtest ${symbol} ${btTf}`}
              </button>
              {btError && <span className="text-sm font-semibold text-red-400">{btError}</span>}
            </div>
            {bt && (
              <div className="mt-3">
                <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4 lg:grid-cols-7">
                  {[
                    ["Trades", String(bt.trades.length)], ["Win rate", bt.winRate == null ? "—" : `${bt.winRate}%`],
                    ["Total", `${signed(bt.totalR, 2)}R`], ["Expectativa", bt.expectancyR == null ? "—" : `${signed(bt.expectancyR, 2)}R/trade`],
                    ["Max drawdown", `-${fmt(bt.maxDrawdownR)}R`], ["Wins/Losses", `${bt.wins}/${bt.losses}`],
                    ["Velas", String(bt.bars)],
                  ].map(([k, v]) => (
                    <p key={k} className="rounded-lg border border-border/60 p-2">{k}<br /><b className="font-mono">{v}</b></p>
                  ))}
                </div>
                <p className="mt-2 text-[12px] text-muted-foreground">
                  {bt.params} · {bt.source} · {new Date(bt.from).toLocaleDateString("pt-PT")} → {new Date(bt.to).toLocaleDateString("pt-PT")}. {bt.disclaimer}
                </p>
                {bt.trades.length > 0 && (
                  <>
                    <div className="mt-2 max-w-md">
                      <p className="text-[11px] font-bold uppercase text-muted-foreground">Curva de equity (R acumulado)</p>
                      <Sparkline w={420} h={70} candles={bt.trades.reduce<Candle[]>((acc, t, i) => {
                        const prev = acc.at(-1)?.c ?? 0
                        acc.push({ t: t.at, o: prev, h: prev + t.r, l: prev, c: prev + t.r, v: 1 })
                        void i; return acc
                      }, [])} />
                    </div>
                    <div className="mt-2 overflow-x-auto">
                      <table className="w-full min-w-[560px] text-left text-[12.5px]">
                        <thead><tr className="text-muted-foreground"><th className="py-1">Data</th><th>Direção</th><th>Entrada</th><th>Saída</th><th>Resultado</th><th>R</th></tr></thead>
                        <tbody>
                          {bt.trades.slice(-15).reverse().map((t) => (
                            <tr key={t.at} className="border-t border-border/50">
                              <td className="py-1">{new Date(t.at).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</td>
                              <td className={t.direction === "BUY" ? "text-emerald-400" : "text-red-400"}>{t.direction}</td>
                              <td className="font-mono">{fmt(t.entry)}</td><td className="font-mono">{fmt(t.exit)}</td>
                              <td>{t.outcome}</td>
                              <td className={`font-mono font-bold ${t.r >= 0 ? "text-emerald-400" : "text-red-400"}`}>{signed(t.r, 2)}R</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {report && (section === "Risco" || section === "Paper") && (
        <div className="grid gap-3 lg:grid-cols-2">
          <section className={card}>
            <h2 className="mb-2 text-sm font-black uppercase tracking-wide">Risco — calculadora de lote</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div><label className={label} htmlFor="bal">Saldo paper €</label><input id="bal" className={input} inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} /></div>
              <div><label className={label} htmlFor="rp">Risco/trade %</label><input id="rp" className={input} inputMode="decimal" value={riskPct} onChange={(e) => setRiskPct(e.target.value)} /></div>
              <div><label className={label} htmlFor="dl">Limite diário %</label><input id="dl" className={input} inputMode="decimal" value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value)} /></div>
              <div><label className={label} htmlFor="sl">Stop loss</label><input id="sl" className={input} inputMode="decimal" placeholder={price ? String(price) : ""} value={sl} onChange={(e) => setSl(e.target.value)} /></div>
              <div><label className={label} htmlFor="tp">Take profit</label><input id="tp" className={input} inputMode="decimal" value={tp} onChange={(e) => setTp(e.target.value)} /></div>
              <div className="rounded-md border border-border p-2 text-sm">
                <span className={label}>Lote / risco</span>
                <strong>{risk ? `${risk.lot.toFixed(2)} · ${fmt(risk.riskAmount)} €` : "—"}</strong>
                {risk?.rewardRisk != null && <span className="text-muted-foreground"> · R:R {risk.rewardRisk.toFixed(2)}</span>}
              </div>
            </div>
            <p className="mt-2 text-[11.5px] text-muted-foreground">
              Contrato assumido: XAUUSD 1 lote = 100 oz · BTCUSD 1 lote = 1 BTC — confirmar no broker antes de qualquer uso real.
              {report.plan && <> <button onClick={applyPlan} className="font-bold text-cyan-300 underline">Preencher SL/TP do plano {report.plan.direction}</button></>}
            </p>
            {risk?.blockReasons.map((r) => <p key={r} className="mt-1 text-[12.5px] font-semibold text-red-400">⛔ {r}</p>)}
            <fieldset className="mt-3 rounded-md border border-border p-3">
              <legend className="px-1 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Checklist pré-trade (obrigatória)</legend>
              {CHECKS.map((c, i) => (
                <label key={c} className="flex items-center gap-2 py-1 text-sm">
                  <input type="checkbox" checked={checks[i]} onChange={(e) => setChecks(checks.map((v, j) => j === i ? e.target.checked : v))} /> {c}
                </label>
              ))}
            </fieldset>
          </section>
          <section className={card}>
            <h2 className="text-sm font-black uppercase tracking-wide">
              Paper trading · PnL sessão {fmt(sessionPnl)} € · hoje {fmt(dayPnl(trades))} € · losses seguidos {consecutiveLosses(trades)}
            </h2>
            <div className="mt-2 flex flex-wrap gap-2">
              <button disabled={!canPaper || report.verdict !== "BUY"} onClick={() => openPaper("BUY")}
                className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-black text-black transition disabled:opacity-30">BUY paper</button>
              <button disabled={!canPaper || report.verdict !== "SELL"} onClick={() => openPaper("SELL")}
                className="rounded-lg bg-red-500 px-4 py-2 text-sm font-black text-black transition disabled:opacity-30">SELL paper</button>
              {!canPaper && <span className="self-center text-[12px] text-muted-foreground">Só com veredito BUY/SELL, risco válido e checklist completa.</span>}
            </div>
            {open.map((t) => (
              <div key={t.id} className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-border/60 p-2 text-sm">
                <span className={t.direction === "BUY" ? "font-bold text-emerald-400" : "font-bold text-red-400"}>{t.direction}</span>
                <span>{t.symbol} {t.lot} @ {fmt(t.entry)} · SL {fmt(t.stopLoss)}{t.takeProfit ? ` · TP ${fmt(t.takeProfit)}` : ""}</span>
                <span className={(price != null && t.symbol === symbol && paperPnl(t, price) >= 0) ? "font-mono text-emerald-400" : "font-mono text-red-400"}>
                  {price != null && t.symbol === symbol ? `${signed(paperPnl(t, price), 2)} €` : "muda de símbolo para fechar ao preço atual"}
                </span>
                <button disabled={price == null || t.symbol !== symbol} onClick={() => closePaper(t.id)}
                  className="rounded-md border border-border px-2 py-1 text-xs font-bold disabled:opacity-30">Fechar</button>
              </div>
            ))}
            {closed.slice(0, 8).map((t) => (
              <p key={t.id} className="mt-1.5 text-[12.5px] text-muted-foreground">
                {t.closedAt?.slice(0, 16).replace("T", " ")} · {t.direction} {t.symbol} {t.lot} · {fmt(t.entry)} → {fmt(t.exit)} ·{" "}
                <strong className={(t.pnl ?? 0) >= 0 ? "text-emerald-400" : "text-red-400"}>{signed(t.pnl ?? 0, 2)} €</strong>
              </p>
            ))}
            {trades.length === 0 && <p className="mt-2 text-[12.5px] text-muted-foreground">Sem trades paper ainda. Histórico fica neste browser (localStorage).</p>}
          </section>
        </div>
      )}

      {report && section === "Journal" && (
        <section className={card}>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-black uppercase tracking-wide">Journal paper</h2>
            <p className="text-[12.5px] text-muted-foreground">
              {closed.length} fechados · win rate {closed.length ? `${Math.round((closed.filter((t) => (t.pnl ?? 0) > 0).length / closed.length) * 100)}%` : "—"}
              {" "}· PnL total <b className={sessionPnl >= 0 ? "text-emerald-400" : "text-red-400"}>{signed(sessionPnl, 2)} €</b>
              {" "}· média/trade {closed.length ? `${signed(sessionPnl / closed.length, 2)} €` : "—"} (só paper real registado, sem performance inventada)
            </p>
            <button onClick={exportJournal} disabled={!closed.length}
              className="rounded-lg border border-cyan-400/50 px-3 py-1.5 text-xs font-bold text-cyan-300 disabled:opacity-30">Exportar CSV</button>
          </div>
          {closed.length === 0 && <p className="mt-2 text-sm text-muted-foreground">Fecha trades paper para o journal começar. Notas ficam neste browser.</p>}
          <div className="mt-2 space-y-2">
            {closed.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 p-2.5 text-sm">
                <span className="text-muted-foreground">{t.closedAt?.slice(0, 16).replace("T", " ")}</span>
                <span className={t.direction === "BUY" ? "font-bold text-emerald-400" : "font-bold text-red-400"}>{t.direction} {t.symbol}</span>
                <span className="font-mono">{t.lot} · {fmt(t.entry)} → {fmt(t.exit)}</span>
                <strong className={`font-mono ${(t.pnl ?? 0) >= 0 ? "text-emerald-400" : "text-red-400"}`}>{signed(t.pnl ?? 0, 2)} €</strong>
                <input aria-label="Nota do trade" placeholder="Nota: o que correu bem/mal?"
                  className="min-w-48 flex-1 rounded-md border border-border bg-background/60 px-2 py-1 text-sm"
                  value={notes[t.id] ?? ""} onChange={(e) => setNotes({ ...notes, [t.id]: e.target.value })} />
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
