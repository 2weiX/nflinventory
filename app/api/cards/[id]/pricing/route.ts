// POST /api/cards/[id]/pricing: the card page's pricing panel (S19). READ-ONLY: it never writes the card.
// Rows: sold (none on file today - no SCP/ReefAPI wiring), the two cc estimates (display-only, regenerated on every
// load), the cheapest three live eBay asks (24 h cache), the cc PSA 10. All money in EUR at the daily rate.
import { eurUsdRate, type FxRate } from "@/lib/fx";
import { json, userFromRequest } from "@/lib/ebayServer";
import { loadAsks, loadCc, type CardForPrice } from "@/lib/priceCore";
import { PSA10_NONE, SOLD_NONE } from "@/lib/pricePanel";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "Sign in first." }, 401);
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "card_id must be a card uuid." }, 400);

  const { data, error } = await user.db
    .from("cards").select("year, brand, set_name, subset, player_names, card_number, parallel, serial_to, comp_cents, estimate_cents").eq("id", id).maybeSingle();
  if (error) return json({ error: error.message }, 400);
  if (!data) return json({ error: "Card not found." }, 404);
  const card = data as CardForPrice;

  const rate: FxRate = await eurUsdRate().catch(() => null as unknown as FxRate);
  if (!rate?.rate) return json({ error: "The euro/dollar reference rate is unavailable right now - try again in a moment." }, 503);

  const [asks, cc] = await Promise.all([loadAsks(user.db, user.userId, id, card, rate), loadCc(user.userId, card, rate)]);
  return json({
    ok: true,
    sold: { comps: [], note: SOLD_NONE },
    estimates: cc.estimates,
    cc_variant: cc.variant,
    cc_error: cc.error ?? null,
    asks: asks.asks,
    asks_error: asks.error ?? null,
    psa10: cc.psa10 ? { ...cc.psa10 } : { cents: null, note: PSA10_NONE },
    rate: rate.rate,
    rate_date: rate.date,
    rate_note: `Rate ${rate.rate}, ${rate.date}`,
  });
}
