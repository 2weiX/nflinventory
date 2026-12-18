// S22: GET lists the signed-in user's local eBay draft rows with the card each one is for. Read-only, DB only:
// never calls eBay (dead drafts are reconciled by /api/ebay/draft/refresh, not here).

import { json, userFromRequest } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";

const CARD = "player_names, card_number, parallel, set_name, year";
// the embed MUST be disambiguated: 0014 added listings_card_owner_fkey next to listings_card_id_fkey, so a bare
// `cards(...)` answers PostgREST 300 Multiple Choices (PGRST201) - the owner saw "Could not read your drafts" (board #95).

type Row = { id: string; external_id: string | null; title: string | null; price_cents: number | null; created_at: string; card_id: string; cards: unknown };

export async function GET(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  // PostgREST caps one response (1000 rows): walk the pages so no draft is silently left out.
  const PAGE = 1000;
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await user.db
      .from("listings")
      .select(`id, external_id, title, price_cents, created_at, card_id, cards!listings_card_id_fkey(${CARD})`)
      .eq("user_id", user.userId).eq("channel", "ebay").eq("status", "draft")
      .order("created_at", { ascending: false }).order("id")
      .range(from, from + PAGE - 1);
    if (error) return json({ error: "read_failed", message: "Could not read the drafts." }, 500);
    const page = (data ?? []) as unknown as Row[];
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  const drafts = rows.map((r) => {
    const c = (Array.isArray(r.cards) ? r.cards[0] : r.cards) as Record<string, unknown> | null | undefined;
    return {
      id: r.id, external_id: r.external_id, title: r.title, price_cents: r.price_cents, created_at: r.created_at, card_id: r.card_id,
      card: c ? { player_names: c.player_names ?? null, card_number: c.card_number ?? null, parallel: c.parallel ?? null, set_name: c.set_name ?? null, year: c.year ?? null } : null,
    };
  });
  return json({ drafts });
}
