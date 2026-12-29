import { analyze, type SymbolId } from "@/lib/cockpit"
import { fetchCalendar, fetchFeed } from "@/lib/feed"

export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const symbol = (new URL(req.url).searchParams.get("symbol") ?? "XAUUSD").toUpperCase()
  if (symbol !== "XAUUSD" && symbol !== "BTCUSD")
    return Response.json({ error: "symbol deve ser XAUUSD ou BTCUSD" }, { status: 400 })
  const [feed, calendar] = await Promise.all([fetchFeed(symbol as SymbolId), fetchCalendar()])
  return Response.json(analyze(feed, calendar))
}
