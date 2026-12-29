"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  calcRisk, consecutiveLosses, dayPnl, paperPnl,
  type Analysis, type Direction, type PaperTrade, type SymbolId,
} from "@/lib/cockpit"

const STORE = "tradingroom-paper-v1"
const CHECKS = ["Plano definido (entrada/SL/TP)", "Sem notícia de alto impacto na janela", "Risco dentro do limite", "Estado emocional calmo"]

const verdictStyle: Record<string, string> = {
  BUY: "bg-emerald-400 text-black", SELL: "bg-red-400 text-black",
  WAIT: "bg-amber-400 text-black", BLOCKED: "bg-zinc-600 text-white",
}

function num(v: string, fallback = 0) { const n = Number(v.replace(",", ".")); return Number.isFinite(n) ? n : fallback }
const fmt = (n: number | null, d = 2) => n == null ? "—" : n.toLocaleString("pt-PT", { minimumFractionDigits: d, maximumFractionDigits: d })

export function CockpitLive() {
  const [symbol, setSymbol] = useState<SymbolId>("XAUUSD")
  const [analysis, setAnalysis] = useState<Analysis | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [balance, setBalance] = useState("10000")
  const [riskPct, setRiskPct] = useState("1")
  const [dailyLimit, setDailyLimit] = useState("3")
  const [sl, setSl] = useState("")
  const [tp, setTp] = useState("")
  const [checks, setChecks] = useState<boolean[]>(CHECKS.map(() => false))
  const [trades, setTrades] = useState<PaperTrade[]>([])

  useEffect(() => {
    const id = setTimeout(() => {
      try { setTrades(JSON.parse(localStorage.getItem(STORE) ?? "[]")) } catch { setTrades([]) }
    }, 0)
    return () => clearTimeout(id)
  }, [])
  useEffect(() => { localStorage.setItem(STORE, JSON.stringify(trades)) }, [trades])

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/copilot/analyze?symbol=${symbol}`, { cache: "no-store" })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setAnalysis(await res.json()); setError(null)
    } catch (e) { setError(e instanceof Error ? e.message : "erro de rede") }
  }, [symbol])

  useEffect(() => {
    const first = setTimeout(refresh, 0)
    const id = setInterval(refresh, 30_000)
    return () => { clearTimeout(first); clearInterval(id) }
  }, [refresh])

  const price = analysis?.price ?? null
  const risk = useMemo(() => price == null ? null : calcRisk({
    symbol, balance: num(balance), riskPct: num(riskPct, 1), entry: price,
    stopLoss: num(sl, price), takeProfit: tp ? num(tp) : undefined,
    dailyLimitPct: num(dailyLimit, 3), dayPnl: dayPnl(trades), consecutiveLosses: consecutiveLosses(trades),
  }), [symbol, balance, riskPct, dailyLimit, sl, tp, price, trades])

  const open = trades.filter((t) => !t.closedAt)
  const closed = trades.filter((t) => t.closedAt)
  const sessionPnl = Math.round(closed.reduce((s, t) => s + (t.pnl ?? 0), 0) * 100) / 100
  const canPaper = Boolean(analysis && price != null && risk && !risk.blocked && checks.every(Boolean)
    && (analysis.verdict === "BUY" || analysis.verdict === "SELL"))

  function openPaper(direction: Direction) {
    if (price == null || !risk) return
    setTrades((t) => [{
      id: crypto.randomUUID(), symbol, direction, lot: risk.lot, entry: price,
      stopLoss: num(sl, price), takeProfit: tp ? num(tp) : null,
      openedAt: new Date().toISOString(), closedAt: null, exit: null, pnl: null,
    }, ...t])
    setChecks(CHECKS.map(() => false))
  }
  function closePaper(id: string) {
    if (price == null) return
    setTrades((ts) => ts.map((t) => t.id === id && !t.closedAt
      ? { ...t, closedAt: new Date().toISOString(), exit: price, pnl: paperPnl(t, price) } : t))
  }

  const input = "w-full rounded-md border border-border bg-background/60 px-2 py-1.5 text-sm"
  const label = "block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"

  return (
    <section className="mb-3 rounded-xl border border-primary/30 bg-panel/60 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className={`rounded-md px-3 py-1 text-base font-black ${verdictStyle[analysis?.verdict ?? "WAIT"]}`}>
          {analysis?.verdict ?? "…"}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Posso operar agora? {symbol} · {fmt(price, symbol === "XAUUSD" ? 2 : 1)}
            {analysis?.change24hPct != null && <span className={analysis.change24hPct >= 0 ? " text-emerald-400" : " text-red-400"}> {analysis.change24hPct >= 0 ? "+" : ""}{analysis.change24hPct.toFixed(2)}% 24h</span>}
          </p>
          <p className="text-[12px] text-muted-foreground">
            Score {analysis?.score ?? "—"} · RSI {fmt(analysis?.rsi ?? null, 1)} · {analysis?.source ?? "a ligar feed…"}
            {analysis?.mock && <span className="ml-2 rounded-full border border-amber-400/50 px-2 py-0.5 font-bold text-amber-300">MOCK</span>}
            <span className="ml-2">Sem MT5 ligado — só paper.</span>
          </p>
        </div>
        <div className="flex gap-1" role="group" aria-label="Símbolo">
          {(["XAUUSD", "BTCUSD"] as SymbolId[]).map((s) => (
            <button key={s} onClick={() => setSymbol(s)} aria-pressed={symbol === s}
              className={`rounded-lg px-3 py-2 text-xs font-bold ${symbol === s ? "bg-primary/20 ring-1 ring-primary/50" : "text-muted-foreground hover:bg-secondary/60"}`}>{s}</button>
          ))}
          <button onClick={refresh} className="rounded-lg px-3 py-2 text-xs font-bold text-muted-foreground hover:bg-secondary/60">Atualizar</button>
        </div>
      </div>

      {error && <p className="mt-2 text-sm text-red-400">Falha ao analisar: {error}. Veredito não deve ser usado.</p>}
      <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[12.5px] text-muted-foreground">
        {(analysis?.reasons ?? ["A obter feed real…"]).map((r) => <li key={r}>{r}</li>)}
      </ul>

      <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-6">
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
      {risk?.blockReasons.map((r) => <p key={r} className="mt-1 text-[12.5px] font-semibold text-red-400">⛔ {r}</p>)}

      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <fieldset className="rounded-md border border-border p-3">
          <legend className="px-1 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Checklist pré-trade</legend>
          {CHECKS.map((c, i) => (
            <label key={c} className="flex items-center gap-2 py-1 text-sm">
              <input type="checkbox" checked={checks[i]} onChange={(e) => setChecks(checks.map((v, j) => j === i ? e.target.checked : v))} /> {c}
            </label>
          ))}
        </fieldset>
        <div className="rounded-md border border-border p-3">
          <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
            Paper trading · PnL sessão {fmt(sessionPnl)} € · hoje {fmt(dayPnl(trades))} € · losses seguidos {consecutiveLosses(trades)}
          </p>
          <div className="mt-2 flex gap-2">
            <button disabled={!canPaper || analysis?.verdict !== "BUY"} onClick={() => openPaper("BUY")}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-black text-black disabled:opacity-30">BUY paper</button>
            <button disabled={!canPaper || analysis?.verdict !== "SELL"} onClick={() => openPaper("SELL")}
              className="rounded-lg bg-red-500 px-4 py-2 text-sm font-black text-black disabled:opacity-30">SELL paper</button>
            {!canPaper && <span className="self-center text-[12px] text-muted-foreground">Só com veredito BUY/SELL, risco válido e checklist completa.</span>}
          </div>
          {open.map((t) => (
            <div key={t.id} className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span>{t.direction} {t.symbol} {t.lot} @ {fmt(t.entry)}</span>
              <span className={(price != null && paperPnl(t, price) >= 0) ? "text-emerald-400" : "text-red-400"}>
                {price != null && t.symbol === symbol ? `${fmt(paperPnl(t, price))} €` : "muda de símbolo para fechar ao preço atual"}
              </span>
              <button disabled={price == null || t.symbol !== symbol} onClick={() => closePaper(t.id)}
                className="rounded-md border border-border px-2 py-1 text-xs font-bold disabled:opacity-30">Fechar</button>
            </div>
          ))}
          {closed.slice(0, 5).map((t) => (
            <p key={t.id} className="mt-1 text-[12.5px] text-muted-foreground">
              {t.closedAt?.slice(0, 16).replace("T", " ")} · {t.direction} {t.symbol} {t.lot} · {fmt(t.entry)} → {fmt(t.exit)} · <strong className={(t.pnl ?? 0) >= 0 ? "text-emerald-400" : "text-red-400"}>{fmt(t.pnl)} €</strong>
            </p>
          ))}
          {trades.length === 0 && <p className="mt-1 text-[12.5px] text-muted-foreground">Sem trades paper ainda. Histórico fica neste browser.</p>}
        </div>
      </div>
    </section>
  )
}
