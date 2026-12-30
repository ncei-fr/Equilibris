import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import { hashIp } from "@/lib/booking/db";
import { getSlots, rateLimited } from "@/lib/booking/service";
import { POST } from "./route";

type Hold = { id: string; start: string; end: string; ipHash: string };
const store = vi.hoisted(() => ({ attempts: [] as string[], holds: [] as Hold[] }));

// Base en mémoire : seulement les requêtes utilisées par le blocage d'un créneau.
vi.mock("@neondatabase/serverless", () => {
  const run = (q: string, v: unknown[]): unknown[] => {
    if (q.includes("INSERT INTO booking_attempts")) {
      const n = store.attempts.filter((h) => h === v[0]).length;
      store.attempts.push(String(v[0]));
      return [{ n }];
    }
    if (q.includes("INSERT INTO slot_holds")) {
      const [start, end, , ipHash, , max] = v as string[];
      if (store.holds.filter((h) => h.ipHash === ipHash).length >= Number(max)) return [];
      if (store.holds.some((h) => h.start < end && h.end > start)) return [];
      const id = crypto.randomUUID();
      store.holds.push({ id, start, end, ipHash });
      return [{ id, expires_at: new Date() }];
    }
    if (q.includes("AS active")) return [{ active: store.holds.filter((h) => h.ipHash === v[0]).length }];
    if (q.includes("DELETE FROM slot_holds")) {
      store.holds = store.holds.filter((h) => h.id !== v[0]);
      return [];
    }
    if (q.includes("FROM slot_holds")) return store.holds.map((h) => ({ s: h.start, e: h.end }));
    if (q.includes("FROM appointments") || q.includes("pg_advisory_xact_lock")) return [];
    throw new Error(`Requête inattendue : ${q}`);
  };
  const sql = (s: TemplateStringsArray, ...v: unknown[]) => ({
    run: () => run(s.join("?"), v),
    then: (ok: (rows: unknown[]) => void, ko: (err: unknown) => void) =>
      Promise.resolve().then(() => run(s.join("?"), v)).then(ok, ko),
  });
  sql.transaction = async (queries: { run: () => unknown[] }[]) => queries.map((q) => q.run());
  return { neon: () => sql, neonConfig: {} };
});

const IP = "203.0.113.7";
let starts: string[] = [];

const hold = (start: string, holdId?: string, ip = IP) =>
  POST(
    new Request("http://localhost/api/booking/hold", {
      method: "POST",
      headers: { "x-real-ip": ip },
      body: JSON.stringify({ type: "decouverte", start, holdId }),
    }),
  );

beforeAll(async () => {
  vi.useFakeTimers({ now: new Date("2026-03-02T08:00:00Z"), toFake: ["Date"] });
  vi.stubEnv("DATABASE_URL", "postgres://test");
  vi.stubEnv("BOOKING_SECRET", "x".repeat(32));
  vi.stubEnv("BOOKING_WITHOUT_ICLOUD", "1");
  // Un créneau par jour : aucun ne chevauche les autres.
  const { days } = await getSlots("decouverte", "2026-03-04", "2026-03-20");
  starts = days.flatMap((d) => d.slots.slice(0, 1).map((s) => s.start));
});

beforeEach(() => {
  store.attempts = [];
  store.holds = [];
});

test("un visiteur peut essayer 20 créneaux par heure, le 21e essai est refusé", async () => {
  let holdId: string | undefined;
  for (let i = 0; i < 20; i++) {
    const res = await hold(starts[i % 5], holdId);
    expect(res.status).toBe(201);
    ({ holdId } = await res.json());
    expect(store.holds).toHaveLength(1);
  }
  const refused = await hold(starts[0], holdId);
  expect(refused.status).toBe(429);
  expect(await refused.json()).toEqual({ error: "rate_limited" });
  // Le blocage en cours n'est pas perdu, et une autre IP n'est pas touchée.
  expect(store.holds).toHaveLength(1);
  expect((await hold(starts[6], undefined, "203.0.113.8")).status).toBe(201);
});

test("3 blocages actifs au maximum par IP", async () => {
  for (let i = 0; i < 3; i++) expect((await hold(starts[i])).status).toBe(201);
  const refused = await hold(starts[3]);
  expect(refused.status).toBe(429);
  expect(await refused.json()).toEqual({ error: "too_many_holds" });
  expect(store.holds).toHaveLength(3);
});

test("les compteurs de /booking et /contact ne bougent pas et restent à 5 par heure", async () => {
  for (let i = 0; i < 25; i++) await hold(starts[i % 5]);
  for (const scope of ["", "contact:"]) {
    expect(store.attempts).not.toContain(hashIp(scope + IP));
    for (let i = 0; i < 5; i++) expect(await rateLimited(IP, scope)).toBe(false);
    expect(await rateLimited(IP, scope)).toBe(true);
  }
});

test("l'IP n'est jamais enregistrée en clair", async () => {
  await hold(starts[0]);
  expect(store.holds[0].ipHash).toBe(hashIp(`hold:${IP}`));
  expect(JSON.stringify(store)).not.toContain(IP);
});
