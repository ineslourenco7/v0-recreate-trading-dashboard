"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  CONTRACT_SIZE, SYMBOLS, calcRisk, consecutiveLosses, drawdownStatus,
  initialDrawdownState, normalizeDrawdownState, withUpdatedDayStart,
  type Direction, type DrawdownState, type PaperTrade, type SymbolId,
} from "@/lib/cockpit"
import {
  closeReasonLabel, closeTrade, exposure, lossPause, openAuto,
  openPnl, rMultiple, runAutoCloses, runAutoCycle, timeStopMinutes,
  type AutoEvent, type AutoReport, type AutoSignalStates,
} from "@/lib/autopaper"
import { costModelLabel, entryFill, marketFillCost } from "@/lib/execution"
import { ResultsPanel } from "./results-panel"
import {
  buildTradesCsv, gateDecision, isLegacyScale, lisbonDay, mergeDecisions,
  normalizedPnl, todayLisbon, type DecisionEntry,
} from "@/lib/reports"
import type { BacktestResult, SignalReport, Timeframe } from "@/lib/signals"
import type { Candle } from "@/lib/indicators"
import { CandleChartPro, type ChartToggles } from "./candle-chart-pro"

type Report = SignalReport & { candlesByTf: Partial<Record<Timeframe, Candle[]>> }
type Section = "Cockpit" | "Gráficos" | "Sinais" | "Risco" | "Paper" | "Resultados" | "Journal"
const SECTIONS: Section[] = ["Cockpit", "Gráficos", "Sinais", "Risco", "Paper", "Resultados", "Journal"]
const STORE = "tradingroom-paper-v1"
const NOTES = "tradingroom-journal-notes-v1"
const TF_STORE = "tradingroom-primary-tf-v1"
/** Toggle auto-paper + banca base/risco/piso diário + eventos (neste browser). */
const AUTO_STORE = "tradingroom-autopaper-v1"
/** Registo de decisões/gates do auto (máx. 500, neste browser). */
const DECISIONS_STORE = "tradingroom-decisions-v1"
const ALL_TF: Timeframe[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"]
const CHECKS = ["Plano definido (entrada/SL/TP)", "Sem notícia de alto impacto na janela", "Risco dentro do piso diário", "Estado emocional calmo"]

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
  const [balance, setBalance] = useState("1023.50")
  const [riskPct, setRiskPct] = useState("2")
  // Piso diário fixo: banca de início do dia × 0,94 (reset Europe/Lisbon).
  const [ddState, setDdState] = useState<DrawdownState>(() => initialDrawdownState(new Date()))
  const [sl, setSl] = useState("")
  const [tp, setTp] = useState("")
  const [checks, setChecks] = useState<boolean[]>(CHECKS.map(() => false))
  const [trades, setTrades] = useState<PaperTrade[]>([])
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [btTf, setBtTf] = useState<Timeframe>("15m")
  const [bt, setBt] = useState<(BacktestResult & { symbol: string; tf: string; source: string; from: number; to: number }) | null>(null)
  const [btBusy, setBtBusy] = useState(false)
  const [btError, setBtError] = useState<string | null>(null)
  const [autoEnabled, setAutoEnabled] = useState(false)
  const [autoEvents, setAutoEvents] = useState<AutoEvent[]>([])
  const [decisions, setDecisions] = useState<DecisionEntry[]>([])
  const [alerts, setAlerts] = useState<(AutoEvent & { id: string })[]>([])
  const [alertsEnabled, setAlertsEnabled] = useState(true)
  const alertsEnabledRef = useRef(true)
  useEffect(() => { alertsEnabledRef.current = alertsEnabled }, [alertsEnabled])
  const [autoBlock, setAutoBlock] = useState<string[]>([])
  // Último veredito por símbolo+TF na vela fechada anterior (transição fresca).
  const [signalStates, setSignalStates] = useState<AutoSignalStates>({})
  const [prices, setPrices] = useState<Partial<Record<SymbolId, number>>>({})
  const [hydrated, setHydrated] = useState(false)
  const tradesRef = useRef<PaperTrade[]>([])
  const signalStatesRef = useRef<AutoSignalStates>({})
  const hydratedRef = useRef(false)
  // Equity = banca base + PnL fechado desde a base; piso = início do dia × 0,94.
  const ddStatus = drawdownStatus(trades, ddState)
  const ddRef = useRef(ddState)
  const autoRef = useRef({
    enabled: false, checklistOk: false, balance: 1023.50, riskPct: 2,
    drawdown: ddState,
  })
  useEffect(() => { tradesRef.current = trades }, [trades])
  useEffect(() => { ddRef.current = ddState }, [ddState])
  // Reset diário Europe/Lisbon com a página aberta: dia novo fixa a banca
  // de início na equity então observada e persiste.
  useEffect(() => {
    if (!hydrated || ddStatus.day === ddState.day) return
    setDdState((prev) => withUpdatedDayStart(prev, drawdownStatus(tradesRef.current, prev)))
  }, [hydrated, ddStatus.day, ddState.day])
  useEffect(() => {
    autoRef.current = {
      enabled: autoEnabled, checklistOk: checks.every(Boolean),
      balance: ddStatus.equityEur, riskPct: num(riskPct, 2), drawdown: ddState,
    }
  }, [autoEnabled, checks, riskPct, ddState, ddStatus.equityEur])

  useEffect(() => {
    const id = setTimeout(() => {
      try { setTrades(JSON.parse(localStorage.getItem(STORE) ?? "[]")) } catch { setTrades([]) }
      try { setNotes(JSON.parse(localStorage.getItem(NOTES) ?? "{}")) } catch { setNotes({}) }
      try {
        const savedDecisions = JSON.parse(localStorage.getItem(DECISIONS_STORE) ?? "[]")
        if (Array.isArray(savedDecisions)) setDecisions(savedDecisions.slice(0, 500))
      } catch { setDecisions([]) }
      const savedTf = localStorage.getItem(TF_STORE) as Timeframe | null
      if (savedTf && ALL_TF.includes(savedTf)) setPrimaryTf(savedTf)
      try {
        const saved = JSON.parse(localStorage.getItem(AUTO_STORE) ?? "null")
        if (saved) {
          setAutoEnabled(Boolean(saved.enabled))
          if (!saved.ddFloor) {
            // Migração 2026-12-30: banca composta 1.023,50 €, risco
            // 2%/trade, SEM limite fixo — piso diário fixo de hoje
            // 962,09 € (início do dia × 0,94, reset Europe/Lisbon).
            // PnL fechado antes desta base não volta a contar.
            const fresh = initialDrawdownState(new Date())
            setBalance("1023.50"); setRiskPct("2")
            ddRef.current = fresh; setDdState(fresh)
          } else {
            const restored = normalizeDrawdownState(saved.drawdown, new Date())
            ddRef.current = restored; setDdState(restored)
            setBalance(String(restored.baseEquityEur))
            if (saved.riskPct) setRiskPct(String(saved.riskPct))
          }
          if (Array.isArray(saved.events)) setAutoEvents(saved.events.slice(0, 30))
          if (typeof saved.alertsEnabled === "boolean") setAlertsEnabled(saved.alertsEnabled)
          if (saved.signalStates && typeof saved.signalStates === "object") {
            signalStatesRef.current = saved.signalStates
            setSignalStates(saved.signalStates)
          }
        }
      } catch { /* estado auto ilegível: começa desligado */ }
      hydratedRef.current = true
      setHydrated(true)
    }, 0)
    return () => clearTimeout(id)
  }, [])
  useEffect(() => { if (hydrated) localStorage.setItem(STORE, JSON.stringify(trades)) }, [trades, hydrated])
  useEffect(() => { if (hydrated) localStorage.setItem(NOTES, JSON.stringify(notes)) }, [notes, hydrated])
  useEffect(() => { if (hydrated) localStorage.setItem(DECISIONS_STORE, JSON.stringify(decisions)) }, [decisions, hydrated])
  useEffect(() => { localStorage.setItem(TF_STORE, primaryTf) }, [primaryTf])
  useEffect(() => {
    if (!hydrated) return
    localStorage.setItem(AUTO_STORE, JSON.stringify({
      enabled: autoEnabled, balance, riskPct, drawdown: ddState,
      events: autoEvents.slice(0, 30),
      signalStates, alertsEnabled, bank1000: true, risk2: true, ddFloor: true,
    }))
  }, [autoEnabled, balance, riskPct, ddState, autoEvents, signalStates, alertsEnabled, hydrated])

  const applyAuto = useCallback((result: {
    trades: PaperTrade[]; events: AutoEvent[]; blockReasons?: string[]
    signalStates?: AutoSignalStates; drawdown?: DrawdownState
  }) => {
    tradesRef.current = result.trades
    setTrades(result.trades)
    if (result.drawdown) { ddRef.current = result.drawdown; setDdState(result.drawdown) }
    if (result.events.length) {
      setAutoEvents((ev) => [...result.events].reverse().concat(ev).slice(0, 30))
      if (alertsEnabledRef.current) {
        const fresh = result.events.map((e) => ({ ...e, id: crypto.randomUUID() }))
        setAlerts((a) => [...fresh.reverse(), ...a].slice(0, 5))
        // Notificação do browser só se a utilizadora já deu permissão
        // (pedida no botão dos alertas, nunca automaticamente).
        if (typeof Notification !== "undefined" && Notification.permission === "granted") {
          for (const e of result.events) {
            if (e.kind === "opened" || e.kind === "closed" || e.kind === "partial") {
              try { new Notification("TradingRoom auto-paper", { body: e.text }) } catch { /* sem notificação */ }
            }
          }
        }
      }
    }
    if (result.blockReasons) setAutoBlock(result.blockReasons)
    const nowIso = new Date().toISOString()
    const incoming: DecisionEntry[] = [
      ...result.events.map((e) => ({ at: e.at, kind: e.kind, text: e.text })),
      ...(result.blockReasons ?? []).map((r) => gateDecision(r, nowIso)),
    ]
    if (incoming.length) setDecisions((d) => mergeDecisions(d, incoming))
    if (result.signalStates) {
      signalStatesRef.current = result.signalStates
      setSignalStates(result.signalStates)
    }
  }, [])

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/copilot/analyze?symbol=${symbol}&tf=${primaryTf}`, { cache: "no-store" })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const main: Report = await res.json()
      setReport(main); setError(null)
      // Relatório principal é intra-vela: serve para gerir fechos, nunca abre.
      // Aberturas só vêm do scan (sinal só com velas fechadas).
      let reports: AutoReport[] = [{
        symbol: main.symbol, primaryTf: main.primaryTf, verdict: main.verdict,
        score: main.score, confidence: main.confidence,
        confluence: { aligned: main.confluence.aligned, total: main.confluence.total },
        rsi: main.timeframes.find((t) => t.tf === main.primaryTf)?.rsi ?? null,
        closedCandleAt: null, signalOnClosedCandle: false,
        mock: main.mock, price: main.price, calendar: main.calendar,
        plan: main.plan, updatedAt: main.updatedAt,
        session: main.session.name,
        volatility: (() => {
          const t = main.timeframes.find((x) => x.tf === main.primaryTf)
          return t ? { regime: t.volatility.regime, percentile: t.volatility.percentile, atrPct: t.atrPct } : null
        })(),
        quality: main.quality,
      }]
      // Auto ligado (ou posições auto abertas p/ invalidação): scan simultâneo
      // 1m/5m/15m × XAU/BTC/US100/US30, independente do TF principal.
      if (autoRef.current.enabled || openAuto(tradesRef.current).length > 0) {
        try {
          const r2 = await fetch("/api/copilot/scan", { cache: "no-store" })
          if (r2.ok) {
            const data = await r2.json() as { reports: AutoReport[] }
            if (data.reports?.length) reports = data.reports
          }
        } catch { /* scan falhou: ciclo só com o relatório principal */ }
      }
      setPrices((p) => {
        const next = { ...p }
        for (const r of reports) if (!r.mock && r.price != null) next[r.symbol] = r.price
        return next
      })
      if (!hydratedRef.current) return
      const a = autoRef.current
      applyAuto(runAutoCycle({
        enabled: a.enabled, reports, checklistOk: a.checklistOk,
        settings: { balance: a.balance, riskPct: a.riskPct, drawdown: a.drawdown },
        trades: tradesRef.current, now: new Date(), newId: () => crypto.randomUUID(),
        signalStates: signalStatesRef.current,
      }))
    } catch (e) { setError(e instanceof Error ? e.message : "erro de rede") }
  }, [symbol, primaryTf, applyAuto])
  useEffect(() => {
    const first = setTimeout(refresh, 0)
    const id = setInterval(refresh, 30_000)
    return () => { clearTimeout(first); clearInterval(id) }
  }, [refresh])
  // Ao acabar de carregar o estado guardado, correr já um ciclo auto.
  const refreshRef = useRef(refresh)
  useEffect(() => { refreshRef.current = refresh }, [refresh])
  useEffect(() => { if (hydrated) void refreshRef.current() }, [hydrated])
  // Poll leve de preço (15s) para SL/TP/time-stop de posições abertas,
  // incluindo o símbolo não selecionado. Mock nunca fecha.
  useEffect(() => {
    const id = setInterval(async () => {
      if (!hydratedRef.current || !tradesRef.current.some((t) => !t.closedAt)) return
      try {
        const res = await fetch("/api/price", { cache: "no-store" })
        if (!res.ok) return
        const data = await res.json() as { prices: { symbol: SymbolId; price: number | null; mock: boolean }[] }
        setPrices((p) => {
          const next = { ...p }
          for (const t of data.prices) if (!t.mock && t.price != null) next[t.symbol] = t.price
          return next
        })
        if (openAuto(tradesRef.current).length)
          applyAuto(runAutoCloses(tradesRef.current, data.prices, new Date()))
      } catch { /* sem preço: posições ficam abertas, nada é inventado */ }
    }, 15_000)
    return () => clearInterval(id)
  }, [applyAuto])

  const price = report?.price ?? null
  const risk = useMemo(() => price == null ? null : calcRisk({
    symbol, balance: ddStatus.equityEur, riskPct: num(riskPct, 2), entry: price,
    stopLoss: num(sl, price), takeProfit: tp ? num(tp) : undefined,
    drawdown: {
      blocked: ddStatus.blocked, equityEur: ddStatus.equityEur,
      dayStartEquityEur: ddStatus.dayStartEquityEur, floorEur: ddStatus.floorEur,
    },
    // Pausa de 2 losses vale no dia; no dia seguinte retoma (igual ao auto).
    consecutiveLosses: lossPause(trades, new Date()) ? consecutiveLosses(trades) : 0,
  }), [symbol, riskPct, sl, tp, price, trades,
    ddStatus.equityEur, ddStatus.blocked, ddStatus.floorEur, ddStatus.dayStartEquityEur])

  const open = trades.filter((t) => !t.closedAt)
  const closed = trades.filter((t) => t.closedAt)
  const sessionPnl = Math.round(closed.reduce((s, t) => s + (normalizedPnl(t) ?? 0), 0) * 100) / 100
  const todayNormPnl = Math.round(closed
    .filter((t) => t.closedAt && lisbonDay(t.closedAt) === todayLisbon())
    .reduce((s, t) => s + (normalizedPnl(t) ?? 0), 0) * 100) / 100
  const slotTaken = open.some((t) => t.symbol === symbol && (t.timeframe === primaryTf || !t.timeframe))
  const canPaper = Boolean(report && price != null && risk && !risk.blocked && !ddStatus.blocked
    && checks.every(Boolean)
    && (report.verdict === "BUY" || report.verdict === "SELL") && !slotTaken)
  const priceFor = (s: SymbolId) => (s === symbol && price != null ? price : prices[s] ?? null)
  const autoSettings = { balance: ddStatus.equityEur, riskPct: num(riskPct, 2), drawdown: ddState }
  const pausedNow = lossPause(trades, new Date())
  const floorBlockedNow = ddStatus.blocked

  function applyPlan() {
    if (!report?.plan) return
    setSl(String(Math.round(report.plan.stopLoss * 100) / 100))
    setTp(String(Math.round(report.plan.takeProfit1 * 100) / 100))
    setSection("Risco")
  }
  function openPaper(direction: Direction) {
    if (price == null || !risk || ddStatus.blocked) return
    const stopLoss = num(sl, price)
    const fill = entryFill(symbol, direction, price)
    setTrades((t) => [{
      id: crypto.randomUUID(), symbol, direction, lot: risk.lot, entry: fill,
      stopLoss, takeProfit: tp ? num(tp) : null,
      takeProfit2: report?.plan?.direction === direction ? report.plan.takeProfit2 : null,
      initialStopLoss: stopLoss, originalLot: risk.lot, partialTaken: false,
      realizedPnl: 0, breakevenAt: null, peakPrice: price,
      costsEur: Math.round(marketFillCost(symbol) * CONTRACT_SIZE[symbol] * risk.lot * 100) / 100,
      openedAt: new Date().toISOString(), closedAt: null, exit: null, pnl: null,
      timeframe: primaryTf, auto: false, score: report?.score,
      confidence: report?.confidence,
      riskAmount: Math.round((Math.abs(fill - stopLoss) + marketFillCost(symbol)) * CONTRACT_SIZE[symbol] * risk.lot * 100) / 100,
      rMultiple: null, closeReason: null, bankEur: ddStatus.equityEur,
      gateSummary: `manual · checklist completa · veredito ${report?.verdict ?? "?"} score ${report?.score ?? "?"} · confiança ${report?.confidence ?? "?"} · equity ${ddStatus.equityEur} € · risco ${riskPct}% · banca início dia ${ddStatus.dayStartEquityEur} € · piso diário ${ddStatus.floorEur} €${report?.plan?.invalidation ? ` · invalidação: ${report.plan.invalidation}` : ""}`,
    }, ...t])
    // Com auto ligado a checklist mantém-se (senão o auto parava de abrir).
    if (!autoEnabled) setChecks(CHECKS.map(() => false))
    setSection("Paper")
  }
  function closePaper(id: string) {
    setTrades((ts) => ts.map((t) => {
      if (t.id !== id || t.closedAt) return t
      const p = priceFor(t.symbol)
      return p == null ? t : closeTrade(t, p, "manual", new Date())
    }))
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
    const blob = new Blob([buildTradesCsv(trades, notes)], { type: "text/csv" })
    const a = document.createElement("a")
    a.href = URL.createObjectURL(blob); a.download = "registo-paper-banca1000.csv"; a.click()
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
              {report?.quality && (
                <span className={`ml-2 rounded-full border px-2 py-0.5 font-bold ${report.quality.grade === "A" ? "border-emerald-400/60 text-emerald-300" : report.quality.grade === "B" ? "border-cyan-400/60 text-cyan-300" : "border-red-400/60 text-red-300"}`}
                  title={report.quality.issues.join(" ") || "Sem problemas detetados no feed/proxy."}>
                  FEED {report.quality.grade} {report.quality.score}/100
                </span>
              )}
            </p>
            <p className="text-[11.5px] text-muted-foreground">
              Sem MT5 ligado — só paper. Sinais são leitura probabilística transparente, sem promessa de resultado.
              {report && <> Atualizado {new Date(report.updatedAt).toLocaleTimeString("pt-PT")}.</>}
            </p>
            <button onClick={() => setSection("Paper")} aria-pressed={autoEnabled}
              className={`mt-1.5 rounded-full border px-2.5 py-1 text-[11px] font-black tracking-wide transition ${autoEnabled ? "border-emerald-400/60 bg-emerald-400/10 text-emerald-300" : "border-border text-muted-foreground hover:bg-secondary/60"}`}>
              AUTO-PAPER {autoEnabled ? "LIGADO" : "DESLIGADO"}
              {openAuto(trades).length > 0 ? ` · ${openAuto(trades).length} posição(ões) auto aberta(s)` : ""}
              {pausedNow ? " · PAUSA (2 losses)" : floorBlockedNow ? " · PISO DIÁRIO" : ""}
            </button>
          </div>
          {report && <Gauge score={report.score} />}
          {report && <Donut value={report.confidence} label="confiança (concordância TFs, não prob. de ganho)" />}
          <div className="flex gap-1" role="group" aria-label="Símbolo">
            {SYMBOLS.map((s) => (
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

      {/* Alertas de abertura/fecho/gestão auto */}
      {alerts.length > 0 && (
        <div className="space-y-1.5" role="alert" aria-live="polite">
          {alerts.map((a) => (
            <div key={a.id} className={`flex items-start gap-2 rounded-xl border p-3 text-[13px] font-semibold ${
              a.kind === "opened" ? "border-cyan-400/50 bg-cyan-400/10"
              : a.kind === "closed" ? "border-amber-400/50 bg-amber-400/10"
              : "border-emerald-400/50 bg-emerald-400/10"}`}>
              <span aria-hidden>{a.kind === "opened" ? "🟢" : a.kind === "closed" ? "🏁" : "🛡️"}</span>
              <p className="flex-1">{a.text}
                <span className="ml-2 font-normal text-muted-foreground">
                  {new Date(a.at).toLocaleTimeString("pt-PT")}
                </span>
              </p>
              <button onClick={() => setAlerts((x) => x.filter((y) => y.id !== a.id))}
                aria-label="Fechar alerta" className="rounded px-1.5 font-black text-muted-foreground hover:bg-secondary/60">×</button>
            </div>
          ))}
        </div>
      )}

      {/* Secções */}
      <nav className="flex gap-1 overflow-x-auto" aria-label="Secções do cockpit">
        {SECTIONS.map((s) => (
          <button key={s} onClick={() => setSection(s)} aria-pressed={section === s}
            className={`shrink-0 rounded-lg px-4 py-2 text-sm font-bold transition ${section === s ? "bg-cyan-400/15 text-foreground ring-1 ring-cyan-400/50" : "text-muted-foreground hover:bg-secondary/60"}`}>
            {s}{s === "Paper" && open.length > 0 ? ` (${open.length})` : ""}
          </button>
        ))}
      </nav>

      {!report && section !== "Resultados" && <p className="p-6 text-sm text-muted-foreground">A obter velas 1m/5m/15m/30m/1h/4h/1d do feed gratuito…</p>}

      {section === "Resultados" && (
        <ResultsPanel trades={trades} decisions={decisions} notes={notes}
          prices={Object.fromEntries(SYMBOLS.map((s) => [s, priceFor(s)]))} />
      )}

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
              {report.quality && (
                <p className="mt-1 text-[12.5px] text-muted-foreground">
                  Qualidade do feed/proxy: <b className="text-foreground">grau {report.quality.grade} ({report.quality.score}/100)</b>
                  {report.quality.proxyDivergencePct != null && <> · divergência spot↔proxy {fmt(report.quality.proxyDivergencePct, 3)}%</>}
                  {report.quality.proxySpreadBps != null && <> · spread do proxy {fmt(report.quality.proxySpreadBps, 1)} bps</>}
                  {report.quality.staleMinutes != null && <> · atraso velas auto {fmt(report.quality.staleMinutes, 1)} min</>}
                  {report.quality.issues.length > 0
                    ? <> · {report.quality.issues.join(" ")}</>
                    : <> · sem problemas detetados.</>}
                  {" "}Auto só abre com grau A/B.
                </p>
              )}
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
            {symbol === "XAUUSD" ? "Velas PAXGUSDT (proxy do ouro) — o preço spot Gold-API pode diferir do último fecho do proxy."
              : symbol === "BTCUSD" ? "Velas BTCUSDT Binance (proxy BTCUSD)."
              : `Velas ${symbol === "US100" ? "^NDX Nasdaq-100" : "^DJI Dow Jones"} cash via Yahoo (proxy assinalado; só sessão NY 09:30–16:00 ET, volume intraday 0).`}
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
            <h2 className="text-sm font-black uppercase tracking-wide">Backtest walk-forward (paper, com custos)</h2>
            <p className="mt-1 text-[12.5px] text-muted-foreground">
              Replay do score deste TF sobre ~1000 velas do proxy, transição fresca a |score| ≥ 55 (limiar do auto),
              com spread/slippage simulados e 4 folds sequenciais para ver estabilidade entre regimes.
              Score de um só TF — não replica confluência/calendário/gestão do auto. Calibrar, não prometer.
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
                <p className="mt-2 text-[12px] font-semibold text-amber-300">Amostra: {bt.sample.verdict}</p>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full min-w-[560px] text-left text-[12.5px]">
                    <thead><tr className="text-muted-foreground">
                      <th className="py-1">Fold walk-forward</th><th>Período</th><th>Trades</th>
                      <th>Winrate</th><th>Total</th><th>Expectativa</th><th>Max DD</th>
                    </tr></thead>
                    <tbody>
                      {bt.folds.map((f) => (
                        <tr key={f.fold} className="border-t border-border/50">
                          <td className="py-1 font-bold">{f.fold}/4</td>
                          <td>{f.from ? new Date(f.from).toLocaleDateString("pt-PT") : "—"} → {f.to ? new Date(f.to).toLocaleDateString("pt-PT") : "—"}</td>
                          <td>{f.trades}</td>
                          <td>{f.winRate == null ? "—" : `${f.winRate}%`}</td>
                          <td className={`font-mono font-bold ${f.totalR >= 0 ? "text-emerald-400" : "text-red-400"}`}>{signed(f.totalR, 2)}R</td>
                          <td className="font-mono">{f.expectancyR == null ? "—" : `${signed(f.expectancyR, 2)}R`}</td>
                          <td className="font-mono text-red-300">-{fmt(f.maxDrawdownR)}R</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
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
        <div className="space-y-3">
        <section className={`${card} ${autoEnabled ? "border-emerald-400/40" : ""}`}>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-black uppercase tracking-wide">Auto-paper — trades simulados automáticos</h2>
            <button onClick={() => setAutoEnabled(!autoEnabled)} aria-pressed={autoEnabled}
              className={`rounded-lg px-4 py-2 text-sm font-black transition ${autoEnabled ? "bg-red-500 text-black hover:bg-red-400" : "bg-emerald-500 text-black hover:bg-emerald-400"}`}>
              {autoEnabled ? "Desligar auto-paper" : "Ligar auto-paper"}
            </button>
            <span className={`text-[12px] font-bold ${autoEnabled ? "text-emerald-300" : "text-muted-foreground"}`}>
              {autoEnabled ? "A seguir XAUUSD + BTCUSD + US100 + US30 em 1m/5m/15m em simultâneo" : "Desligado — nada abre sozinho"}
            </span>
          </div>
          <p className="mt-2 text-[12.5px] text-muted-foreground">
            Ligado, segue em simultâneo 1m/5m/15m em XAUUSD, BTCUSD, US100 e US30 (independente do TF principal do gráfico;
            índices só abrem na sessão cash NY seg–sex 09:30–16:00 ET, fora dela o índice cash está parado e não abre)
            e abre sozinho SÓ em transição fresca para BUY/SELL forte confirmada por fecho de vela do TF
            (sinal já contínuo não abre tarde — não perseguir), com |score| ≥ 55, confiança ≥ 65,
            maioria dos TFs alinhada, RSI fora de extremo (BUY &lt; 70, SELL &gt; 30), preço a ≤ 0,15R da entrada,
            plano/risco/checklist ok, calendário sem notícia, sessão/volatilidade ok
            (ouro fora de sessão não abre; Ásia só 15m forte; índices fora da sessão cash NY não abrem; volatilidade extrema nunca)
            e qualidade do feed/proxy grau A/B — máx. 1 posição por símbolo+TF, nunca direções
            opostas no mesmo símbolo.
            Caps de exposição: risco agregado ≤ 4× risco/trade e por símbolo
            ≤ 2× risco/trade (conta também manuais; prioridade 15m → 5m → 1m) — se o cap restante
            for menor, o lote é reduzido em vez de duplicar exposição 1m+5m+15m ao tamanho inteiro.
            Fills com spread/slippage simulados por símbolo (ex. {symbol}: {costModelLabel(symbol)}) —
            custo &gt; 0,2R do stop bloqueia. Gestão: a +1R SL para breakeven e trailing a 1R do melhor
            preço; no TP1 fecha 50% e o resto vai protegido para o TP2. Fecha ainda por SL/TP,
            invalidação ou time-stop (48 velas do TF, máx. 7 dias), registando PnL/R no journal.
            Pausa após 2 losses seguidos (retoma no dia seguinte).
            Piso diário FIXO = banca de início do dia × 0,94 (reset Europe/Lisbon): equity ≤ piso
            bloqueia novas entradas auto/manual nesse dia — subir intradia não sobe o piso
            (início 1.000 € → piso 940 € todo o dia, mesmo subindo a 1.100 €) e não há limite
            de lucro/TP diário. Posições abertas continuam vigiadas. Mock nunca abre nem fecha.
            <b className="text-foreground"> Sem MT5 real — só simulação.</b> Desligar trava aberturas novas;
            posições auto abertas continuam a ser geridas até fechar (ou fecha à mão abaixo).
          </p>
          <div className="mt-2 space-y-1 text-[12.5px]">
            {autoEnabled && !checks.every(Boolean) && (
              <p className="font-semibold text-amber-300">⚠ Checklist pré-trade incompleta — o auto não abre até marcares os 4 itens abaixo (a checklist é por sessão, não fica guardada).</p>
            )}
            {pausedNow && <p className="font-semibold text-red-400">⛔ Pausa após 2 losses consecutivos — novas aberturas só no dia seguinte.</p>}
            {floorBlockedNow && <p className="font-semibold text-red-400">⛔ Piso diário atingido: equity {fmt(ddStatus.equityEur)} € ≤ piso {fmt(ddStatus.floorEur)} € (94% do início do dia {fmt(ddStatus.dayStartEquityEur)} €) — novas entradas bloqueadas hoje; abertas continuam vigiadas; reset amanhã (Europe/Lisbon).</p>}
            {autoEnabled && autoBlock.length === 0 && (
              <p className="text-muted-foreground">À espera de transição fresca BUY/SELL em fecho de vela 1m/5m/15m…</p>
            )}
            {autoEnabled && autoBlock.length > 0 && (
              <ul className="space-y-0.5">
                {autoBlock.map((b) => <li key={b} className="text-amber-300">⏳ {b}</li>)}
              </ul>
            )}
          </div>
          {(() => {
            const exp = exposure(trades, autoSettings)
            return (
              <p className="mt-2 text-[12.5px] text-muted-foreground">
                Exposição aberta: <b className="text-foreground">{fmt(exp.aggregateRisk)} €</b> / cap agregado {fmt(exp.aggregateCap)} €
                {" "}· {SYMBOLS.map((s) => `${s} ${fmt(exp.bySymbol[s])} €`).join(" · ")} / cap por símbolo {fmt(exp.symbolCap)} €
                {" "}· {exp.openCount} posição(ões) aberta(s) (auto+manual; SL em breakeven/trailing conta ≈0)
              </p>
            )
          })()}
          <div className={`mt-2 grid grid-cols-2 gap-2 text-[12.5px] sm:grid-cols-5 ${floorBlockedNow ? "text-red-300" : ""}`}
            aria-label="Piso diário fixo">
            {[
              ["Equity (fechado)", `${fmt(ddStatus.equityEur)} €`],
              [`Banca início dia ${ddStatus.day}`, `${fmt(ddStatus.dayStartEquityEur)} €`],
              ["Piso fixo hoje (×0,94)", `${fmt(ddStatus.floorEur)} €`],
              ["Distância ao piso", `${fmt(ddStatus.distanceEur)} € (${fmt(ddStatus.distancePct)}%)`],
              ["Queda desde início", `${fmt(ddStatus.drawdownPct)}%`],
            ].map(([k, v]) => (
              <p key={k} className="rounded-lg border border-border/60 p-2">
                <span className="block text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground">{k}</span>
                <b className="font-mono">{v}</b>
              </p>
            ))}
          </div>
          <p className="mt-1 text-[11.5px] text-muted-foreground">
            Equity = banca base {fmt(ddStatus.baseEquityEur)} € + PnL fechado desde a base ({signed(ddStatus.closedPnlEur, 2)} €;
            legado anterior à base não duplica). Risco/trade {riskPct}% da equity. Sem limite de lucro diário.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px]">
            <label className="flex items-center gap-1.5 font-semibold">
              <input type="checkbox" checked={alertsEnabled} onChange={(e) => setAlertsEnabled(e.target.checked)} />
              Alertas de abertura/fecho na página
            </label>
            <button
              onClick={async () => {
                if (typeof Notification === "undefined") return
                if (Notification.permission === "default") await Notification.requestPermission()
                setAlertsEnabled(true)
              }}
              className="rounded-md border border-border px-2 py-1 text-xs font-bold hover:bg-secondary/60">
              {typeof Notification !== "undefined" && Notification.permission === "granted"
                ? "Notificações do browser ativas"
                : "Ativar notificações do browser"}
            </button>
            <span className="text-muted-foreground">Alertas só com a página aberta; sem servidor de push.</span>
          </div>
          {openAuto(trades).length > 0 && (
            <div className="mt-2 space-y-1.5">
              {openAuto(trades).map((t) => {
                const p = priceFor(t.symbol)
                const deadline = new Date(new Date(t.openedAt).getTime() + timeStopMinutes(t.timeframe ?? "15m") * 60_000)
                return (
                  <p key={t.id} className="rounded-lg border border-border/60 p-2 text-[12.5px]">
                    <b className={t.direction === "BUY" ? "text-emerald-400" : "text-red-400"}>{t.direction} {t.symbol} {t.timeframe}</b>
                    {" "}{t.lot}{t.originalLot && t.originalLot !== t.lot ? `/${t.originalLot}` : ""} @ {fmt(t.entry)} · SL {fmt(t.stopLoss)}
                    {t.breakevenAt ? " (BE/trailing)" : ""} · TP {fmt(t.takeProfit)}
                    {t.partialTaken ? ` · parcial realizado ${signed(t.realizedPnl ?? 0, 2)} €` : ""}
                    {" "}· risco inicial {fmt(t.riskAmount)} € · custos sim. {fmt(t.costsEur)} €
                    {p != null && <> · agora {fmt(p)} (<b className={openPnl(t, p) >= 0 ? "text-emerald-400" : "text-red-400"}>{signed(openPnl(t, p), 2)} €</b>)</>}
                    {" "}· time-stop {deadline.toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                  </p>
                )
              })}
            </div>
          )}
          {autoEvents.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-[12px] text-muted-foreground">
              {autoEvents.slice(0, 8).map((e, i) => (
                <li key={`${e.at}-${i}`}>{new Date(e.at).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} · {e.text}</li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[11.5px] text-muted-foreground">
            Estado guardado neste browser (localStorage): toggle, banca base/risco/piso diário (dia + banca de início), trades, journal, eventos
            e último veredito por símbolo+TF (para detetar transição fresca; sem registo anterior não abre).
            O auto só corre com esta página aberta; movimentos entre polls (~15–30s) podem não ser apanhados
            (peak/trailing só vê preços observados). Custos são pressupostos simulados, não cotação do broker.
            Outro browser/dispositivo tem estado separado.
          </p>
        </section>
        <div className="grid gap-3 lg:grid-cols-2">
          <section className={card}>
            <h2 className="mb-2 text-sm font-black uppercase tracking-wide">Risco — calculadora de lote</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div><label className={label} htmlFor="bal">Banca base € (âncora)</label>
                <input id="bal" className={input} inputMode="decimal" value={balance}
                  onChange={(e) => setBalance(e.target.value)}
                  onBlur={() => {
                    const v = num(balance)
                    if (v > 0 && v !== ddState.baseEquityEur) {
                      const fresh = initialDrawdownState(new Date(), v)
                      ddRef.current = fresh; setDdState(fresh)
                    } else setBalance(String(ddState.baseEquityEur))
                  }} /></div>
              <div><label className={label} htmlFor="rp">Risco/trade % equity</label><input id="rp" className={input} inputMode="decimal" value={riskPct} onChange={(e) => setRiskPct(e.target.value)} /></div>
              <div className="rounded-md border border-border p-2 text-sm">
                <span className={label}>Piso fixo hoje</span>
                <strong className={floorBlockedNow ? "text-red-400" : ""}>{fmt(ddStatus.floorEur)} €</strong>
                <span className="text-muted-foreground"> · equity {fmt(ddStatus.equityEur)} €</span>
              </div>
              <div><label className={label} htmlFor="sl">Stop loss</label><input id="sl" className={input} inputMode="decimal" placeholder={price ? String(price) : ""} value={sl} onChange={(e) => setSl(e.target.value)} /></div>
              <div><label className={label} htmlFor="tp">Take profit</label><input id="tp" className={input} inputMode="decimal" value={tp} onChange={(e) => setTp(e.target.value)} /></div>
              <div className="rounded-md border border-border p-2 text-sm">
                <span className={label}>Lote / risco</span>
                <strong>{risk ? `${risk.lot.toFixed(2)} · ${fmt(risk.riskAmount)} €` : "—"}</strong>
                {risk?.rewardRisk != null && <span className="text-muted-foreground"> · R:R {risk.rewardRisk.toFixed(2)}</span>}
              </div>
            </div>
            <p className="mt-2 text-[11.5px] text-muted-foreground">
              Alterar a banca base reinicia a âncora e o piso de hoje (PnL anterior deixa de contar na equity).
              Contrato assumido: XAUUSD 1 lote = 100 oz · BTCUSD 1 lote = 1 BTC · US100/US30 1 lote = 1 unidade do índice
              (1 ponto = 1 $/lote) — confirmar na especificação do símbolo no broker antes de qualquer uso real (índices variam por broker).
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
              Paper trading · PnL sessão {fmt(sessionPnl)} € norm. banca1000 · hoje {fmt(todayNormPnl)} € norm. · losses seguidos {consecutiveLosses(trades)}
            </h2>
            <div className="mt-2 flex flex-wrap gap-2">
              <button disabled={!canPaper || report.verdict !== "BUY"} onClick={() => openPaper("BUY")}
                className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-black text-black transition disabled:opacity-30">BUY paper</button>
              <button disabled={!canPaper || report.verdict !== "SELL"} onClick={() => openPaper("SELL")}
                className="rounded-lg bg-red-500 px-4 py-2 text-sm font-black text-black transition disabled:opacity-30">SELL paper</button>
              {!canPaper && <span className="self-center text-[12px] text-muted-foreground">
                {floorBlockedNow ? "Piso diário atingido — novas entradas manuais bloqueadas hoje (abertas continuam vigiadas)."
                  : slotTaken ? `Já há posição aberta em ${symbol} ${primaryTf} (máx. 1 por símbolo+TF).` : "Só com veredito BUY/SELL, risco válido e checklist completa."}
              </span>}
            </div>
            {open.map((t) => {
              const p = priceFor(t.symbol)
              return (
                <div key={t.id} className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-border/60 p-2 text-sm">
                  <span className={t.direction === "BUY" ? "font-bold text-emerald-400" : "font-bold text-red-400"}>{t.direction}</span>
                  <span>{t.symbol} {t.timeframe ?? ""}{t.auto ? " · AUTO" : ""} {t.lot} @ {fmt(t.entry)} · SL {fmt(t.stopLoss)}{t.takeProfit ? ` · TP ${fmt(t.takeProfit)}` : ""}</span>
                  <span className={(p != null && openPnl(t, p) >= 0) ? "font-mono text-emerald-400" : "font-mono text-red-400"}>
                    {p != null ? `${signed(openPnl(t, p), 2)} €` : "sem preço real agora"}
                  </span>
                  <button disabled={p == null} onClick={() => closePaper(t.id)}
                    className="rounded-md border border-border px-2 py-1 text-xs font-bold disabled:opacity-30">Fechar</button>
                </div>
              )
            })}
            {closed.slice(0, 8).map((t) => {
              const r = rMultiple(t)
              return (
                <p key={t.id} className="mt-1.5 text-[12.5px] text-muted-foreground">
                  {t.closedAt?.slice(0, 16).replace("T", " ")} · {t.direction} {t.symbol} {t.timeframe ?? ""}{t.auto ? " AUTO" : ""} {t.lot} · {fmt(t.entry)} → {fmt(t.exit)} ·{" "}
                  <strong className={(normalizedPnl(t) ?? 0) >= 0 ? "text-emerald-400" : "text-red-400"}>{signed(normalizedPnl(t) ?? 0, 2)} € norm.</strong>
                  {isLegacyScale(t) && <span className="ml-1 rounded-full border border-amber-400/60 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">legado ÷10</span>}
                  {r != null && <> · {signed(r, 2)}R</>}{t.closeReason ? <> · {closeReasonLabel(t.closeReason)}</> : null}
                </p>
              )
            })}
            {trades.length === 0 && <p className="mt-2 text-[12.5px] text-muted-foreground">Sem trades paper ainda. Histórico fica neste browser (localStorage).</p>}
          </section>
        </div>
        </div>
      )}

      {report && section === "Journal" && (
        <section className={card}>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-black uppercase tracking-wide">Journal paper</h2>
            <p className="text-[12.5px] text-muted-foreground">
              {closed.length} fechados ({closed.filter((t) => t.auto).length} auto) · win rate {closed.length ? `${Math.round((closed.filter((t) => (t.pnl ?? 0) > 0).length / closed.length) * 100)}%` : "—"}
              {" "}· PnL total normalizado banca1000 <b className={sessionPnl >= 0 ? "text-emerald-400" : "text-red-400"}>{signed(sessionPnl, 2)} €</b>
              {" "}· total {signed(closed.reduce((s, t) => s + (rMultiple(t) ?? 0), 0), 2)}R
              {" "}· média/trade {closed.length ? `${signed(sessionPnl / closed.length, 2)} €` : "—"} (só paper real registado, sem performance inventada)
            </p>
            <button onClick={exportJournal} disabled={!closed.length}
              className="rounded-lg border border-cyan-400/50 px-3 py-1.5 text-xs font-bold text-cyan-300 disabled:opacity-30">Exportar CSV</button>
          </div>
          {closed.length === 0 && <p className="mt-2 text-sm text-muted-foreground">Fecha trades paper para o journal começar. Notas ficam neste browser.</p>}
          <div className="mt-2 space-y-2">
            {closed.map((t) => {
              const r = rMultiple(t)
              return (
              <div key={t.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 p-2.5 text-sm">
                <span className="text-muted-foreground">{t.closedAt?.slice(0, 16).replace("T", " ")}</span>
                <span className={t.direction === "BUY" ? "font-bold text-emerald-400" : "font-bold text-red-400"}>{t.direction} {t.symbol} {t.timeframe ?? ""}{t.auto ? " AUTO" : ""}</span>
                <span className="font-mono">{t.lot} · {fmt(t.entry)} → {fmt(t.exit)}</span>
                <strong className={`font-mono ${(normalizedPnl(t) ?? 0) >= 0 ? "text-emerald-400" : "text-red-400"}`}>{signed(normalizedPnl(t) ?? 0, 2)} € norm.</strong>
                {isLegacyScale(t) && <span className="rounded-full border border-amber-400/60 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">legado escala 10000 ÷10 (bruto {signed(t.pnl ?? 0, 2)} €)</span>}
                {r != null && <span className={`font-mono font-bold ${r >= 0 ? "text-emerald-400" : "text-red-400"}`}>{signed(r, 2)}R</span>}
                {t.closeReason && <span className="text-[12px] text-muted-foreground">{closeReasonLabel(t.closeReason)}</span>}
                <input aria-label="Nota do trade" placeholder="Nota: o que correu bem/mal?"
                  className="min-w-48 flex-1 rounded-md border border-border bg-background/60 px-2 py-1 text-sm"
                  value={notes[t.id] ?? ""} onChange={(e) => setNotes({ ...notes, [t.id]: e.target.value })} />
              </div>
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
}
