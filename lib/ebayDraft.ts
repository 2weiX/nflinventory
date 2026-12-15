// S11: turn a card row into an eBay *unpublished* offer (a draft) through the Sell Inventory API.
// Never calls publishOffer. Pure payload builders plus an injectable-fetch orchestrator, so it is
// testable without eBay or Supabase.

import type { SupabaseClient } from "@supabase/supabase-js";
import { ebayTitle } from "./format.ts";
import { apiBase, decrypt, ebayConfig, refreshAccessToken, type EbayEnv, type FetchLike } from "./ebayAuth.ts";
import { eurToUsdCents, eurUsdRate } from "./fx.ts";
import type { CardDraft } from "./importer.ts";

export const CATEGORY_ID = "261328"; // Sports Trading Card Singles
export const MARKETPLACE = "EBAY_US";
export const DRAFTS_URL = "https://www.ebay.com/sh/lst/drafts";

export type CardRow = CardDraft & { id: string; lot_id?: string | null };

// --- condition ------------------------------------------------------------------------------------
// eBay's trading-card condition system: graded cards use condition 2750 (enum LIKE_NEW) with grader and
// grade as condition descriptors; ungraded use 4000 (enum USED_VERY_GOOD) with a card-condition
// descriptor. These ids come from eBay's documentation as recalled, not from a live call: re-check
// them against the sandbox before the production cutover (see HANDOFF).
export const CONDITION = {
  graded: { id: "2750", enum: "LIKE_NEW" },
  ungraded: { id: "4000", enum: "USED_VERY_GOOD" },
} as const;

const GRADER_IDS: Record<string, string> = {
  PSA: "275010", BCCG: "275011", BVG: "275012", BGS: "275013", CSG: "275014", CGC: "275015", SGC: "275016",
};
const GRADE_STEPS = ["10", "9.5", "9", "8.5", "8", "7.5", "7", "6.5", "6", "5.5", "5", "4.5", "4", "3.5", "3", "2.5", "2", "1.5", "1"];

export const isGraded = (c: Pick<CardDraft, "grader" | "grade">) => !!(c.grader?.trim() && c.grade?.trim());

export function conditionFor(c: Pick<CardDraft, "grader" | "grade">) {
  const hasGrader = !!c.grader?.trim();
  const hasGrade = !!c.grade?.trim();
  if (hasGrader !== hasGrade) {
    throw new DraftError("no_grade", `This card has a ${hasGrader ? "grader but no grade" : "grade but no grader"}. Set both (for example PSA and 9), or clear both if it is raw, before making an eBay draft.`);
  }
  if (!isGraded(c)) {
    // 40001 = card condition, 400010 = Near Mint or Better
    return { ...CONDITION.ungraded, descriptors: [{ name: "40001", values: ["400010"] }] };
  }
  const grader = GRADER_IDS[c.grader!.trim().toUpperCase()];
  if (!grader) {
    throw new DraftError("no_grade", `eBay does not know the grader "${c.grader!.trim()}". Use one of ${Object.keys(GRADER_IDS).join(", ")}, or clear the grader and grade, before making an eBay draft.`);
  }
  const step = /^\d+(\.\d+)?$/.test(c.grade!.trim()) ? GRADE_STEPS.indexOf(String(Number(c.grade))) : -1;
  if (step < 0) {
    throw new DraftError("no_grade", `The grade "${c.grade!.trim()}" is not a number eBay accepts (1 to 10, in half steps). Fix the grade before making an eBay draft.`);
  }
  return { ...CONDITION.graded, descriptors: [{ name: "27501", values: [grader] }, { name: "27502", values: [`27502${step}`] }] };
}

// --- payloads --------------------------------------------------------------------------------------

/** One eBay SKU per card. Alphanumeric, ≤50 chars. */
export const skuFor = (cardId: string) => cardId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 50);

export function buildAspects(c: CardDraft): Record<string, string[]> {
  const a: Record<string, string[]> = { Sport: ["Football"], League: ["National Football League (NFL)"] };
  const put = (k: string, v: string | number | null | undefined) => {
    if (v !== null && v !== undefined && String(v).trim() !== "") a[k] = [String(v).trim()];
  };
  put("Player/Athlete", c.player_names);
  put("Team", c.team);
  put("Year Manufactured", c.year);
  put("Season", c.year);
  put("Card Manufacturer", c.brand);
  put("Set", c.set_name);
  put("Insert Set", c.subset);
  put("Card Number", c.card_number);
  put("Parallel/Variety", c.parallel ?? "Base");
  put("Print Run", c.serial_to);
  put("Autographed", c.is_auto ? "Yes" : "No");
  const features = [c.is_rookie ? "Rookie" : null, c.is_patch ? "Patch" : null].filter((x): x is string => !!x);
  if (features.length) a["Features"] = features;
  if (isGraded(c)) {
    a["Graded"] = ["Yes"];
    put("Professional Grader", c.grader);
    put("Grade", c.grade);
  } else {
    a["Graded"] = ["No"];
  }
  return a;
}

