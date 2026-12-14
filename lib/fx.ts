// FX: the euro reference rate as the ONE currency seam for the inventory money
// (owner ruling 2026-12-14: all bookkeeping is EUR; the EBAY_US edges convert).
// Sources in order: the Bundesbank daily series (owner's named source; it resets
// connections from some networks, so the Frankfurter API - the same ECB data - and
// the ECB eurofxref XML follow). One fetch per draft; no cache server-side.

export type FxRate = { rate: number; date: string; source: string };

const SOURCES = [
  { name: "bundesbank", url: "https://api.bundesbank.de/bbk/time-series/datasets/BBEX3/D.USD.EUR.BB.AC.000.A/data?format=csv&start=", parse: parseBundesbankCsv },
  { name: "frankfurter-ecb", url: "https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD", parse: parseFrankfurterJson },
] as const;

const plausible = (r: number) => Number.isFinite(r) && 0.5 < r && r < 3.0;

export function parseBundesbankCsv(text: string): FxRate | null {
  const rows = text.trim().split(/\r?\n/).map((l) => l.split(";"));
  if (rows.length < 2) return null;
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const vi = head.indexOf("value"), di = head.indexOf("date");
  if (vi < 0 || di < 0) return null;
  for (let i = rows.length - 1; i >= 1; i--) {
    const rate = Number(rows[i][vi]);
    const day = (rows[i][di] ?? "").slice(0, 10);
    if (plausible(rate) && /^\d{4}-\d{2}-\d{2}$/.test(day)) return { rate, date: day, source: "bundesbank" };
  }
  return null;
}

export function parseFrankfurterJson(text: string): FxRate | null {
  try {
    const d = JSON.parse(text) as { rates?: { USD?: number }; date?: string };
    const rate = d.rates?.USD;
    if (typeof rate === "number" && plausible(rate)) return { rate, date: String(d.date ?? "").slice(0, 10), source: "frankfurter-ecb" };
  } catch { /* not json */ }
  return null;
}

/** Convert fetched comps (USD) into the bookkeeping currency in place. */
export function convertCompsToEur(comps: { price_cents: number; title: string; url: string | null }[], rate: number) {
  return comps.map((c) => ({ ...c, price_cents: usdToEurCents(c.price_cents, rate) }));
}

export async function eurUsdRate(f: (url: string, init?: RequestInit) => Promise<Response> = fetch as (url: string, init?: RequestInit) => Promise<Response>): Promise<FxRate> {
  for (const s of SOURCES) {
    try {
      const res = await f(s.url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) continue;
      const parsed = s.parse(await res.text());
      if (parsed) return parsed;
    } catch { /* next source */ }
  }
  throw new Error("no EUR/USD reference rate available from any source");
}

/** EUR cents -> USD cents for an eBay offer, rounding half up on exact decimals. */
export function eurToUsdCents(eurCents: number, rate: number): number {
  const exact = BigInt(eurCents) * BigInt(Math.round(rate * 1_000_000)) / 1_000_000n;
  const rem = (BigInt(eurCents) * BigInt(Math.round(rate * 1_000_000))) % 1_000_000n;
  const half = 500_000n;
  return Number(exact + (rem >= half ? 1n : 0n));
}

/** USD cents -> EUR cents for the bookkeeping (owner ruling: comps are recorded in
 * euro), rounding half up on the exact quotient. */
export function usdToEurCents(usdCents: number, rate: number): number {
  const num = BigInt(usdCents) * 1_000_000n;
  const den = BigInt(Math.round(rate * 1_000_000));
  const q = num / den;
  const rem = num % den;
  return Number(rem * 2n >= den ? q + 1n : q); // half up, like the harness's Decimal ROUND_HALF_UP
}

