import { Panel } from "./panel"
import { CandleChart } from "./charts/candle-chart"

export function ChartPanel() {
  return (
    <Panel className="flex flex-col overflow-hidden p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <span className="text-sm font-semibold">BTCUSD <span className="text-muted-foreground">· 15m</span></span>
        <span className="rounded-full border border-amber-400/50 px-2 py-0.5 text-[11px] font-bold text-amber-300">GRÁFICO DEMO</span>
      </div>
      <div className="min-h-[300px] flex-1 p-1"><CandleChart /></div>
      <p className="border-t border-border/60 px-3 py-1.5 text-[11px] text-muted-foreground">Velas geradas localmente. Ligar feed real antes de usar para decidir.</p>
    </Panel>
  )
}