/** Offer price in cents: list price wins, estimate is the fallback. */
export const priceCents = (c: Pick<CardDraft, "list_price_cents" | "estimate_cents">) => c.list_price_cents ?? c.estimate_cents ?? null;

export function buildInventoryItem(c: CardDraft) {
  const cond = conditionFor(c);
  const title = ebayTitle(c);
  return {
    availability: { shipToLocationAvailability: { quantity: 1 } },
    condition: cond.enum,
    conditionDescriptors: cond.descriptors,
    product: {
      title,
      description: `<p>${escapeHtml(title)}</p>`,
      aspects: buildAspects(c),
      ...(c.ebay_epid ? { epid: c.ebay_epid } : {}),
    },
  };
}

export function buildOffer(c: CardDraft, sku: string, env: EbayEnv = {}, priceUsdCents?: number) {
  const cents = priceCents(c);
  if (cents === null) throw new DraftError("no_price", "Set an estimate or an eBay list price on the card first.");
  // the stored cents are EURO (owner ruling 2026-12-14); the EBAY_US offer carries USD
  // converted at the daily reference rate - createDraft supplies priceUsdCents
  const usd = priceUsdCents ?? cents;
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
    categoryId: CATEGORY_ID,
    listingDescription: `<p>${escapeHtml(ebayTitle(c))}</p>`,
    pricingSummary: { price: { value: (usd / 100).toFixed(2), currency: "USD" } },
    ...(env.EBAY_MERCHANT_LOCATION_KEY ? { merchantLocationKey: env.EBAY_MERCHANT_LOCATION_KEY } : {}),
    ...(Object.values(policies).every(Boolean) ? { listingPolicies: policies } : {}),
  };
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

// --- errors and retry -----------------------------------------------------------------------------------

export type DraftErrorCode = "not_configured" | "not_connected" | "not_found" | "no_price" | "no_grade" | "ebay_error" | "save_failed" | "in_lot";

