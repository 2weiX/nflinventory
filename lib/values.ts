// Value history + eBay comps helpers (S9). Pure logic; money is integer cents.

export type CardValue = { id: string; card_id: string; value_cents: number; source: string; observed_at: string };
export type Comp = { title: string; price_cents: number; url: string | null };

export const COMPS_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_COMPS = 3;

const SOURCE_LABEL: Record<string, string> = {
  manual: "Manual",
  "football:pc": "Football MCP · ask comps",
  "football:sold_rate": "Football MCP · realized sales",
  "football:box_basis": "Football MCP · box basis",
  "football:odds": "Football MCP · odds",
  comps: "eBay asks · exact card",
  "comps-set": "eBay asks · set tier",
  "comps-player": "eBay asks · player + year",
  "cc-estimate": "Platform estimate · tier-median",
  "cc-estimate-relaxed": "Platform estimate · ladder-derivation",
};

/** Human label for a source id; football sources may carry the query after the id ("football:pc mendoza /299"). */
export function sourceLabel(source: string): string {
  const [id, ...rest] = source.trim().split(/\s+/);
  const base = SOURCE_LABEL[id];
  if (!base) return source;
  return rest.length ? `${base} (${rest.join(" ")})` : base;
}

/** Validate a manual value entry. `cents` comes from toCents(). */
export function checkManualValue(cents: number | null, source: string): { ok: true; source: string } | { ok: false; error: string } {
  if (cents === null) return { ok: false, error: "Enter a price." };
  if (cents <= 0) return { ok: false, error: "The value must be above $0." };
  const s = source.trim();
  return { ok: true, source: s === "" ? "manual" : s };
}

/** Newest first; ties broken by input order. */
export function sortHistory(rows: CardValue[]): CardValue[] {
  return [...rows].sort((a, b) => b.observed_at.localeCompare(a.observed_at));
}

export function isFresh(fetchedAt: string, now = Date.now(), ttl = COMPS_TTL_MS): boolean {
  const t = Date.parse(fetchedAt);
  return Number.isFinite(t) && now - t < ttl && now >= t;
}

/** Cheapest asks first, at most MAX_COMPS; drops entries without a positive price. */
export function normalizeComps(raw: unknown): Comp[] {
  if (!Array.isArray(raw)) return [];
  const out: Comp[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const price = typeof o.price_cents === "number" ? o.price_cents : typeof o.price === "number" ? Math.round(o.price * 100) : NaN;
    if (!Number.isFinite(price) || price <= 0) continue;
    out.push({
      title: typeof o.title === "string" ? o.title : "",
      price_cents: Math.round(price),
      url: typeof o.url === "string" && /^https?:\/\//.test(o.url) ? o.url : null,
    });
  }
  return out.slice(0, MAX_COMPS);
}

/** Search text for the comps query, e.g. "2026 Topps Flagship Hurts #35 Gold /50". */
export function compsQuery(c: { year: number | null; brand: string | null; set_name: string | null; subset: string | null; player_names: string; card_number: string; parallel: string | null; serial_to: number | null }): string {
  return [c.year, c.brand, c.set_name, c.subset, c.player_names, `#${c.card_number}`, c.parallel, c.serial_to ? `/${c.serial_to}` : null]
    .filter(Boolean)
    .join(" ");
}

/** The estimate ladder (owner request: an estimate even when the exact card has no asks).
 * exact = the card as listed; set = player + set + year (right card, any parallel/number);
 * player = player + year. Each tier only fires when the one before found nothing. */
export function compsQueryTiers(c: { year: number | null; brand: string | null; set_name: string | null; subset: string | null; player_names: string; card_number: string; parallel: string | null; serial_to: number | null }): { tier: "exact" | "set" | "player"; query: string }[] {
  const exact = compsQuery(c);
  const set = [c.year, c.brand, c.set_name, c.player_names].filter(Boolean).join(" ");
  const player = [c.player_names, c.year].filter(Boolean).join(" ");
  const tiers: { tier: "exact" | "set" | "player"; query: string }[] = [{ tier: "exact", query: exact }];
  if (set && set !== exact) tiers.push({ tier: "set", query: set });
  if (player && player !== exact && player !== set) tiers.push({ tier: "player", query: player });
  return tiers;
}
