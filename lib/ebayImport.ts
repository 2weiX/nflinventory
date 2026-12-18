// S25: import the owner's eBay offers into the inventory. READ-ONLY on eBay: one GET per inventory page and per SKU, nothing
// is ever published, revised or ended. Offers whose SKU round-trips to one of the user's cards link to it;
// any other offer becomes a new, unverified, otherwise empty card for the owner to fill in (never guessed).

import type { SupabaseClient } from "@supabase/supabase-js";
import { connection, DraftError, ebayFetch, MARKETPLACE, skuFor, type Sleep } from "./ebayDraft.ts";
import type { EbayEnv, FetchLike } from "./ebayAuth.ts";
import { eurUsdRate, usdToEurCents } from "./fx.ts";

export const PAGE_SIZE = 100;
export const MAX_PAGES = 10;

export type Offer = {
  sku?: string; offerId?: string; listingId?: string; status?: string; format?: string;
  pricingSummary?: { price?: { value?: string; currency?: string } };
  listing?: { listingId?: string };
};
export type InventoryItem = { sku?: string; product?: { title?: unknown } };
export type ImportResult = {
  imported: number; linked: number; skipped: number;
  /** one plain-words note per skipped (or partly handled) offer */
  notes: string[];
  /** true when the 10-page cap stopped the run with more inventory items left on eBay */
  truncated: boolean;
  warnings: string[];
};
type Deps = { db: SupabaseClient; env: EbayEnv; fetch?: FetchLike; sleep?: Sleep };

/** Offer status -> listings.status; null = not importable (ENDED and unknown states are skipped with a note).
 * UNPUBLISHED is eBay's draft state - the owner's ruling (18 Dec) is that drafts import too; the original
 * S25 mapping skipped them, which made the import report the owner's own draft as "without an offer" (live). */
export function listingStatus(o: Offer): "active" | "draft" | null {
  if (o.status === "ACTIVE") return "active";
  if (o.status === "UNPUBLISHED") return "draft";
  if (o.status === "PUBLISHED") return listingIdOf(o) ? "active" : "draft";
  return null;
}

const listingIdOf = (o: Offer) => o.listingId ?? o.listing?.listingId ?? null;

/** USD price string ("12.34") -> integer cents, without float drift. Null when unreadable. */
export function usdStringToCents(v: string | undefined): number | null {
  const m = /^\s*(\d+)(?:\.(\d{1,2})\d*)?\s*$/.exec(v ?? "");
  return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
}

