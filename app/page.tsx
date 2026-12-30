import { Sidebar } from "@/components/hermes/sidebar"
import { TopBar } from "@/components/hermes/top-bar"
import { CockpitPro } from "@/components/hermes/cockpit-pro"

export default function CockpitPage() {
  return (
    <div className="flex h-screen overflow-hidden bg-background text-foreground">
      <div className="hidden lg:block">
        <Sidebar />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="scrollbar-thin flex-1 overflow-y-auto p-3 lg:p-4">
          <div className="mb-3">
            <h1 className="text-lg font-bold tracking-wide">
              COCKPIT <span className="text-muted-foreground">· SINAIS MULTI-TIMEFRAME</span>
            </h1>
            <p className="text-[12px] text-muted-foreground">
              1m–1d (TF principal selecionável) · EMA/RSI/MACD/ADX/ATR/Bollinger/VWAP · estrutura, liquidez e sessões ·
              feed real gratuito (Binance + Gold-API, proxy assinalado) · paper, sem MT5
            </p>
          </div>
          <CockpitPro />
        </main>
      </div>
    </div>
  )
}
