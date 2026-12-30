/**
 * DEMO / mock data — NOT live market data. for the HERMES cockpit dashboard.
 * Centralised here so panels stay presentational and easy to wire to a real API later.
 */

export const tickers = [
  { symbol: "BTCUSD", price: "68,243.0", change: "+1.27%", dir: "up" as const },
  { symbol: "XAUUSD", price: "2,349.57", change: "+0.63%", dir: "up" as const },
  { symbol: "EURUSD", price: "1.08221", change: "-0.21%", dir: "down" as const },
  { symbol: "NAS100", price: "18,765.4", change: "+0.74%", dir: "up" as const },
  { symbol: "US30", price: "39,512.3", change: "+0.35%", dir: "up" as const },
]

export const navItems = [
  { icon: "LayoutDashboard", label: "Cockpit", sub: "Posso operar agora?", href: "/" },
  { icon: "Radar", label: "Market Score", sub: "Regime & força", href: "/market-score" },
  { icon: "Waves", label: "Liquidez", sub: "Zonas & sweeps", href: "/liquidity" },
  { icon: "ScanSearch", label: "Manipulação", sub: "Stop hunts", href: "/manipulation" },
  { icon: "Crosshair", label: "Setups", sub: "Estratégias", href: "/setups" },
  { icon: "GraduationCap", label: "Mentor", sub: "Disciplina", href: "/mentor" },
  { icon: "NotebookPen", label: "Diário", sub: "Registo & revisão", href: "/journal" },
  { icon: "BarChart3", label: "Performance", sub: "Resultados", href: "/performance" },
]

export const marketScore = [
  { symbol: "XAUUSD", score: 92, tone: "high" as const, flag: "🥇" },
  { symbol: "BTCUSD", score: 88, tone: "high" as const, flag: "🟠" },
  { symbol: "NAS100", score: 76, tone: "mid" as const, flag: "🟢" },
  { symbol: "EURUSD", score: 45, tone: "low" as const, flag: "🇪🇺" },
  { symbol: "GBPUSD", score: 40, tone: "low" as const, flag: "🇬🇧" },
  { symbol: "US30", score: 38, tone: "low" as const, flag: "🔵" },
]

export const newsItems = [
  { time: "14:30", title: "CPI m/m", impact: "ALTO" as const, when: "Em 45m" },
  { time: "16:00", title: "USD Fed Chair Powell Speaks", impact: "ALTO" as const, when: "Em 2h 15m" },
  { time: "09:30", title: "GBP GDP m/m", impact: "MÉDIO" as const, when: "Amanhã" },
]

export const topSetups = [
  { rank: 1, name: "Liquidity Sweep + BOS", rate: "68.7%", count: 32 },
  { rank: 2, name: "FVG + Order Block", rate: "64.2%", count: 28 },
  { rank: 3, name: "Breaker Block", rate: "61.1%", count: 22 },
  { rank: 4, name: "Trend Continuation", rate: "57.8%", count: 19 },
]



export const mentorTips = [
  { icon: "plus", text: "Evita operar nas sextas-feiras." },
  { icon: "plus", text: "Os teus melhores resultados são entre 14:00 - 18:00 (Londres)." },
  { icon: "minus", text: "Reduz o tamanho da posição em setups de notícias." },
]