/** The card uuid a SKU round-trips to (skuFor strips the dashes), or null for a foreign SKU. */
export function cardIdFromSku(sku: string): string | null {
  if (!/^[0-9a-f]{32}$/i.test(sku)) return null;
  const s = sku.toLowerCase();
  const id = `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
  return skuFor(id) === sku.toLowerCase() ? id : null;
}

export async function importListings(userId: string, deps: Deps): Promise<ImportResult> {
  const { db } = deps;
  const conn = await connection(userId, deps);
  const { f, base } = conn;

  // the stored cents are euro, eBay speaks USD: the rate is never guessed, no rate = no run
  const rate = await eurUsdRate(f).catch(() => null);
  if (!rate) throw new DraftError("ebay_error", "The euro/dollar reference rate is unavailable right now - try the import again in a moment.");

  const headers = { authorization: `Bearer ${await conn.access()}`, "content-language": "en-US", "accept-language": "en-US" };
  const out: ImportResult = { imported: 0, linked: 0, skipped: 0, notes: [], truncated: false, warnings: [...conn.warnings] };
  const skip = (o: Offer, why: string) => { out.skipped++; out.notes.push(`${o.sku ?? o.offerId ?? "offer without id"}: ${why}`); };
  const seen = new Set<string>(); // an offer repeated across pages is handled once

  // The source is the inventory-item list plus one GET /offer?sku= per item. The UNFILTERED GET /offer list is never
  // called: for this seller it answers 400 errorId 25707 "invalid value for a SKU" persistently, even on a clean
  // inventory (live diagnosis 18 Dec, S27b) - an eBay-side defect nothing we hold can change.
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = `${base}/inventory_item?marketplace_id=${MARKETPLACE}&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`;
    const r = await ebayFetch(url, { method: "GET", headers }, f, deps.sleep);
    const body = (r.body ?? {}) as { inventoryItems?: InventoryItem[]; next?: string; total?: number };
    const items = (body.inventoryItems ?? []).filter((i) => i && typeof i === "object");
    const offers: Offer[] = [];
    const titles = new Map<string, string>();
    for (const item of items) {
      if (!item.sku) { skip({}, "the inventory item carries no SKU"); continue; }
      const t = item.product?.title;
      if (typeof t === "string" && t.trim()) titles.set(item.sku, t.trim());
      const o = await ebayFetch(`${base}/offer?marketplace_id=${MARKETPLACE}&sku=${encodeURIComponent(item.sku)}`, { method: "GET", headers }, f, deps.sleep, { allow404: true });
      // 404 (errorId 25713) = this SKU has no offer
      const list = o.status === 200 ? ((o.body ?? {}) as { offers?: Offer[] }).offers ?? [] : [];
      const found = list.filter((x) => x && typeof x === "object");
      if (found.length === 0) { skip({ sku: item.sku }, "inventory item without an offer - not a listing"); continue; }
      for (const x of found) offers.push({ ...x, sku: x.sku ?? item.sku });
    }
    await importPage(offers, userId, db, rate.rate, out, skip, seen, (sku) => titles.get(sku) ?? null);
    const more = !!body.next || (typeof body.total === "number" && (page + 1) * PAGE_SIZE < body.total);
    if (items.length === 0 || !more) break;
    if (page === MAX_PAGES - 1) out.truncated = true;
  }
  if (out.truncated) out.warnings.push(`Stopped after ${MAX_PAGES * PAGE_SIZE} inventory items; eBay holds more than one run reads (the cap is ${MAX_PAGES} pages).`);
  return out;
}

type ListingRow = { id: string; card_id: string; external_id: string | null; status: string };

async function importPage(offers: Offer[], userId: string, db: SupabaseClient, rate: number, out: ImportResult, skip: (o: Offer, why: string) => void, seen: Set<string>, titleOf: (sku: string) => string | null) {
  const fresh = offers.filter((o) => {
    const key = o.offerId ?? "";
    if (key && seen.has(key)) return false;
    if (key) seen.add(key);
    return true;
  });
  const keysOf = (o: Offer) => [o.offerId, listingIdOf(o)].filter((x): x is string => !!x);
  const extIds = [...new Set(fresh.flatMap(keysOf))];
  const skuCardIds = [...new Set(fresh.map((o) => (o.sku ? cardIdFromSku(o.sku) : null)).filter((x): x is string => !!x))];

  const existingListings = new Map<string, ListingRow>();
  if (extIds.length) {
    const { data, error } = await db.from("listings").select("id, card_id, external_id, status").eq("user_id", userId).eq("channel", "ebay").in("external_id", extIds);
    if (error) throw new DraftError("save_failed", error.message);
    for (const l of (data ?? []) as ListingRow[]) if (l.external_id) existingListings.set(l.external_id, l);
  }
  const ownCards = new Set<string>();
  if (skuCardIds.length) {
    const { data, error } = await db.from("cards").select("id").eq("user_id", userId).in("id", skuCardIds);
    if (error) throw new DraftError("save_failed", error.message);
    for (const c of (data ?? []) as { id: string }[]) ownCards.add(c.id);
  }

  for (const o of fresh) {
    if (!o.offerId) { skip(o, "the offer carries no offer id"); continue; }
    if (!o.sku) { skip(o, "the offer carries no SKU"); continue; }
    const status = listingStatus(o);
    if (!status) { skip(o, `offer status ${o.status ?? "unknown"} is not imported`); continue; }
    const usd = usdStringToCents(o.pricingSummary?.price?.value);
    if (o.pricingSummary?.price?.currency && o.pricingSummary.price.currency !== "USD") { skip(o, `price currency ${o.pricingSummary.price.currency} is not USD`); continue; }
    const price_cents = usd === null ? null : usdToEurCents(usd, rate);
    const format = o.format === "FIXED_PRICE" ? "fixed_price" : o.format === "AUCTION" ? "auction" : null;
    const external_id = status === "active" ? (listingIdOf(o) ?? o.offerId) : o.offerId;

    const existing = keysOf(o).map((k) => existingListings.get(k)).find(Boolean);
    if (existing) {
      const { error } = await db.from("listings").update({ external_id, status, price_cents, format }).eq("id", existing.id);
      if (error) { skip(o, `could not update the listing: ${error.message}`); continue; }
      out.linked++;
      continue;
    }

    let cardId = ownCards.has(cardIdFromSku(o.sku) ?? "") ? cardIdFromSku(o.sku) : null;
    const isNew = !cardId;
    if (!cardId) {
      const { data, error } = await db.from("cards").insert({
        user_id: userId, card_number: "", player_names: "", unverified: true,
        status: status === "active" ? "listed" : "in_stock", list_price_cents: price_cents,
        notes: `Imported from eBay (SKU ${o.sku}, offer ${o.offerId}). Player, set and number left empty on purpose: fill them in.`,
      }).select("id").single();
      if (error || !data) { skip(o, `could not create the card: ${error?.message ?? "no row returned"}`); continue; }
      cardId = (data as { id: string }).id;
    }
    // the offer carries no title: the inventory item behind its SKU does (already fetched)
    const title = titleOf(o.sku);
    if (!title) out.warnings.push(`${o.sku}: eBay returned no title for this item; the listing row keeps its SKU and offer id instead.`);
    const { error } = await db.from("listings").insert({
      user_id: userId, card_id: cardId, channel: "ebay", external_id, status, price_cents, format,
      title: title ?? `eBay import · SKU ${o.sku} · offer ${o.offerId}`,
    });
    if (error) { skip(o, `could not save the listing: ${error.message}`); continue; }
    // a listing that was just created for a card we just created is an import; a link otherwise
    if (isNew) out.imported++; else out.linked++;
    existingListings.set(external_id, { id: "", card_id: cardId, external_id, status });
  }
}
