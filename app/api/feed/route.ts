import { SYMBOLS } from "@/lib/cockpit"
import { fetchCalendar, fetchFeed } from "@/lib/feed"

export const dynamic = "force-dynamic"

export async function GET() {
  const [feeds, calendar] = await Promise.all([
    Promise.all(SYMBOLS.map((s) => fetchFeed(s))), fetchCalendar(),
  ])
  return Response.json({ feeds, calendar })
}
