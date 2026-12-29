"use client"

import { useMemo, useRef, useState } from "react"
import { bollingerSeries, closes, emaSeries, vwapSeries, type Candle, type Level } from "@/lib/indicators"

export interface ChartToggles { ema: boolean; bb: boolean; vwap: boolean; levels: boolean; volume: boolean }

const W = 960, H = 420, PAD_R = 64, PAD_T = 12, VOL_H = 52

/** Candlestick SVG próprio: crosshair com OHLC, EMA9/21/50, Bollinger, VWAP, S/R, volume. */
export function CandleChartPro({ candles, levels, toggles, plan }: {
  candles: Candle[]
  levels: Level[]
  toggles: ChartToggles
  plan: { entry: number; stopLoss: number; takeProfit1: number } | null
}) {
  const [hover, setHover] = useState<number | null>(null)
  const ref = useRef<SVGSVGElement>(null)
  const cl = useMemo(() => closes(candles), [candles])
  const ema9 = useMemo(() => emaSeries(cl, 9), [cl])
  const ema21 = useMemo(() => emaSeries(cl, 21), [cl])
  const ema50 = useMemo(() => emaSeries(cl, 50), [cl])
  const bb = useMemo(() => bollingerSeries(cl), [cl])
  const vwap = useMemo(() => vwapSeries(candles), [candles])

  if (candles.length < 10)
    return <p className="p-6 text-sm text-muted-foreground">Sem velas reais para desenhar (feed indisponível/mock). O gráfico não inventa preço.</p>

  const plotW = W - PAD_R
  const plotH = H - PAD_T - (toggles.volume ? VOL_H + 18 : 22)
  let lo = Math.min(...candles.map((c) => c.l)), hi = Math.max(...candles.map((c) => c.h))
  if (toggles.bb) {
    const ups = bb.upper.filter((v): v is number => v != null), los = bb.lower.filter((v): v is number => v != null)
    if (ups.length) hi = Math.max(hi, ...ups.slice(-candles.length))
    if (los.length) lo = Math.min(lo, ...los.slice(-candles.length))
  }
  const pad = (hi - lo) * 0.06 || 1
  hi += pad; lo -= pad
  const x = (i: number) => (i + 0.5) * (plotW / candles.length)
  const y = (p: number) => PAD_T + (1 - (p - lo) / (hi - lo)) * plotH
  const bw = Math.max(1.5, (plotW / candles.length) * 0.62)
  const maxV = Math.max(...candles.map((c) => c.v), 1)
  const line = (s: (number | null)[]) =>
    s.map((v, i) => (v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean).join(" ")
  const fmt = (n: number) => n.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const active = hover != null ? candles[hover] : candles.at(-1)!
  const activeI = hover ?? candles.length - 1
  const grid = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4)

  function onMove(e: React.MouseEvent) {
    const rect = ref.current?.getBoundingClientRect()
    if (!rect) return
    const px = ((e.clientX - rect.left) / rect.width) * W
    const i = Math.floor(px / (plotW / candles.length))
    setHover(Math.max(0, Math.min(candles.length - 1, i)))
  }

  return (
    <div>
      <div className="mb-1 flex flex-wrap gap-x-4 gap-y-0.5 font-mono text-[11.5px] text-muted-foreground" aria-live="polite">
        <span>{new Date(active.t).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</span>
        <span>O <b className="text-foreground">{fmt(active.o)}</b></span>
        <span>H <b className="text-emerald-400">{fmt(active.h)}</b></span>
        <span>L <b className="text-red-400">{fmt(active.l)}</b></span>
        <span>C <b className={active.c >= active.o ? "text-emerald-400" : "text-red-400"}>{fmt(active.c)}</b></span>
        <span>{active.c >= active.o ? "+" : ""}{(((active.c - active.o) / active.o) * 100).toFixed(2)}%</span>
        {toggles.ema && <span>EMA9 <b className="text-cyan-300">{ema9[activeI] != null ? fmt(ema9[activeI] as number) : "—"}</b> · EMA21 <b className="text-amber-300">{ema21[activeI] != null ? fmt(ema21[activeI] as number) : "—"}</b></span>}
        {toggles.vwap && <span>VWAP <b className="text-zinc-200">{vwap[activeI] != null ? fmt(vwap[activeI] as number) : "—"}</b></span>}
      </div>
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="w-full touch-none select-none" role="img"
        aria-label="Gráfico de velas interativo" onMouseMove={onMove} onMouseLeave={() => setHover(null)}
        onTouchMove={(e) => { const t = e.touches[0]; if (t) onMove(t as unknown as React.MouseEvent) }}>
        {grid.map((p) => (
          <g key={p}>
            <line x1={0} x2={plotW} y1={y(p)} y2={y(p)} stroke="rgba(255,255,255,0.06)" />
            <text x={plotW + 6} y={y(p) + 4} fontSize={11} fill="#8b93a1" fontFamily="monospace">{fmt(p)}</text>
          </g>
        ))}
        {toggles.levels && levels.slice(0, 5).map((l) => (
          <g key={`${l.kind}-${l.price}`}>
            <line x1={0} x2={plotW} y1={y(l.price)} y2={y(l.price)} stroke={l.kind === "support" ? "rgba(52,211,153,0.45)" : "rgba(248,113,113,0.45)"} strokeDasharray="5 4" />
            <text x={4} y={y(l.price) - 3} fontSize={10} fill={l.kind === "support" ? "#34d399" : "#f87171"}>
              {l.kind === "support" ? "S" : "R"} {fmt(l.price)} ×{l.touches}
            </text>
          </g>
        ))}
        {plan && ([["Entrada", plan.entry, "#22d3ee"], ["SL", plan.stopLoss, "#f87171"], ["TP1", plan.takeProfit1, "#34d399"]] as const).map(([label, p, color]) => (
          <g key={label}>
            <line x1={0} x2={plotW} y1={y(p)} y2={y(p)} stroke={color} strokeWidth={1.4} strokeDasharray="2 3" />
            <text x={plotW - 52} y={y(p) - 3} fontSize={10} fontWeight={700} fill={color}>{label} {fmt(p)}</text>
          </g>
        ))}
        {toggles.bb && <>
          <polyline points={line(bb.upper)} fill="none" stroke="rgba(34,211,238,0.35)" strokeWidth={1} />
          <polyline points={line(bb.lower)} fill="none" stroke="rgba(34,211,238,0.35)" strokeWidth={1} />
          <polyline points={line(bb.mid)} fill="none" stroke="rgba(34,211,238,0.18)" strokeDasharray="3 4" />
        </>}
        {candles.map((c, i) => {
          const up = c.c >= c.o
          const color = up ? "#2fbf71" : "#e5484d"
          return (
            <g key={c.t} opacity={hover == null || hover === i ? 1 : 0.55}>
              <line x1={x(i)} x2={x(i)} y1={y(c.h)} y2={y(c.l)} stroke={color} strokeWidth={1} />
              <rect x={x(i) - bw / 2} width={bw} y={y(Math.max(c.o, c.c))}
                height={Math.max(1, Math.abs(y(c.o) - y(c.c)))} fill={color} rx={0.5} />
              {toggles.volume && (
                <rect x={x(i) - bw / 2} width={bw} y={H - 14 - (c.v / maxV) * VOL_H}
                  height={(c.v / maxV) * VOL_H} fill={color} opacity={0.35} />
              )}
            </g>
          )
        })}
        {toggles.ema && <>
          <polyline points={line(ema50)} fill="none" stroke="rgba(251,191,36,0.45)" strokeWidth={1.2} />
          <polyline points={line(ema21)} fill="none" stroke="#fbbf24" strokeWidth={1.4} />
          <polyline points={line(ema9)} fill="none" stroke="#22d3ee" strokeWidth={1.4} />
        </>}
        {toggles.vwap && <polyline points={line(vwap)} fill="none" stroke="rgba(228,228,231,0.65)" strokeWidth={1.2} strokeDasharray="6 3" />}
        {hover != null && <>
          <line x1={x(hover)} x2={x(hover)} y1={PAD_T} y2={H - 14} stroke="rgba(255,255,255,0.35)" strokeDasharray="3 3" />
          <line x1={0} x2={plotW} y1={y(active.c)} y2={y(active.c)} stroke="rgba(255,255,255,0.2)" strokeDasharray="3 3" />
        </>}
      </svg>
      <p className="text-[11px] text-muted-foreground">
        <span className="text-cyan-300">— EMA9</span> · <span className="text-amber-300">— EMA21/50</span> ·{" "}
        <span className="text-cyan-300/70">— Bollinger 20,2</span> · <span className="text-zinc-300">- - VWAP (janela carregada)</span> · S/R por swings agrupados. Passa o dedo/rato para OHLC.
      </p>
    </div>
  )
}
