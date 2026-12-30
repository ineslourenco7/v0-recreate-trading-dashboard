import { tickers } from "@/lib/dashboard-data"
import { cn } from "@/lib/utils"

export function TopBar() {
  return (
    <header className="flex h-[68px] shrink-0 items-center gap-4 border-b border-border/70 bg-panel/40 px-4 lg:px-6">
      <span className="shrink-0 rounded-full border border-amber-400/50 px-2 py-0.5 text-[11px] font-bold text-amber-300">DEMO</span>
      <ul className="scrollbar-thin flex flex-1 items-center gap-5 overflow-x-auto lg:gap-7" aria-label="Preços de demonstração">
        {tickers.map((t) => (
          <li key={t.symbol} className="flex shrink-0 flex-col leading-tight">
            <span className="flex items-center gap-2 text-[11px]">
              <span className="font-semibold tracking-wide">{t.symbol}</span>
              <span className={cn("font-medium", t.dir === "up" ? "text-bull" : "text-bear")}>{t.change}</span>
            </span>
            <span className="font-mono text-[13px] tabular-nums text-muted-foreground">{t.price}</span>
          </li>
        ))}
      </ul>
      <span className="hidden shrink-0 text-[11px] text-muted-foreground sm:block">Sem MT5 ligado</span>
    </header>
  )
}
