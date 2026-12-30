const BACKEND_URL = process.env.NEXT_PUBLIC_BACKEND_URL || "http://localhost:8128"

export async function GET() {
  try {
    const res = await fetch(`${BACKEND_URL}/api/psychology`, {
      headers: { accept: "application/json" },
      cache: "no-store",
    })
    if (!res.ok) {
      const body = await res.json().catch(() => null)
      throw new Error(body?.detail || `HTTP ${res.status}`)
    }
    return Response.json(await res.json())
  } catch {
    return Response.json({ mock: true, source: "demo-fallback",
      score: 69,
      emotional_risk: 0.31,
      revenge_risk: 0.32,
      rules: [
        "Respeitar o piso diário fixo (início do dia × 0,94) e os caps de exposição.",
        "Exigir pullback confirmado após candle grande/movimento perdido.",
      ],
      learned_signals: {
        sessions_seen: 6,
        blocked_or_closed: 6,
        revenge_notes: 0,
        fomo_notes: 2,
        emotional_notes: 0,
      },
      updated_at: new Date().toISOString(),
    })
  }
}
