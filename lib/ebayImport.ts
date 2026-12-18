// S25: import the owner's eBay listings into the inventory. READ-ONLY on eBay: Trading GetMyeBaySelling (ActiveList) for the live
// listings, one GET per inventory page and per SKU for API-created drafts; nothing is ever published, revised or ended. Offers whose SKU round-trips to one of the user's cards link to it;
// any other offer becomes a new, unverified, otherwise empty card for the owner to fill in (never guessed).

import type { SupabaseClient } from "@supabase/supabase-js";
import { connection, DraftError, ebayErrorMessage, ebayFetch, MARKETPLACE, skuFor, type Sleep } from "./ebayDraft.ts";
import { apiBase, type EbayEnv, type FetchLike } from "./ebayAuth.ts";
import { eurUsdRate, usdToEurCents } from "./fx.ts";
import { parseListingTitle, specsFromItemSpecifics, type CardSpecs } from "./listingTitle.ts";

export const PAGE_SIZE = 100;
export const MAX_PAGES = 10;
export const TRADING_PAGE_SIZE = 200;

export type Offer = {
  sku?: string; offerId?: string; listingId?: string; status?: string; format?: string;
  pricingSummary?: { price?: { value?: string; currency?: string } };
  listing?: { listingId?: string };
  specs?: CardSpecs;
};
export type InventoryItem = { sku?: string; product?: { title?: unknown } };
export type ImportResult = {
  imported: number; linked: number; skipped: number; healed: number;
  /** one plain-words note per skipped (or partly handled) offer */
  notes: string[];
  /** true when the 10-page cap stopped the run with more inventory items left on eBay */
  truncated: boolean;
  warnings: string[];
  /** every card this run created or linked (deduplicated), for the pricing pass that follows */
  cardIds: string[];
};
type Deps = { db: SupabaseClient; env: EbayEnv; fetch?: FetchLike; sleep?: Sleep };

/** Offer status -> listings.status; null = not importable (ENDED and unknown states are skipped with a note).
 * UNPUBLISHED is eBay's draft state - the owner's ruling (18 Dec) is that drafts import too; the original
 * S25 mapping skipped them, which made the import report the owner's own draft as "without an offer" (live). */
