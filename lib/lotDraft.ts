// Feature B (lots): the I/O around lib/lots.ts. Creates ONE inventory item and ONE UNPUBLISHED offer for
// several cards, tracks the lot in the database, and cascades a lot sale to every member card.
// Same style as createDraft: injectable db and fetch, so it is testable without eBay or Supabase.
// Publishing is only reachable through publishLot (an explicit user action); createLotDraft never publishes.

import type { SupabaseClient } from "@supabase/supabase-js";
import { apiBase, decrypt, ebayConfig, refreshAccessToken, type EbayEnv, type FetchLike } from "./ebayAuth.ts";
import { DRAFTS_URL, DraftError, MARKETPLACE, ebayErrorMessage, ebayFetch, type Sleep } from "./ebayDraft.ts";
import { ACTIVE_LISTING_STATUSES, activeListingBlock } from "./lotGuard.ts";
import {
  LOT_CATEGORY_ID, MIN_LOT_CARDS, lotAspects, lotBlock, lotCondition, lotDescription, lotSku, lotTitle, soldCascade, type LotCard,
} from "./lots.ts";

type Deps = { db: SupabaseClient; env: EbayEnv; fetch?: FetchLike; sleep?: Sleep; newId?: () => string; today?: () => string };

export type LotRow = {
  id: string; title: string; description: string; price_cents: number; status: "draft" | "listed" | "sold";
  ebay_sku: string | null; ebay_offer_id: string | null; ebay_item_id: string | null;
};

export type LotDraftResult = { lotId: string; offerId: string; sku: string; title: string; draftsUrl: string };

export function buildLotInventoryItem(cards: LotCard[]) {
  const cond = lotCondition(cards);
  return {
    availability: { shipToLocationAvailability: { quantity: 1 } },
    condition: cond.enum,
    conditionDescriptors: cond.descriptors,
    product: { title: lotTitle(cards), description: lotDescription(cards), aspects: lotAspects(cards) },
  };
}

export function buildLotOffer(cards: LotCard[], sku: string, priceCents: number, env: EbayEnv = {}) {
  if (!Number.isInteger(priceCents) || priceCents <= 0) throw new DraftError("no_price", "Set a price for the lot first.");
  const policies = {
    fulfillmentPolicyId: env.EBAY_FULFILLMENT_POLICY_ID,
    paymentPolicyId: env.EBAY_PAYMENT_POLICY_ID,
    returnPolicyId: env.EBAY_RETURN_POLICY_ID,
  };
  return {
    sku,
    marketplaceId: MARKETPLACE,
    format: "FIXED_PRICE",
    availableQuantity: 1,
    categoryId: LOT_CATEGORY_ID,
    listingDescription: lotDescription(cards),
    pricingSummary: { price: { value: (priceCents / 100).toFixed(2), currency: "USD" } },
    ...(env.EBAY_MERCHANT_LOCATION_KEY ? { merchantLocationKey: env.EBAY_MERCHANT_LOCATION_KEY } : {}),
    ...(Object.values(policies).every(Boolean) ? { listingPolicies: policies } : {}),
  };
}

/** Config + a fresh access token for this user, or the plain-words DraftError. */
async function ebaySession(userId: string, deps: Deps) {
  const f = deps.fetch ?? fetch;
  const cfg = ebayConfig(deps.env);
  const secret = deps.env.EBAY_TOKEN_ENCRYPTION_KEY;
  if (!cfg || !secret) throw new DraftError("not_configured", "eBay is not configured on the server (missing EBAY_* settings).");
  const { data: tok } = await deps.db.from("ebay_tokens").select("refresh_token_enc").eq("user_id", userId).maybeSingle();
  if (!tok) throw new DraftError("not_connected", "Connect your eBay account first.");
  let access: string;
  try {
    access = (await refreshAccessToken(cfg, decrypt(tok.refresh_token_enc as string, secret), f)).accessToken;
  } catch {
    throw new DraftError("not_connected", "Your eBay connection expired. Connect your eBay account again.");
  }
  const headers = { authorization: `Bearer ${access}`, "content-type": "application/json", "content-language": "en-US" };
  return { f, headers, base: `${apiBase(cfg)}/sell/inventory/v1` };
}

const dbFail = (what: string, message: string) => new DraftError("save_failed", `${what}: ${message}`);

/** Undo the database side of a lot that never got an eBay offer (or is cancelled): free the cards, drop the lot. */
async function releaseLot(db: SupabaseClient, lotId: string) {
  await db.from("cards").update({ lot_id: null }).eq("lot_id", lotId);
  await db.from("lot_cards").delete().eq("lot_id", lotId);
  await db.from("lots").delete().eq("id", lotId);
}

