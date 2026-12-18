// S27m: the one-letter source badge shown next to a price. c = real comp (price-store sold price),
// e = derived estimate, l = based on a listing. Anything unknown shows no badge.

export type PriceBadge = "c" | "e" | "l";

export function sourceBadge(source: string | null | undefined): PriceBadge | null {
  if (!source) return null;
  if (source === "pc-exact") return "c";
  if (source.startsWith("comps-")) return "l";
  if (source.startsWith("cc-")) return "e";
  return null;
}

export const BADGE_TITLE: Record<PriceBadge, string> = {
  c: "sold comp from the price store",
  e: "estimate (derived from the platform's price model)",
  l: "based on a listing",
};

/** The PRICE column's badge: a real comp -> c, the owner's listing price fallback -> l, nothing to show -> null. */
export const priceColumnBadge = (c: { comp_cents: number | null; list_price_cents: number | null }): PriceBadge | null =>
  c.comp_cents != null ? "c" : c.list_price_cents != null ? "l" : null;

/** A sportscardspro (SCP) search for the card; always buildable, even with no price yet. */
export function scpSearchUrl(c: { year?: number | null; brand?: string | null; set_name?: string | null; subset?: string | null; player_names?: string | null; card_number?: string | null }): string {
  const q = [c.year, c.brand, c.set_name, c.subset, c.player_names, c.card_number].filter(Boolean).join(" ");
  return `https://www.sportscardspro.com/search?q=${encodeURIComponent(q)}`;
}