export function listingStatus(o: Offer): "active" | "draft" | null {
  if (o.status === "UNPUBLISHED") return "draft";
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

export type TradingItem = { itemId: string; sku: string | null; title: string | null; price: string | null; currency: string | null; format: string | null; specs?: CardSpecs };

const unxml = (v: string) => v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const tag = (xml: string, name: string) => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)</${name}>`).exec(xml);
  const v = m ? unxml(m[1]).trim() : "";
  return v || null;
};

/** One GetMyeBaySelling ActiveList page -> items (an item without ItemID is dropped), how many <Item> blocks it held, and the reported total. */
export function parseActiveList(xml: string): { items: TradingItem[]; read: number; total: number | null } {
  const list = /<ActiveList>([\s\S]*?)<\/ActiveList>/.exec(xml)?.[1] ?? "";
  const blocks = [...list.matchAll(/<Item>([\s\S]*?)<\/Item>/g)].map((m) => m[1]);
  const items: TradingItem[] = [];
  for (const b of blocks) {
    const itemId = tag(b, "ItemID");
    if (!itemId || !/^\d+$/.test(itemId)) continue;
    const price = /<CurrentPrice(?:\s+currencyID="([A-Za-z]{3})")?[^>]*>([^<]*)<\/CurrentPrice>/.exec(b);
    const type = tag(b, "ListingType");
    items.push({
      itemId, sku: tag(b, "SKU"), title: tag(b, "Title"),
      price: price ? price[2].trim() : null, currency: price?.[1] ?? null,
      format: type === "Chinese" || type === "Auction" ? "AUCTION" : type && /^(FixedPrice|StoreInventory)/.test(type) ? "FIXED_PRICE" : null,
    });
  }
  const total = Number(/<TotalNumberOfEntries>\s*(\d+)\s*</.exec(list)?.[1]);
  return { items, read: blocks.length, total: Number.isFinite(total) ? total : null };
}

/** One GetItem per live listing: ActiveList carries no ItemSpecifics, but GetItem does (verified live 18 Dec -
 * the owner's site is eBay.de, so the names arrive in German). A failed read costs the item its specs, never the run. */
async function tradingItemSpecs(token: string, f: FetchLike, origin: string, itemId: string): Promise<CardSpecs | undefined> {
  const body = `<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>${itemId}</ItemID><DetailLevel>ReturnAll</DetailLevel><IncludeItemSpecifics>true</IncludeItemSpecifics></GetItemRequest>`;
  const res = await f(`${origin}/ws/api.dll`, {
    method: "POST",
    headers: {
      "X-EBAY-API-SITEID": "0", "X-EBAY-API-CALL-NAME": "GetItem",
      "X-EBAY-API-COMPATIBILITY-LEVEL": "1489", "X-EBAY-API-VERSION": "1489",
      "X-EBAY-API-IAF-TOKEN": token, "Content-Type": "text/xml",
    },
    body,
  });
  if (!res.ok) return undefined;
  const xml = await res.text();
  const pairs: [string, string][] = [...xml.matchAll(/<NameValueList>\s*<Name>([^<]*)<\/Name>\s*<Value>([^<]*)<\/Value>/g)]
    .map((m) => [unxml(m[1]), unxml(m[2])]);
  if (!pairs.length) return undefined;
  const specs = specsFromItemSpecifics(pairs);
  // the listing's own photo: GalleryURL first, then the full-size picture urls
  const photo = /<GalleryURL>([^<]*)<\/GalleryURL>/.exec(xml)?.[1]
    ?? [...xml.matchAll(/<PictureURL>([^<]*)<\/PictureURL>/g)].map((m) => unxml(m[1]))[0]
    ?? null;
  if (photo) specs.photo = unxml(photo);
  return specs;
}

/** The owner's real live listings (Trading API, GetMyeBaySelling ActiveList; a read). The token goes in the IAF header only. */
async function tradingActiveList(token: string, f: FetchLike, apiBase: string, rawFetch: FetchLike): Promise<{ items: TradingItem[]; truncated: boolean; specsFailed: number; specsError: string | null }> {
  const page = await tradingActiveListPages(token, f, apiBase);
  const origin = new URL(apiBase).origin;
  // the shared deadline wrapper carries a 50s TOTAL budget - 30 GetItem reads do not fit behind the ActiveList
  // call. Read the specs with a plain per-call timeout instead, 4 at a time, and report what failed.
  const plain: FetchLike = (url, init) => rawFetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  let failed = 0, firstError: string | null = null;
  const queue = [...page.items];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (;;) {
      const it = queue.shift();
      if (!it) return;
      try {
        it.specs = await tradingItemSpecs(token, plain, origin, it.itemId);
      } catch (e) {
        failed++;
        firstError ??= e instanceof Error ? e.message : String(e);
      }
    }
  }));
  return { ...page, specsFailed: failed, specsError: firstError };
}

async function tradingActiveListPages(token: string, f: FetchLike, apiBase: string): Promise<{ items: TradingItem[]; truncated: boolean }> {
  const items: TradingItem[] = [];
  let read = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const body = `<?xml version="1.0" encoding="utf-8"?><GetMyeBaySellingRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ActiveList><Include>true</Include><Pagination><EntriesPerPage>${TRADING_PAGE_SIZE}</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination></ActiveList><DetailLevel>ReturnAll</DetailLevel></GetMyeBaySellingRequest>`;
    // the Trading endpoint is host-root: /ws/api.dll sits at https://api.ebay.com/ws/api.dll, NOT under the
    // inventory base (calling it through the inventory base 404s silently, which emptied the Trading pass live)
    const res = await f(`${new URL(apiBase).origin}/ws/api.dll`, {
      method: "POST",
      headers: {
        "X-EBAY-API-SITEID": "0", "X-EBAY-API-CALL-NAME": "GetMyeBaySelling",
        "X-EBAY-API-COMPATIBILITY-LEVEL": "1489", "X-EBAY-API-VERSION": "1489",
        "X-EBAY-API-IAF-TOKEN": token, "Content-Type": "text/xml",
      },
      body,
    });
    const xml = await res.text();
    if (!res.ok) throw new DraftError("ebay_error", ebayErrorMessage(res.status, null), res.status);
    if (/<Ack>\s*Failure\s*<\/Ack>/.test(xml)) throw new DraftError("ebay_error", `eBay said: ${tag(xml, "ShortMessage") ?? "the listings request failed"}`);
    const p = parseActiveList(xml);
    items.push(...p.items);
    read += p.read;
    if (p.read === 0 || p.total === null || read >= p.total) return { items, truncated: false };
    if (page === MAX_PAGES) return { items, truncated: true };
  }
  return { items, truncated: false };
}

export async function importListings(userId: string, deps: Deps): Promise<ImportResult> {
  const { db } = deps;
  const conn = await connection(userId, deps);
  const { f, base } = conn;

  // the stored cents are euro, eBay speaks USD: the rate is never guessed, no rate = no run
  const rate = await eurUsdRate(f).catch(() => null);
  if (!rate) throw new DraftError("ebay_error", "The euro/dollar reference rate is unavailable right now - try the import again in a moment.");

  const headers = { authorization: `Bearer ${await conn.access()}`, "content-language": "en-US", "accept-language": "en-US" };
  const out: ImportResult = { imported: 0, linked: 0, skipped: 0, healed: 0, cardIds: [], notes: [], truncated: false, warnings: [...conn.warnings] };
  const skip = (o: Offer, why: string) => { out.skipped++; out.notes.push(`${o.sku ?? o.offerId ?? "offer without id"}: ${why}`); };
  const seen = new Set<string>(); // an offer repeated across pages is handled once

  // Source 2, API-created DRAFTS (UNPUBLISHED, or PUBLISHED without a listing id); live listings belong to the Trading pass below: the inventory-item list plus one GET /offer?sku= per item. The UNFILTERED GET /offer list is never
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
      for (const x of found) {
        const mine = { ...x, sku: x.sku ?? item.sku };
        if (listingStatus(mine) === "active") continue; // live: the Trading pass owns it
        offers.push(mine);
      }
    }
    await importPage(offers, userId, db, rate.rate, out, skip, seen, (o) => (o.sku ? titles.get(o.sku) : null) ?? null);
    const more = !!body.next || (typeof body.total === "number" && (page + 1) * PAGE_SIZE < body.total);
    if (items.length === 0 || !more) break;
    if (page === MAX_PAGES - 1) out.truncated = true;
  }
  // Source 1 (runs second, so a draft row that went live is reconciled in place by its card SKU): the owner's real live listings,
  // read through the Trading API because the Inventory API cannot see classic listings (live diagnosis 18 Dec, S27c).
  try {
    const live = await tradingActiveList(await conn.access(), f, apiBase(conn.cfg), deps.fetch ?? fetch);
    if (live.specsFailed) out.warnings.push(`eBay attributes were unavailable for ${live.specsFailed} of ${live.items.length} listings${live.specsError ? ` (${live.specsError})` : ""} - those cards keep the title-parsed identity.`);
    const titles = new Map<string, string>();
    const offers: Offer[] = [];
    for (const it of live.items) {
      if (it.title) titles.set(it.itemId, it.title);
      offers.push({
        sku: it.sku ?? `item-${it.itemId}`, offerId: it.itemId, listingId: it.itemId, status: "ACTIVE", format: it.format ?? undefined,
        pricingSummary: it.price ? { price: { value: it.price, currency: it.currency ?? "USD" } } : undefined,
        specs: it.specs,
      });
    }
    await importPage(offers, userId, db, rate.rate, out, skip, seen, (o) => titles.get(o.offerId ?? "") ?? null, true); // the Trading source carries the owner's account currency
    if (live.truncated) out.warnings.push(`Stopped after ${MAX_PAGES * TRADING_PAGE_SIZE} live listings; eBay holds more than one run reads.`);
  } catch (e) {
    if (!(e instanceof DraftError) || e.code === "save_failed") throw e;
    out.warnings.push(`Live listings could not be read (${e.message}); only the API-created offers were imported.`);
  }

  if (out.truncated) out.warnings.push(`Stopped after ${MAX_PAGES * PAGE_SIZE} inventory items; eBay holds more than one run reads (the cap is ${MAX_PAGES} pages).`);
  if (out.healed) out.notes.push(`identity filled on ${out.healed} imported card${out.healed === 1 ? "" : "s"}`);
  return out;
}


/** The card identity an offer carries: eBay's ItemSpecifics first (verified live 18 Dec - the owner's site
 * is eBay.de), the listing title as the fallback. The title's "Rookie" marks is_rookie either way. */
function identityFor(o: Offer, title: string | null) {
  const p = parseListingTitle(title);
  const sp = o.specs ?? {};
  return {
    card_number: sp.cardNumber ?? p.cardNumber ?? "",
    player_names: sp.player ?? p.playerNames ?? "",
    year: sp.year ?? p.year ?? null,
    set_name: sp.set ?? null,
    brand: sp.brand ?? null,
    team: sp.team ?? null,
    parallel: sp.parallel ?? null,
    subset: sp.subset ?? null,
    serial_to: sp.serialTo ?? null,
    is_auto: sp.isAuto === true,
    is_patch: sp.isPatch === true,
    is_rookie: /rookie\b/i.test(title ?? "") || false,
    photo_url: sp.photo ?? null,
  };
}

type ListingRow = { id: string; card_id: string; external_id: string | null; status: string; card?: ShellCheck | null };
type ShellCheck = { id: string; unverified: boolean; card_number: string | null; player_names: string | null; notes: string | null };

/** An import-created shell card: unverified, no identity fields, marked by the import note. Only such a card may be deleted by the repair. */
const isShell = (c: ShellCheck | null | undefined) =>
  !!c && c.unverified === true && !(c.card_number ?? "").trim() && !(c.player_names ?? "").trim() && /Imported from eBay/.test(c.notes ?? "");

/** Card numbers and Seller-Hub SKUs differ in dashes, case and hashtags (#RVA-FM vs rvafm): compare alphanumerics only. */
const normKey = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");

function touch(out: ImportResult, id: string) {
  if (!out.cardIds.includes(id)) out.cardIds.push(id);
}

async function importPage(offers: Offer[], userId: string, db: SupabaseClient, rate: number, out: ImportResult, skip: (o: Offer, why: string) => void, seen: Set<string>, titleOf: (o: Offer) => string | null, allowEur = false) {
  const fresh = offers.filter((o) => {
    const key = o.offerId ?? "";
    if (key && seen.has(key)) return false;
    if (key) seen.add(key);
    return true;
  });
  const keysOf = (o: Offer) => [o.offerId, listingIdOf(o)].filter((x): x is string => !!x);
  const extIds = [...new Set(fresh.flatMap(keysOf))];
  // Seller-Hub SKUs are often the CARD NUMBER the owner typed (#82, RVA-FM), not the app's uuid SKU:
  // resolve those against the user's own cards by normalized card number (live 18 Dec: 30 listings fell
  // through to unnamed shell cards because only the uuid round-trip was tried).
  const byNumber = new Map<string, string>();
  const numberKeys = new Set(fresh.map((o) => (cardIdFromSku(o.sku ?? "") ? "" : normKey(o.sku ?? ""))).filter(Boolean));
  if (numberKeys.size) {
    const { data, error } = await db.from("cards").select("id, card_number").eq("user_id", userId);
    if (error) throw new DraftError("save_failed", error.message);
    for (const c of (data ?? []) as { id: string; card_number: string | null }[]) {
      const k = normKey(c.card_number ?? "");
      if (k && numberKeys.has(k) && !byNumber.has(k)) byNumber.set(k, c.id);
    }
  }
  const resolveCardId = (o: Offer): string | null => cardIdFromSku(o.sku ?? "") ?? byNumber.get(normKey(o.sku ?? "")) ?? null;
  const skuCardIds = [...new Set(fresh.map(resolveCardId).filter((x): x is string => !!x))];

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


  // a draft row of the same card (same sku round-trip) is the listing this offer turned into, not a second one
  const draftByCard = new Map<string, ListingRow>();
  if (ownCards.size) {
    const { data, error } = await db.from("listings").select("id, card_id, external_id, status").eq("user_id", userId).eq("channel", "ebay").eq("status", "draft").in("card_id", [...ownCards]);
    if (error) throw new DraftError("save_failed", error.message);
    for (const l of (data ?? []) as ListingRow[]) draftByCard.set(l.card_id, l);
  }

  for (const o of fresh) {
    if (!o.offerId) { skip(o, "the offer carries no offer id"); continue; }
    if (!o.sku) { skip(o, "the offer carries no SKU"); continue; }
    const status = listingStatus(o);
    if (!status) { skip(o, `offer status ${o.status ?? "unknown"} is not imported`); continue; }
    const usd = usdStringToCents(o.pricingSummary?.price?.value);
    const cur = o.pricingSummary?.price?.currency;
    // Trading prices are the owner's account currency (his listings are EUR - live 18 Dec); the inventory API
    // (EBAY_US) stays USD-only. Other currencies are still refused, never guessed.
    if (cur && cur !== "USD" && !(allowEur && cur === "EUR")) { skip(o, `price currency ${cur} is not supported for this source`); continue; }
    const eur = cur === "EUR" ? usdStringToCents(o.pricingSummary?.price?.value) : null;
    if (cur === "EUR" && eur === null) { skip(o, `the price "${o.pricingSummary?.price?.value}" is not a readable euro amount`); continue; }
    const price_cents = eur ?? (usd === null ? null : usdToEurCents(usd, rate));
    const format = o.format === "FIXED_PRICE" ? "fixed_price" : o.format === "AUCTION" ? "auction" : null;
    const external_id = status === "active" ? (listingIdOf(o) ?? o.offerId) : o.offerId;

    const skuCard = resolveCardId(o);
    const existing = keysOf(o).map((k) => existingListings.get(k)).find(Boolean) ?? (status === "active" && skuCard ? draftByCard.get(skuCard) : undefined);
    if (existing) {
      if (skuCard) draftByCard.delete(skuCard);
      // repair pass (live 18 Dec): a listing created for an unknown SKU sits on an empty shell card. When the
      // sku now resolves to a real own card, move the listing and drop the shell - the import heals itself.
      let moved = false;
      const shellId = existing.card_id;
      // a shell is checked and healed regardless of whether the sku resolves: with an empty inventory no
      // shell's sku resolves, and the titles are the only identity these cards will ever get (live 18 Dec)
      const cardQ = await db.from("cards").select("id, unverified, card_number, player_names, notes, set_name, brand, team, parallel, subset, serial_to, is_auto, is_patch, is_rookie").eq("id", shellId).maybeSingle();
      const card = (cardQ.data ?? null) as (ShellCheck & { year: number | null; photo_url: string | null; set_name: string | null; brand: string | null; team: string | null; parallel: string | null; subset: string | null; serial_to: number | null; is_auto: boolean; is_patch: boolean; is_rookie: boolean }) | null;
      if (card) {
        // eBay's ItemSpecifics are the better source: a shell gets the full identity, a card that already
        // carries the title-parsed identity gets only its EMPTY fields filled - a hand edit is never overwritten.
        const id = identityFor(o, titleOf(o));
        const fill: Record<string, unknown> = {};
        for (const f of ["card_number", "player_names", "year", "set_name", "brand", "team", "parallel", "subset", "serial_to", "photo_url"] as const) {
          const v = id[f];
          if ((v === null || v === "" || v === undefined) === false && (card[f] == null || card[f] === "")) fill[f] = v;
        }
        for (const f of ["is_auto", "is_patch", "is_rookie"] as const) {
          if (id[f] === true && card[f] === false) fill[f] = true;
        }
        if (Object.keys(fill).length) {
          const upd = await db.from("cards").update(fill).eq("id", shellId);
          if (upd.error) out.notes.push(`${o.sku}: the card identity could not be saved (${upd.error.message})`);
          else out.healed++;
        }
        if (isShell(card) && skuCard && shellId !== skuCard) {
          const upd = await db.from("listings").update({ external_id, status, price_cents, format, card_id: skuCard }).eq("id", existing.id);
          if (!upd.error) {
            moved = true;
            const del = await db.from("cards").delete().eq("id", shellId);
            if (del.error) out.warnings.push(`Left an empty imported card in place (its listing moved, removing the shell failed: ${del.error.message}).`);
          } else out.warnings.push(`The listing for ${o.sku} could not be moved to its card (${upd.error.message}).`);
        }
      }
      const { error } = await db.from("listings").update(moved ? { status, price_cents, format } : { external_id, status, price_cents, format }).eq("id", existing.id);
      if (error) { skip(o, `could not update the listing: ${error.message}`); continue; }
      out.linked++;
      touch(out, moved && skuCard ? skuCard : shellId);
      continue;
    }

    let cardId = skuCard && ownCards.has(skuCard) ? skuCard : null;
    const isNew = !cardId;
    if (!cardId) {
      const id = identityFor(o, titleOf(o));
      const { data, error } = await db.from("cards").insert({
        user_id: userId, ...id, unverified: true,
        status: status === "active" ? "listed" : "in_stock", list_price_cents: price_cents,
        notes: `Imported from eBay (SKU ${o.sku}, ${o.offerId === listingIdOf(o) ? "listing" : "offer"} ${o.offerId}). Identity from the listing's eBay attributes - check it.`,
      }).select("id").single();
      if (error || !data) { skip(o, `could not create the card: ${error?.message ?? "no row returned"}`); continue; }
      cardId = (data as { id: string }).id;
    }
    // the offer carries no title: the inventory item behind its SKU (or the Trading item) does (already fetched)
    const title = titleOf(o);
    if (!title) out.warnings.push(`${o.sku}: eBay returned no title for this item; the listing row keeps its SKU and offer id instead.`);
    const { error } = await db.from("listings").insert({
      user_id: userId, card_id: cardId, channel: "ebay", external_id, status, price_cents, format,
      title: title ?? `eBay import · SKU ${o.sku} · offer ${o.offerId}`,
    });
    if (error) { skip(o, `could not save the listing: ${error.message}`); continue; }
    // a listing that was just created for a card we just created is an import; a link otherwise
    if (isNew) out.imported++; else out.linked++;
    touch(out, cardId);
    existingListings.set(external_id, { id: "", card_id: cardId, external_id, status });
  }
}
