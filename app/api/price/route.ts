import { SYMBOLS } from "@/lib/cockpit"
import { fetchPrice } from "@/lib/feed"

export const dynamic = "force-dynamic"

/** Preços leves dos 4 símbolos para o auto-paper acompanhar SL/TP (índices: mock fora da sessão cash NY). */
export async function GET() {
  const prices = await Promise.all(SYMBOLS.map((s) => fetchPrice(s)))
  return Response.json({ prices })
}