/** Refuses a member that has its own live eBay listing/draft (the lot would double-list it). Returns the message or null. */
export async function listingBlockFor(db: SupabaseClient, cards: { id: string; player_names: string; card_number: string }[]): Promise<string | null> {
  const { data, error } = await db.from("listings").select("card_id, status").in("card_id", cards.map((c) => c.id)).in("status", ACTIVE_LISTING_STATUSES);
  if (error) throw dbFail("Checking the cards' listings failed", error.message);
  const rows = (data ?? []) as { card_id: string; status: string | null }[];
  for (const c of cards) {
    const why = activeListingBlock(c, rows.filter((r) => r.card_id === c.id));
    if (why) return why;
  }
  return null;
}

export async function createLotDraft(cardIds: string[], priceCents: number, userId: string, deps: Deps): Promise<LotDraftResult> {
  const ids = [...new Set(cardIds)];
  if (ids.length < MIN_LOT_CARDS) throw new DraftError("not_found", `Pick at least ${MIN_LOT_CARDS} cards for a lot.`);
  if (!Number.isInteger(priceCents) || priceCents <= 0) throw new DraftError("no_price", "Set a price for the lot first.");

  const session = await ebaySession(userId, deps);

  const { data: rows, error } = await deps.db.from("cards").select("*").in("id", ids);
  if (error) throw dbFail("Reading the cards failed", error.message);
  const cards = (rows ?? []) as LotCard[];
  if (cards.length !== ids.length) throw new DraftError("not_found", "One or more of the selected cards no longer exist.");
  for (const c of cards) {
    const why = lotBlock(c);
    if (why) throw new DraftError("in_lot", `${c.player_names} #${c.card_number} cannot go in a lot: ${why}.`);
  }
  const listingWhy = await listingBlockFor(deps.db, cards);
  if (listingWhy) throw new DraftError("in_lot", listingWhy);
  // validates every member's grade and the price before anything is written
  const item = buildLotInventoryItem(cards);
  const lotId = (deps.newId ?? (() => crypto.randomUUID()))();
  const sku = lotSku(lotId);
  const offer = buildLotOffer(cards, sku, priceCents, deps.env);

  // Reserve first, so a second click or the single-card path cannot grab a member while eBay is called.
  // The claim re-checks the lot membership AND the status: a card that sold between the read and the
  // claim is not swept in (the count mismatch below frees the lot again).
  const { error: lotErr } = await deps.db.from("lots").insert({
    id: lotId, user_id: userId, title: item.product.title, description: item.product.description, price_cents: priceCents, status: "draft", ebay_sku: sku,
  });
  if (lotErr) throw dbFail("Saving the lot failed", lotErr.message);
  const { data: claimed, error: claimErr } = await deps.db.from("cards").update({ lot_id: lotId }).in("id", ids).is("lot_id", null).eq("status", "in_stock").select("id");
  if (claimErr || (claimed ?? []).length !== ids.length) {
    await releaseLot(deps.db, lotId);
    if (claimErr) throw dbFail("Reserving the cards failed", claimErr.message);
    throw new DraftError("in_lot", "One of the cards was put in another lot a moment ago. Reload and pick again.");
  }
  const { error: linkErr } = await deps.db.from("lot_cards").insert(ids.map((card_id) => ({ lot_id: lotId, card_id, user_id: userId })));
  if (linkErr) {
    await releaseLot(deps.db, lotId);
    throw dbFail("Saving the lot's cards failed", linkErr.message);
  }

  let offerId: string | undefined;
  try {
    const { f, headers, base } = session;
    await ebayFetch(`${base}/inventory_item/${sku}`, { method: "PUT", headers, body: JSON.stringify(item) }, f, deps.sleep);
    const created = await ebayFetch(`${base}/offer`, { method: "POST", headers, body: JSON.stringify(offer) }, f, deps.sleep);
    offerId = (created.body as { offerId?: string } | null)?.offerId;
    if (!offerId) throw new DraftError("ebay_error", "eBay accepted the request but returned no offer id.");
  } catch (e) {
    await releaseLot(deps.db, lotId); // eBay refused: leave no half-made lot behind
    throw e;
  }

  const { error: saveErr } = await deps.db.from("lots").update({ ebay_offer_id: offerId }).eq("id", lotId);
  if (saveErr) throw new DraftError("save_failed", `The eBay lot draft exists (offer ${offerId}) but saving it here failed: ${saveErr.message}`);
  return { lotId, offerId, sku, title: item.product.title, draftsUrl: DRAFTS_URL };
}

async function loadLot(db: SupabaseClient, lotId: string): Promise<LotRow> {
  const { data, error } = await db.from("lots").select("*").eq("id", lotId).maybeSingle();
  if (error) throw dbFail("Reading the lot failed", error.message);
  if (!data) throw new DraftError("not_found", "Lot not found.");
  return data as LotRow;
}

