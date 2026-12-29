import { fetchCalendar, fetchFeed } from "@/lib/feed"

export const dynamic = "force-dynamic"

export async function GET() {
  const [xau, btc, calendar] = await Promise.all([fetchFeed("XAUUSD"), fetchFeed("BTCUSD"), fetchCalendar()])
  return Response.json({ feeds: [xau, btc], calendar })
}
