import { fetchPrice } from "@/lib/feed"

export const dynamic = "force-dynamic"

/** Preços leves XAUUSD+BTCUSD para o auto-paper acompanhar SL/TP. */
export async function GET() {
  const prices = await Promise.all([fetchPrice("XAUUSD"), fetchPrice("BTCUSD")])
  return Response.json({ prices })
}