/** Publish the lot's offer on eBay (only ever called from an explicit user action) and mark the lot listed. */
export async function publishLot(lotId: string, userId: string, deps: Deps): Promise<{ lotId: string; listingId: string | null }> {
  const lot = await loadLot(deps.db, lotId);
  if (lot.status !== "draft") throw new DraftError("not_found", `This lot is already ${lot.status}.`);
  if (!lot.ebay_offer_id) throw new DraftError("not_found", "This lot has no eBay offer to publish.");
  const { f, headers, base } = await ebaySession(userId, deps);
  const res = await ebayFetch(`${base}/offer/${encodeURIComponent(lot.ebay_offer_id)}/publish`, { method: "POST", headers }, f, deps.sleep);
  const listingId = (res.body as { listingId?: string } | null)?.listingId ?? null;
  const { error } = await deps.db.from("lots").update({ status: "listed", ebay_item_id: listingId }).eq("id", lotId);
  if (error) throw new DraftError("save_failed", `The lot is live on eBay (listing ${listingId}) but saving that here failed: ${error.message}`);
  return { lotId, listingId };
}

export type LotSoldResult = { lotId: string; cards: number; totalCents: number; skipped?: string[]; note?: string };

/**
 * A lot sold: every member card becomes sold and gets a sale row (the total split evenly; `priceCents`
 * overrides the lot's list price). Safe to re-run after a partial failure: members that already have this
 * lot's sale row are not given a second one.
 */
export async function markLotSold(lotId: string, deps: Pick<Deps, "db" | "today">, opts: { priceCents?: number; soldAt?: string } = {}): Promise<LotSoldResult> {
  const { db } = deps;
  const lot = await loadLot(db, lotId);
  if (lot.status === "sold") throw new DraftError("not_found", "This lot is already marked sold.");
  const total = opts.priceCents ?? lot.price_cents;
  if (!Number.isInteger(total) || total <= 0) throw new DraftError("no_price", "The sale price must be a positive amount.");

  const { data: links, error: linkErr } = await db.from("lot_cards").select("card_id").eq("lot_id", lotId);
  if (linkErr) throw dbFail("Reading the lot's cards failed", linkErr.message);
  const cardIds = (links ?? []).map((l) => (l as { card_id: string }).card_id);
  if (!cardIds.length) throw new DraftError("not_found", "This lot has no cards.");

  const soldAt = opts.soldAt ?? (deps.today ?? (() => new Date().toISOString().slice(0, 10)))();
  const cascade = soldCascade(lotId, cardIds, total, soldAt);

  const { data: done, error: doneErr } = await db.from("sales").select("card_id").eq("notes", cascade.note).in("card_id", cardIds);
  if (doneErr) throw dbFail("Checking existing sales failed", doneErr.message);
  const have = new Set((done ?? []).map((r) => (r as { card_id: string }).card_id));
  // a member that already has ANY other sale row (sold on its own) must not get a second one
  const { data: anySales, error: anyErr } = await db.from("sales").select("card_id").in("card_id", cardIds);
  if (anyErr) throw dbFail("Checking existing sales failed", anyErr.message);
  const sold = new Set((anySales ?? []).map((r) => (r as { card_id: string }).card_id));
  const skippedIds = cardIds.filter((id) => sold.has(id) && !have.has(id));
  const fresh = cascade.sales.filter((s) => !sold.has(s.card_id));
  if (fresh.length) {
    const { error } = await db.from("sales").insert(fresh);
    if (error) throw dbFail("Saving the sales failed", error.message);
  }
  const { error: cardErr } = await db.from("cards").update(cascade.cardUpdate).in("id", cardIds);
  if (cardErr) throw dbFail("Marking the cards sold failed", cardErr.message);
  const { error: lotErr } = await db.from("lots").update({ status: "sold", sold_at: new Date().toISOString(), price_cents: total }).eq("id", lotId);
  if (lotErr) throw dbFail("Marking the lot sold failed", lotErr.message);
  return {
    lotId, cards: cardIds.length, totalCents: total,
    ...(skippedIds.length ? { skipped: skippedIds, note: `${skippedIds.length} card(s) already had a sale recorded and were not given a second one.` } : {}),
  };
}

/** Cancel a lot that is still a draft: remove the eBay offer and item, free the cards, drop the lot. */
export async function cancelLot(lotId: string, userId: string, deps: Deps): Promise<{ lotId: string }> {
  const lot = await loadLot(deps.db, lotId);
  if (lot.status !== "draft") throw new DraftError("not_found", `A ${lot.status} lot cannot be cancelled here.`);
  if (lot.ebay_offer_id) {
    const { f, headers, base } = await ebaySession(userId, deps);
    const gone = async (path: string) => {
      const res = await f(`${base}/${path}`, { method: "DELETE", headers });
      if (!res.ok && res.status !== 404) throw new DraftError("ebay_error", ebayErrorMessage(res.status, await res.json().catch(() => null)));
    };
    await gone(`offer/${encodeURIComponent(lot.ebay_offer_id)}`);
    if (lot.ebay_sku) await gone(`inventory_item/${encodeURIComponent(lot.ebay_sku)}`);
  }
  await releaseLot(deps.db, lotId);
  return { lotId };
}