export class DraftError extends Error {
  code: DraftErrorCode;
  constructor(code: DraftErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** eBay's error body in plain words. */
export function ebayErrorMessage(status: number, body: unknown): string {
  const errs = (body as { errors?: { message?: string; longMessage?: string }[] } | null)?.errors;
  const text = errs?.map((e) => e.longMessage ?? e.message).filter(Boolean).join(" ");
  if (status === 401 || status === 403) return `eBay refused the request (${status}). Connect your eBay account again. ${text ?? ""}`.trim();
  if (status === 429) return "eBay is rate-limiting requests right now. Try again in a minute.";
  if (status >= 500) return `eBay had a problem on its side (${status}). Try again shortly.`;
  return text ? `eBay said: ${text}` : `eBay rejected the request (${status}).`;
}

export const EBAY_TIMEOUT_MS = 20_000;

/** fetch that gives up after `ms` (a hung eBay call must not hold a serverless function until it is killed) and says so in plain words. */
export function timedFetch(f: FetchLike, ms = EBAY_TIMEOUT_MS): FetchLike {
  return async (url, init) => {
    const timeout = AbortSignal.timeout(ms);
    try {
      return await f(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
    } catch (e) {
      if (timeout.aborted) throw new DraftError("ebay_error", "eBay did not answer in time. Nothing was lost; try again in a minute.");
      throw e;
    }
  };
}

export type Sleep = (ms: number) => Promise<void>;
const defaultSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fetch with 2 retries (500 ms, then 1 s) on 429 and 5xx. Each attempt times out after `timeoutMs`; a timeout is not retried (a POST may have landed). */
export async function ebayFetch(url: string, init: RequestInit, f: FetchLike, sleep: Sleep = defaultSleep, timeoutMs = EBAY_TIMEOUT_MS): Promise<{ status: number; body: unknown }> {
  let attempt = 0;
  const timed = timedFetch(f, timeoutMs);
  for (;;) {
    const res = await timed(url, init);
    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt < 2) {
      await sleep(500 * 2 ** attempt++);
      continue;
    }
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) throw new DraftError("ebay_error", ebayErrorMessage(res.status, body));
    return { status: res.status, body };
  }
}

// --- orchestration --------------------------------------------------------------------------------------

export type DraftResult = { offerId: string; listingId: string | null; sku: string; draftsUrl: string; already: boolean };
type Deps = { db: SupabaseClient; env: EbayEnv; fetch?: FetchLike; sleep?: Sleep; timeoutMs?: number };

// Two clicks (or two tabs) on the same card must make ONE eBay offer and ONE listings row. Within this server
// instance the second call joins the first; across instances the unique index on listings(card_id) for
// eBay drafts (migration 0013) turns the loser's insert into a conflict, answered with the winner's row.
const inFlight = new Map<string, Promise<DraftResult>>();

export function createDraft(cardId: string, userId: string, deps: Deps): Promise<DraftResult> {
  const key = `${userId}:${cardId}`;
  const running = inFlight.get(key);
  if (running) return running;
  const p = createDraftOnce(cardId, userId, deps).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

async function createDraftOnce(cardId: string, userId: string, deps: Deps): Promise<DraftResult> {
  const f = timedFetch(deps.fetch ?? fetch, deps.timeoutMs);
  const cfg = ebayConfig(deps.env);
  const secret = deps.env.EBAY_TOKEN_ENCRYPTION_KEY;
  if (!cfg || !secret) throw new DraftError("not_configured", "eBay is not configured on the server (missing EBAY_* settings).");

  const { data: card, error } = await deps.db.from("cards").select("*").eq("id", cardId).maybeSingle();
  if (error) throw new DraftError("save_failed", error.message);
  if (!card) throw new DraftError("not_found", "Card not found.");
  const c = card as CardRow;
  if (c.lot_id) throw new DraftError("in_lot", "This card is part of a lot. Cancel the lot (or sell it) before listing the card on its own.");

  const { data: tok } = await deps.db.from("ebay_tokens").select("refresh_token_enc").eq("user_id", userId).maybeSingle();
  if (!tok) throw new DraftError("not_connected", "Connect your eBay account first.");

  const sku = skuFor(c.id);

  const { data: existing } = await deps.db
    .from("listings").select("id, external_id").eq("card_id", c.id).eq("channel", "ebay").eq("status", "draft").limit(1).maybeSingle();
  if (existing?.external_id) {
    return { offerId: existing.external_id as string, listingId: existing.id as string, sku, draftsUrl: DRAFTS_URL, already: true };
  }

  // the stored cents are euro (owner ruling 2026-12-14): the EBAY_US offer needs USD
  // at the daily reference rate; the rate is never guessed - the draft refuses without it
  const cents = priceCents(c);
  if (cents === null) throw new DraftError("no_price", "Set an estimate or an eBay list price on the card first."); // before any rate call: BigInt(null) would throw a bare TypeError
  const rate = await eurUsdRate(f).catch(() => null);
  if (!rate) throw new DraftError("ebay_error", "The euro/dollar reference rate is unavailable right now - try the draft again in a moment.");
  const offer = buildOffer(c, sku, deps.env, eurToUsdCents(cents, rate.rate)); // validates the price before any eBay call
  conditionFor(c); // and the grade, likewise

  let access: string;
  try {
    access = (await refreshAccessToken(cfg, decrypt(tok.refresh_token_enc as string, secret), f)).accessToken;
  } catch (e) {
    if (e instanceof DraftError) throw e; // a timeout is not an expired connection
    throw new DraftError("not_connected", "Your eBay connection expired. Connect your eBay account again.");
  }
  const headers = { authorization: `Bearer ${access}`, "content-type": "application/json", "content-language": "en-US" };
  const base = `${apiBase(cfg)}/sell/inventory/v1`;

  await ebayFetch(`${base}/inventory_item/${sku}`, { method: "PUT", headers, body: JSON.stringify(buildInventoryItem(c)) }, f, deps.sleep);
  // A previous attempt may have made the offer and then failed to save it here (save_failed): adopt it.
  let offerId: string | undefined;
  const probe = await f(`${base}/offer?sku=${encodeURIComponent(sku)}`, { method: "GET", headers });
  if (probe.status !== 404) { // 404 = no offers for this SKU yet, the normal first-time case
    const body = await probe.json().catch(() => null);
    if (!probe.ok) throw new DraftError("ebay_error", ebayErrorMessage(probe.status, body));
    const offers = (body as { offers?: { offerId?: string; status?: string }[] } | null)?.offers ?? [];
    offerId = offers.find((o) => o.status === "UNPUBLISHED" || o.status === "DRAFT")?.offerId;
  }
  if (!offerId) {
    const created = await ebayFetch(`${base}/offer`, { method: "POST", headers, body: JSON.stringify(offer) }, f, deps.sleep);
    offerId = (created.body as { offerId?: string } | null)?.offerId;
  }
  if (!offerId) throw new DraftError("ebay_error", "eBay accepted the request but returned no offer id.");

  const { data: row, error: saveErr } = await deps.db
    .from("listings")
    .insert({ card_id: c.id, channel: "ebay", external_id: offerId, status: "draft", title: ebayTitle(c), price_cents: priceCents(c), format: "fixed_price" })
    .select("id")
    .single();
  if (saveErr?.code === "23505") {
    // lost the race to another call for this card: its row is the draft, adopt it instead of failing
    const { data: winner } = await deps.db.from("listings").select("id, external_id").eq("card_id", c.id).eq("channel", "ebay").eq("status", "draft").limit(1).maybeSingle();
    if (winner?.external_id) return { offerId: winner.external_id as string, listingId: winner.id as string, sku, draftsUrl: DRAFTS_URL, already: true };
  }
  if (saveErr) throw new DraftError("save_failed", `The eBay draft exists (offer ${offerId}) but saving it here failed: ${saveErr.message}`);
  return { offerId, listingId: row.id as string, sku, draftsUrl: DRAFTS_URL, already: false };
}

export type ReleaseResult = { released: true; ebayOfferDeleted: boolean };

/** S11 lifecycle: release a card's UNPUBLISHED draft. The local listings row is only
 * deleted after eBay's side is accounted for: a GET that 404s proves the offer is gone
 * (a Seller-Hub-deleted draft), a live UNPUBLISHED offer is deleted on eBay first, and a
 * PUBLISHED offer is refused - that one is ended in Seller Hub, not here. A card with no
 * eBay connection is refused rather than blindly deleting the local row. */
export async function releaseDraft(cardId: string, userId: string, deps: Deps): Promise<ReleaseResult> {
  const f = timedFetch(deps.fetch ?? fetch, deps.timeoutMs);
  const cfg = ebayConfig(deps.env);
  const secret = deps.env.EBAY_TOKEN_ENCRYPTION_KEY;
  if (!cfg || !secret) throw new DraftError("not_configured", "eBay is not configured on the server (missing EBAY_* settings).");

  const { data: row } = await deps.db.from("listings").select("id, external_id").eq("card_id", cardId).eq("channel", "ebay").eq("status", "draft").limit(1).maybeSingle();
  if (!row) throw new DraftError("not_found", "This card has no eBay draft to release.");

  const { data: tok } = await deps.db.from("ebay_tokens").select("refresh_token_enc").eq("user_id", userId).maybeSingle();
  if (!tok) throw new DraftError("not_connected", "Connect your eBay account first.");

  let access: string;
  try {
    access = (await refreshAccessToken(cfg, decrypt(tok.refresh_token_enc as string, secret), f)).accessToken;
  } catch (e) {
    if (e instanceof DraftError) throw e;
    throw new DraftError("not_connected", "Your eBay connection expired. Connect your eBay account again.");
  }
  const headers = { authorization: `Bearer ${access}`, "content-language": "en-US" };
  const base = `${apiBase(cfg)}/sell/inventory/v1`;
  const offerId = row.external_id as string;
  let ebayOfferDeleted = false;
  if (offerId) {
    const probe = await f(`${base}/offer/${encodeURIComponent(offerId)}`, { method: "GET", headers });
    if (probe.status !== 404) {
      if (!probe.ok) throw new DraftError("ebay_error", ebayErrorMessage(probe.status, await probe.json().catch(() => null)));
      const offer = (await probe.json().catch(() => null)) as { status?: string } | null;
      if (offer?.status === "PUBLISHED") throw new DraftError("ebay_error", "This draft is already live on eBay. End it in Seller Hub first; then this release cleans up the local row.");
      const del = await f(`${base}/offer/${encodeURIComponent(offerId)}`, { method: "DELETE", headers });
      if (del.status !== 204 && del.status !== 404) throw new DraftError("ebay_error", ebayErrorMessage(del.status, await del.json().catch(() => null)));
      ebayOfferDeleted = true;
    } else {
      ebayOfferDeleted = true; // already gone on eBay
    }
  }
  const { error: delErr } = await deps.db.from("listings").delete().eq("id", row.id as string);
  if (delErr) throw new DraftError("save_failed", `The eBay offer is gone, but deleting the local draft row failed: ${delErr.message}`);
  return { released: true, ebayOfferDeleted };
}
