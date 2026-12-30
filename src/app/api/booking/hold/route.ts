import { clientIp, json } from "@/lib/booking/http";
import { BookingUnavailable, HOLDS_PER_HOUR, bookingStatus, placeHold, rateLimited, releaseHold } from "@/lib/booking/service";

/** POST /api/booking/hold { type, start, holdId? } : bloque le créneau 10 min, à la place du blocage `holdId`. */
export async function POST(request: Request): Promise<Response> {
  if (!bookingStatus().enabled) return json(503, { error: "unavailable" });
  const body = (await request.json().catch(() => ({}))) as { type?: string; start?: string; holdId?: string };
  try {
    const ip = clientIp(request);
    if (await rateLimited(ip, "hold:", HOLDS_PER_HOUR)) return json(429, { error: "rate_limited" });
    if (body.holdId) await releaseHold(String(body.holdId));
    const hold = await placeHold(String(body.type ?? ""), String(body.start ?? ""), ip);
    if (hold === "too_many") return json(429, { error: "too_many_holds" });
    return hold ? json(201, hold) : json(409, { error: "taken" });
  } catch (err) {
    if (err instanceof BookingUnavailable) return json(503, { error: "unavailable" });
    console.error("[booking] hold", err);
    return json(500, { error: "Erreur" });
  }
}
