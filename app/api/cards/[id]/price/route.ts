// POST /api/cards/[id]/price: what a tap in the card page's pricing panel writes (S19).
// Body { apply: "auto" | "pc" | "asks" | "estimate_strict" | "estimate_relaxed" } (no body = "asks").
//   auto              the owner's precedence (S27l): the price store's exact sold-based variant (comp + estimate), else live eBay
//                     asks (estimate), else the cc strict then relaxed estimate. The bulk pass uses it.
//   pc                ONLY the exact price-store variant; "no exact variant in the price store" (404) when there is none
//   asks              live eBay asks (any tier) -> estimate_cents only, never comp_cents (comp = sold); no asks at all ->
//                     the cc estimate fills estimate_cents (source "cc-estimate")
//   estimate_strict / estimate_relaxed   the cc estimate (tier-median / ladder-derivation) -> estimate_cents
// The listing price is never touched. Every write lands in card_values with its source. All values in EUR.
// OWNER RULING (14 Dec 2026): card prices are MARKET DATA for any user: the lookups run on the application
// credential and the write rides the signed-in user's own RLS session.
import { eurUsdRate, type FxRate } from "@/lib/fx";
import { json, userFromRequest } from "@/lib/ebayServer";
import { loadAsks, loadCc, type CardForPrice } from "@/lib/priceCore";
import { pcExactCents, planAsksWrite, planCcEstimateWrite, planPcExactWrite, type WritePlan } from "@/lib/pricePanel";

export const dynamic = "force-dynamic";
export const maxDuration = 120; // up to three search tiers, one search page each

const APPLY = ["auto", "pc", "asks", "estimate_strict", "estimate_relaxed"] as const;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "Sign in first." }, 401);
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "card_id must be a card uuid." }, 400);

  const body = (await req.json().catch(() => ({}))) as { apply?: unknown } | null;
  const apply = body?.apply ?? "asks";
  if (!APPLY.includes(apply as (typeof APPLY)[number])) return json({ error: `apply must be one of ${APPLY.join(", ")}.` }, 400);

  const { data, error: cardErr } = await user.db
    .from("cards").select("year, brand, set_name, subset, player_names, card_number, parallel, serial_to, comp_cents, estimate_cents").eq("id", id).maybeSingle();
  if (cardErr) return json({ error: cardErr.message }, 400);
  if (!data) return json({ error: "Card not found." }, 404);
  const card = data as CardForPrice;

  const rate: FxRate = await eurUsdRate().catch(() => null as unknown as FxRate);
  if (!rate?.rate) return json({ error: "The euro/dollar reference rate is unavailable right now - try again in a moment." }, 503);

  let plan: WritePlan;
  let n = 0;
  let tier: string | null = null;
  let query = "";
  if (apply === "pc" || apply === "auto") {
    const cc = await loadCc(user.userId, card, rate);
    const cents = pcExactCents(cc.row, rate.rate);
    const exact = cc.row && cents !== null ? planPcExactWrite(cc.row, cents) : null;
    if (exact) {
      tier = "pc-exact";
      plan = exact;
    } else if (apply === "pc") {
      return json({ error: cc.error ?? "no exact variant in the price store" }, 404);
    } else if (cc.error) {
      // the price-store lookup failed or was rate-limited: "no exact variant" is not established, so write nothing weaker
      return json({ error: cc.error }, cc.busy ? 429 : 502);
    } else {
      const r = await loadAsks(user.db, user.userId, id, card, rate, { fresh: true });
      const e = cc.estimates.find((x) => x.key === "strict") ?? cc.estimates.find((x) => x.key === "relaxed");
      if (r.asks) {
        ({ tier, query } = r.asks);
        n = r.asks.comps.length;
        plan = planAsksWrite(r.asks.tier, r.asks.median_cents, n);
      } else if (r.busy || (r.error && !e)) {
        return json({ error: r.error }, r.busy ? 429 : 502);
      } else if (e) {
        tier = "cc-estimate";
        plan = planCcEstimateWrite(e, true);
      } else {
        return json({ error: "Neither the price store, eBay nor the cc estimates have a price for this card." }, 404);
      }
    }
  } else if (apply === "asks") {
    const r = await loadAsks(user.db, user.userId, id, card, rate, { fresh: true });
    if (r.error) return json({ error: r.error }, r.busy ? 429 : 502);
    if (r.asks) {
      ({ tier, query } = r.asks);
      n = r.asks.comps.length;
      plan = planAsksWrite(r.asks.tier, r.asks.median_cents, n);
    } else {
      // eBay has nothing at all: the cc estimate is the fallback
      const cc = await loadCc(user.userId, card, rate);
      const e = cc.estimates.find((x) => x.key === "strict") ?? cc.estimates[0];
      if (!e) return json({ error: "eBay returned no asking prices, not even for the relaxed searches, and the cc data has no estimate for this card." }, 404);
      tier = "cc-estimate";
      plan = planCcEstimateWrite(e, true);
    }
  } else {
    const cc = await loadCc(user.userId, card, rate);
    const key = apply === "estimate_strict" ? "strict" : "relaxed";
    const e = cc.estimates.find((x) => x.key === key);
    if (!e) return json({ error: cc.error ?? `The cc data has no ${key === "strict" ? "tier-median" : "ladder-derivation"} estimate for this card.` }, 404);
    tier = "cc-estimate";
    plan = planCcEstimateWrite(e, false);
  }

  const patch: Record<string, number> = {};
  if (plan.comp_cents !== undefined) patch.comp_cents = plan.comp_cents;
  if (plan.estimate_cents !== undefined) patch.estimate_cents = plan.estimate_cents;
  // one transaction in the database (migration 0015): the price and its card_values history row(s) commit together
  // or not at all, so nothing is rolled back from here and a concurrent edit of the card is never overwritten.
  const wr = await user.db.rpc("set_card_price", {
    p_card_id: id, p_comp_cents: plan.comp_cents ?? null, p_estimate_cents: plan.estimate_cents ?? null, p_source: plan.source,
  });
  if (wr.error) return json({ error: `The price was not changed: ${wr.error.message}` }, wr.error.code === "P0002" ? 404 : 500);
  return json({
    ok: true,
    comp_cents: patch.comp_cents ?? null,
    estimate_cents: patch.estimate_cents ?? null,
    estimate_set: patch.estimate_cents !== undefined,
    n,
    tier,
    query,
    source: plan.source,
    plan: { source: plan.source, note: plan.note },
    rate: rate.rate,
    rate_date: rate.date,
    note: `${plan.note}. Rate ${rate.rate} (${rate.date}, ${rate.source}).`,
  });
}
