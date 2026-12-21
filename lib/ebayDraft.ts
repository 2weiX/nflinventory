// S11: turn a card row into an eBay *unpublished* offer (a draft) through the Sell Inventory API.
// Never calls publishOffer. Pure payload builders plus an injectable-fetch orchestrator, so it is
// testable without eBay or Supabase.

import type { SupabaseClient } from "@supabase/supabase-js";
import { ebayTitle } from "./format.ts";
import { apiBase, decrypt, EbayAuthError, ebayConfig, refreshAccessToken, refreshExpiry, type EbayConfig, type EbayEnv, type FetchLike } from "./ebayAuth.ts";
import { eurToUsdCents, eurUsdRate } from "./fx.ts";
import type { CardDraft } from "./importer.ts";

export const CATEGORY_ID = "261328"; // Sports Trading Card Singles
export const MARKETPLACE = "EBAY_US";
export const DRAFTS_URL = "https://www.ebay.com/sh/lst/drafts";

export type CardRow = CardDraft & { id: string; lot_id?: string | null };

// --- condition ------------------------------------------------------------------------------------
// eBay's trading-card condition system: graded cards use condition 2750 (enum LIKE_NEW) with grader and
// grade as condition descriptors; ungraded use 4000 (enum USED_VERY_GOOD) with a card-condition
// descriptor. These ids were first written from memory; lib/ebayConditions.ts checks them against eBay's
// live condition policy for CATEGORY_ID (its live test, lib/ebayConditions.test.ts, runs when sandbox keys
// and EBAY_ENV=sandbox are set: run it before the first real draft).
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

/** The scanned card photos, served publicly by the harness's photo store (photos-static funnel path).
 * Same pattern as the lot draft (draft_from_card): front.jpg + back.jpg per card. */
export const PHOTO_BASE_URL = process.env.PHOTO_BASE_URL || "https://dennis.taila812b8.ts.net/photos";
export const photoUrls = (cardId: string, userId: string) =>
  [`${PHOTO_BASE_URL}/${userId}/${cardId}/front.jpg`, `${PHOTO_BASE_URL}/${userId}/${cardId}/back.jpg`];

export function buildInventoryItem(c: CardDraft, imageUrls: string[] = []) {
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
      ...(imageUrls.length ? { imageUrls } : {}),
      ...(c.ebay_epid ? { epid: c.ebay_epid } : {}),
    },
  };
}

// --- S28a: the draft spec (format, price, duration, extras) --------------------------------------------
// Verified against eBay's Inventory API spec (inventory_api.json, 2026-12-21):
//  - FIXED_PRICE listingDuration "must be set to GTC"; only auctions take DAYS_n (DAYS_1/3/5/7/10 offered here).
//  - AUCTION (task contract, S28a): pricingSummary.price is the START price; pricingSummary.buyItNowPrice is the optional Buy It Now price.
//  - Best Offer is listingPolicies.bestOfferTerms.bestOfferEnabled.
export const AUCTION_DAYS = [1, 3, 5, 7, 10] as const;
export type DraftSpec = {
  format: "fixed_price" | "auction";
  /** EURO cents: the fixed price, or the AUCTION START price. */
  priceCents: number;
  /** Auction only (fixed price is always GTC). Omitted: auction 7 days. */
  durationDays?: 1 | 3 | 5 | 7 | 10;
  /** Auction only; EURO cents; omitted = no Buy It Now. */
  buyItNowCents?: number;
  /** Fixed price only. */
  bestOffer?: boolean;
  /** 1..10, omitted = 1. */
  quantity?: number;
};

/** A malformed draft spec: the caller's fault (HTTP 400), kept apart from DraftError so the other routes' status maps stay as they are. */
export class DraftSpecError extends Error {}
const badSpec = (m: string) => new DraftSpecError(m);
const isPosInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

/** Validates an untrusted spec (route body). undefined/null = no spec; anything malformed throws bad_spec. */
export function parseDraftSpec(raw: unknown): DraftSpec | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw badSpec("The draft settings must be an object.");
  const r = raw as Record<string, unknown>;
  if (r.format !== "fixed_price" && r.format !== "auction") throw badSpec('The format must be "fixed_price" or "auction".');
  if (!isPosInt(r.priceCents)) throw badSpec("The price must be more than zero.");
  const spec: DraftSpec = { format: r.format, priceCents: r.priceCents };
  if (r.durationDays !== undefined) {
    if (r.format !== "auction") throw badSpec("A fixed-price listing runs until cancelled (GTC); only auctions take a duration.");
    if (!(AUCTION_DAYS as readonly unknown[]).includes(r.durationDays)) throw badSpec("An auction runs 1, 3, 5, 7 or 10 days.");
    spec.durationDays = r.durationDays as DraftSpec["durationDays"];
  }
  if (r.buyItNowCents !== undefined) {
    if (r.format !== "auction") throw badSpec("Buy It Now applies to auctions only.");
    if (!isPosInt(r.buyItNowCents)) throw badSpec("The Buy It Now price must be more than zero.");
    if (r.buyItNowCents <= r.priceCents) throw badSpec("The Buy It Now price must be higher than the start price.");
    spec.buyItNowCents = r.buyItNowCents;
  }
  if (r.bestOffer !== undefined) {
    if (typeof r.bestOffer !== "boolean") throw badSpec("bestOffer must be true or false.");
    if (r.bestOffer && r.format !== "fixed_price") throw badSpec("Best Offer applies to fixed-price listings only.");
    spec.bestOffer = r.bestOffer;
  }
  if (r.quantity !== undefined) {
    if (!isPosInt(r.quantity) || r.quantity > 10) throw badSpec("The quantity must be a whole number from 1 to 10.");
    if (r.format === "auction" && r.quantity !== 1) throw badSpec("An auction sells one item (quantity 1).");
    spec.quantity = r.quantity;
  }
  return spec;
}

/**
 * The eBay offer body. No spec = the one-click fixed-price offer (no listingDuration sent, quantity 1).
 * With a spec, priceUsdCents / buyItNowUsdCents are the spec's euro cents converted at the daily rate.
 */
export function buildOffer(c: CardDraft, sku: string, env: EbayEnv = {}, priceUsdCents?: number, spec?: DraftSpec, buyItNowUsdCents?: number) {
  const cents = spec ? spec.priceCents : priceCents(c);
  if (cents === null) throw new DraftError("no_price", "Set an estimate or an eBay list price on the card first.");
  if (spec) parseDraftSpec(spec); // the same rules, whoever calls
  // the stored cents are EURO (owner ruling 2026-12-14); the EBAY_US offer carries USD
  // converted at the daily reference rate - createDraft supplies priceUsdCents
  const usd = priceUsdCents ?? cents;
  const dollars = (n: number) => ({ value: (n / 100).toFixed(2), currency: "USD" });
  const auction = spec?.format === "auction";
  const policies = {
    fulfillmentPolicyId: env.EBAY_FULFILLMENT_POLICY_ID,
    paymentPolicyId: env.EBAY_PAYMENT_POLICY_ID,
    returnPolicyId: env.EBAY_RETURN_POLICY_ID,
  };
  const listingPolicies = {
    ...(Object.values(policies).every(Boolean) ? policies : {}),
    ...(spec?.bestOffer ? { bestOfferTerms: { bestOfferEnabled: true } } : {}),
  };
  const bin = buyItNowUsdCents ?? (spec?.buyItNowCents !== undefined ? spec.buyItNowCents : undefined);
  return {
    sku,
    marketplaceId: MARKETPLACE,
    format: auction ? "AUCTION" : "FIXED_PRICE",
    availableQuantity: spec?.quantity ?? 1,
    categoryId: CATEGORY_ID,
    listingDescription: `<p>${escapeHtml(ebayTitle(c))}</p>`,
    pricingSummary: auction
      ? { price: dollars(usd), ...(bin !== undefined ? { buyItNowPrice: dollars(bin) } : {}) }
      : { price: dollars(usd) },
    ...(spec ? { listingDuration: auction ? `DAYS_${spec.durationDays ?? 7}` : "GTC" } : {}),
    ...(env.EBAY_MERCHANT_LOCATION_KEY ? { merchantLocationKey: env.EBAY_MERCHANT_LOCATION_KEY } : {}),
    ...(Object.keys(listingPolicies).length ? { listingPolicies } : {}),
  };
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

// --- errors and retry -----------------------------------------------------------------------------------

export type DraftErrorCode = "not_configured" | "not_connected" | "not_found" | "no_price" | "no_grade" | "ebay_error" | "save_failed" | "in_lot";

export class DraftError extends Error {
  code: DraftErrorCode;
  /** HTTP status eBay answered with; 0 = no answer at all (network failure or timeout). */
  ebayStatus?: number;
  constructor(code: DraftErrorCode, message: string, ebayStatus?: number) {
    super(message);
    this.code = code;
    this.ebayStatus = ebayStatus;
  }
}

/** The outcome of the request is unknown: eBay may or may not have acted on it. */
export const isAmbiguous = (e: unknown): e is DraftError => e instanceof DraftError && e.ebayStatus !== undefined && (e.ebayStatus === 0 || e.ebayStatus >= 500);

/** eBay's error body in plain words. */
export function ebayErrorMessage(status: number, body: unknown): string {
  const errs = (body as { errors?: { message?: string; longMessage?: string }[] } | null)?.errors;
  const text = errs?.map((e) => e.longMessage ?? e.message).filter(Boolean).join(" ");
  if (status === 401 || status === 403) return `eBay refused the request (${status}). Connect your eBay account again. ${text ?? ""}`.trim();
  if (status === 429) return "eBay is rate-limiting requests right now. Try again in a minute.";
  if (status >= 500) return `eBay had a problem on its side (${status}). Try again shortly.`;
  return text ? `eBay said: ${text}` : `eBay rejected the request (${status}).`;
}

export type Sleep = (ms: number) => Promise<void>;
const defaultSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export type FetchOpts = {
  /** Retry 5xx and network failures too (default). Off for a request that creates something: the first try may have worked. 429 always retries. */
  retry5xx?: boolean;
  /** A 404 is an answer, not an error: returns { status: 404, body } instead of throwing. */
  allow404?: boolean;
};

/** fetch with 2 retries (500 ms, then 1 s) on 429 and 5xx. */
export async function ebayFetch(url: string, init: RequestInit, f: FetchLike, sleep: Sleep = defaultSleep, opts: FetchOpts = {}): Promise<{ status: number; body: unknown }> {
  const retry5xx = opts.retry5xx ?? true;
  let attempt = 0;
  for (;;) {
    let res: Response;
    try {
      res = await f(url, init);
    } catch (e) {
      if (e instanceof DraftError) {
        if (retry5xx && e.ebayStatus === 0 && attempt < 2) { await sleep(500 * 2 ** attempt++); continue; }
        throw e;
      }
      // the caller's own abort is the caller's decision: surface it, never mask it as a network failure
      if (init?.signal?.aborted) throw e;
      if (retry5xx && attempt < 2) { await sleep(500 * 2 ** attempt++); continue; }
      throw new DraftError("ebay_error", "Could not reach eBay. Try again shortly.", 0);
    }
    const retryable = res.status === 429 || (retry5xx && res.status >= 500);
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
    if (opts.allow404 && res.status === 404) return { status: 404, body };
    if (!res.ok) {
        console.error(`ebay ${res.status} on ${new URL(url).pathname}`);  // no headers, no body: which endpoint refused, for the logs
        throw new DraftError("ebay_error", ebayErrorMessage(res.status, body), res.status);
      }
    return { status: res.status, body };
  }
}

/** Every eBay call gets a timeout, and the whole orchestration a deadline, so the route answers cleanly instead of being killed. */
export const EBAY_CALL_TIMEOUT_MS = 12_000;
export const EBAY_TOTAL_BUDGET_MS = 50_000;

export function withDeadline(f: FetchLike, perCallMs = EBAY_CALL_TIMEOUT_MS, totalMs = EBAY_TOTAL_BUDGET_MS, now: () => number = Date.now): FetchLike {
  const started = now();
  return async (url, init) => {
    const left = totalMs - (now() - started);
    if (left <= 0) throw new DraftError("ebay_error", "eBay is taking too long. Try again shortly.", 0);
    try {
      return await f(url, { ...init, signal: AbortSignal.timeout(Math.min(perCallMs, left)) });
    } catch (e) {
      if (e instanceof DraftError) throw e;
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      throw new DraftError("ebay_error", timedOut ? "eBay did not answer in time. Try again shortly." : "Could not reach eBay. Try again shortly.", 0);
    }
  };
}

/** A fresh user access token, with the failure told apart: a dead grant needs a reconnect, a blip needs a retry. */
export async function userAccessToken(cfg: EbayConfig, refreshTokenEnc: string, secret: string, f: FetchLike, scopes?: string[]): Promise<string> {
  let refresh: string;
  try {
    refresh = decrypt(refreshTokenEnc, secret);
  } catch {
    throw new DraftError("not_connected", "The stored eBay connection cannot be read any more. Connect your eBay account again.");
  }
  try {
    return (await refreshAccessToken(cfg, refresh, f, scopes)).accessToken;
  } catch (e) {
    if (e instanceof DraftError) throw e;
    const kind = e instanceof EbayAuthError ? e.kind : "other";
    if (kind === "invalid_grant") throw new DraftError("not_connected", "Your eBay connection expired or was revoked. Connect your eBay account again.");
    if (kind === "invalid_scope") throw new DraftError("not_connected", "Your eBay connection needs to be renewed once to cover the new data scope - open the eBay page and connect again.");
    if (kind === "transient") {
      // a per-call deadline fired inside the token call: that is a timeout, not a renewal failure
      if (e instanceof Error && /did not answer in time/.test(e.message)) throw new DraftError("ebay_error", "eBay did not answer in time. Try again shortly.", 503);
      throw new DraftError("ebay_error", "eBay could not renew your connection just now (a temporary problem). Try again in a minute - no need to reconnect.", 503);
    }
    throw new DraftError("ebay_error", `eBay refused the app's sign-in (${e instanceof Error ? e.message : "unknown"}). This is a server setting, not your account.`);
  }
}

type OfferRow = { offerId?: string; status?: string };

/** Offers eBay holds for a SKU (empty when it has none). Same retry/backoff as every other call. */
async function listOffers(base: string, headers: Record<string, string>, sku: string, f: FetchLike, sleep?: Sleep): Promise<OfferRow[]> {
  const r = await ebayFetch(`${base}/offer?sku=${encodeURIComponent(sku)}`, { method: "GET", headers }, f, sleep, { allow404: true });
  return ((r.body as { offers?: OfferRow[] } | null)?.offers ?? []).filter((o) => o && typeof o === "object");
}

const isDraftStatus = (o: OfferRow) => o.status === "UNPUBLISHED" || o.status === "DRAFT";

// --- documented v1 limits: see docs/EBAY_LIMITS.md ---------------------------------------------------

// --- orchestration --------------------------------------------------------------------------------------

export type DraftResult = { offerId: string; listingId: string | null; sku: string; draftsUrl: string; already: boolean; warnings: string[] };
type Deps = { db: SupabaseClient; env: EbayEnv; fetch?: FetchLike; sleep?: Sleep };

/** Config, the user's stored grant, and a deadline-bound fetch. Throws the plain-words DraftError. */
export async function connection(userId: string, deps: Deps) {
  const cfg = ebayConfig(deps.env);
  const secret = deps.env.EBAY_TOKEN_ENCRYPTION_KEY;
  if (!cfg || !secret) throw new DraftError("not_configured", "eBay is not configured on the server (missing EBAY_* settings).");
  const { data: tok } = await deps.db.from("ebay_tokens").select("refresh_token_enc, refresh_expires_at").eq("user_id", userId).maybeSingle();
  if (!tok) throw new DraftError("not_connected", "Connect your eBay account first.");
  const f = withDeadline(deps.fetch ?? fetch);
  const warnings: string[] = [];
  const expiry = refreshExpiry(tok.refresh_expires_at as string | null);
  if (expiry === "soon") warnings.push(`Your eBay connection lapses on ${String(tok.refresh_expires_at).slice(0, 10)}. Reconnect on the eBay page before then.`);
  return {
    cfg, f, warnings, base: `${apiBase(cfg)}/sell/inventory/v1`,
    access: (scopes?: string[]) => userAccessToken(cfg, tok.refresh_token_enc as string, secret, f, scopes),
  };
}

// One draft per (user, card) at a time: a concurrent call awaits the first execution and returns the
// same offer, instead of racing it to a duplicate offer (the eng-hardening concurrency test).
const inFlightDrafts = new Map<string, Promise<DraftResult>>();

export async function createDraft(cardId: string, userId: string, deps: Deps, spec?: DraftSpec): Promise<DraftResult> {
  const key = `${userId}:${cardId}`;
  const running = inFlightDrafts.get(key);
  if (running) return running;
  const run = createDraftOnce(cardId, userId, deps, spec);
  inFlightDrafts.set(key, run);
  try {
    return await run;
  } finally {
    inFlightDrafts.delete(key);
  }
}

async function createDraftOnce(cardId: string, userId: string, deps: Deps, spec?: DraftSpec): Promise<DraftResult> {
  const checked = spec ? parseDraftSpec(spec) : undefined; // refuse a bad spec before any lookup or eBay call
  const { data: card, error } = await deps.db.from("cards").select("*").eq("id", cardId).maybeSingle();
  if (error) throw new DraftError("save_failed", error.message);
  if (!card) throw new DraftError("not_found", "Card not found.");
  const c = card as CardRow;
  if (c.lot_id) throw new DraftError("in_lot", "This card is part of a lot. Cancel the lot (or sell it) before listing the card on its own.");

  const conn = await connection(userId, deps);
  const { f, base, warnings } = conn;
  const sku = skuFor(c.id);

  const { data: existing } = await deps.db
    .from("listings").select("id, external_id").eq("card_id", c.id).eq("channel", "ebay").eq("status", "draft").limit(1).maybeSingle();
  if (existing?.external_id) {
    // The local row is a claim, eBay is the truth: a draft deleted in Seller Hub must not haunt the card forever.
    const headers = { authorization: `Bearer ${await conn.access()}`, "content-language": "en-US", "accept-language": "en-US" };
    const live = await ebayFetch(`${base}/offer/${encodeURIComponent(existing.external_id as string)}`, { method: "GET", headers }, f, deps.sleep, { allow404: true });
    if (live.status !== 404) {
      if ((live.body as { status?: string } | null)?.status === "PUBLISHED") {
        throw new DraftError("ebay_error", "This card's offer is already live on eBay. Manage it in Seller Hub.");
      }
      // refresh the stored photos on an existing draft too (live 18 Dec: drafts created while the
      // photo store answered 501 shipped without images; re-pressing Create eBay draft now heals them)
      const photos0 = photoUrls(c.id, userId);
      let hasPhotos0 = false;
      try {
        hasPhotos0 = (await f(photos0[0], { method: "HEAD" })).ok;
      } catch { /* keep the draft as it is */ }
      if (hasPhotos0) {
        await ebayFetch(`${base}/inventory_item/${sku}`, { method: "PUT", headers, body: JSON.stringify(buildInventoryItem(c, photos0)) }, f, deps.sleep);
        warnings.push("Photos attached to the existing draft.");
      }
      return { offerId: existing.external_id as string, listingId: existing.id as string, sku, draftsUrl: DRAFTS_URL, already: true, warnings };
    }
    const { error: dropErr } = await deps.db.from("listings").delete().eq("id", existing.id as string);
    if (dropErr) throw new DraftError("save_failed", `The old eBay draft is gone from Seller Hub, but removing the local row failed: ${dropErr.message}`);
    // fall through: make a fresh draft
  }

  // the stored cents are euro (owner ruling 2026-12-14): the EBAY_US offer needs USD
  // at the daily reference rate; the rate is never guessed - the draft refuses without it
  const cents = checked ? checked.priceCents : priceCents(c);
  if (cents === null) throw new DraftError("no_price", "Set an estimate or an eBay list price on the card first."); // validate BEFORE the fx call
  const rate = await eurUsdRate(f).catch(() => null);
  if (!rate) throw new DraftError("ebay_error", "The euro/dollar reference rate is unavailable right now - try the draft again in a moment.");
  const offer = buildOffer(c, sku, deps.env, eurToUsdCents(cents, rate.rate), checked, checked?.buyItNowCents !== undefined ? eurToUsdCents(checked.buyItNowCents, rate.rate) : undefined); // validates the price again inside
  conditionFor(c); // and the grade, likewise

  const headers = { authorization: `Bearer ${await conn.access()}`, "content-type": "application/json", "content-language": "en-US", "accept-language": "en-US" };

  // Look at the SKU's offers BEFORE the inventory-item PUT: that PUT rewrites the item a PUBLISHED listing is
  // built from, so it must never run when the SKU is live. A leftover unpublished offer (a previous attempt
  // that made the offer but failed to save it here) is adopted.
  const offers = await listOffers(base, headers, sku, f, deps.sleep);
  const blocking = offers.find((o) => !isDraftStatus(o));
  if (blocking) {
    throw new DraftError("ebay_error", `This card already has an eBay offer in state ${blocking.status ?? "unknown"}. Manage it in Seller Hub; nothing was changed.`);
  }
  let offerId = offers[0]?.offerId;

  // the listing's photos: the scan store's front/back for this card (owner ruling 16 Dec: every
  // listing carries the final photos). A card without photos drafts but cannot be published.
  const photos = photoUrls(c.id, userId);
  let hasPhotos = false;
  try {
    const head = await f(photos[0], { method: "HEAD" });
    hasPhotos = head.ok;
  } catch { /* a dead photo store drafts without images; publish will refuse */ }
  if (!hasPhotos) warnings.push("No photo on file for this card - the draft is created, but eBay will refuse to publish it until images exist.");

  await ebayFetch(`${base}/inventory_item/${sku}`, { method: "PUT", headers, body: JSON.stringify(buildInventoryItem(c, hasPhotos ? photos : [])) }, f, deps.sleep);

  if (!offerId) offerId = await createOfferOnce(base, headers, sku, offer, f, deps.sleep);
  if (!offerId) throw new DraftError("ebay_error", "eBay accepted the request but returned no offer id.");

  const { data: row, error: saveErr } = await deps.db
    .from("listings")
    .insert({ card_id: c.id, channel: "ebay", external_id: offerId, status: "draft", title: ebayTitle(c), price_cents: cents, format: checked?.format ?? "fixed_price" })
    .select("id")
    .single();
  if (saveErr) {
    // lost an insert race to another instance (unique violation): adopt the winner's draft
    if ((saveErr as { code?: string }).code === "23505") {
      const { data: winner } = await deps.db.from("listings").select("id, external_id").eq("card_id", c.id).maybeSingle();
      if (winner?.external_id) return { offerId: winner.external_id as string, listingId: winner.id as string, sku, draftsUrl: DRAFTS_URL, already: true, warnings };
    }
    throw new DraftError("save_failed", `The eBay draft exists (offer ${offerId}) but saving it here failed: ${saveErr.message}`);
  }
  return { offerId, listingId: row.id as string, sku, draftsUrl: DRAFTS_URL, already: false, warnings };
}

/**
 * POST /offer exactly once per attempt, never retried blindly: when eBay answers 5xx (or does not answer) the
 * offer may have been created anyway, so the SKU is probed before any further POST. Whatever happens, a
 * SKU ends with one offer: the probe adopts what the earlier attempt made.
 */
export async function createOfferOnce(base: string, headers: Record<string, string>, sku: string, offer: unknown, f: FetchLike, sleep: Sleep = defaultSleep): Promise<string | undefined> {
  let last: DraftError | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const created = await ebayFetch(`${base}/offer`, { method: "POST", headers, body: JSON.stringify(offer) }, f, sleep, { retry5xx: false });
      return (created.body as { offerId?: string } | null)?.offerId;
    } catch (e) {
      if (!isAmbiguous(e)) throw e;
      last = e;
    }
    const found = (await listOffers(base, headers, sku, f, sleep)).find(isDraftStatus);
    if (found?.offerId) return found.offerId;
    if (attempt < 2) await sleep(500 * 2 ** attempt);
  }
  throw last!;
}

export type ReconcileResult = { checked: number; dropped: string[]; live: string[]; failed: number };

/**
 * Compares the user's local eBay draft rows with eBay. A draft whose offer 404s (deleted in Seller Hub) is dropped
 * from the local list; one that is PUBLISHED is reported, not touched. A transient failure on one row leaves that
 * row alone and is counted, it never drops anything.
 */
export async function reconcileDrafts(userId: string, deps: Deps): Promise<ReconcileResult> {
  const conn = await connection(userId, deps);
  const { data: rows, error } = await deps.db
    .from("listings").select("id, card_id, external_id").eq("channel", "ebay").eq("status", "draft").not("external_id", "is", null).limit(50);
  if (error) throw new DraftError("save_failed", error.message);
  const out: ReconcileResult = { checked: 0, dropped: [], live: [], failed: 0 };
  const list = (rows ?? []) as { id: string; card_id: string; external_id: string }[];
  if (!list.length) return out;
  const headers = { authorization: `Bearer ${await conn.access()}`, "content-language": "en-US", "accept-language": "en-US" };
  for (const r of list) {
    try {
      const res = await ebayFetch(`${conn.base}/offer/${encodeURIComponent(r.external_id)}`, { method: "GET", headers }, conn.f, deps.sleep, { allow404: true });
      out.checked++;
      if (res.status === 404) {
        const { error: delErr } = await deps.db.from("listings").delete().eq("id", r.id);
        if (delErr) out.failed++;
        else out.dropped.push(r.card_id);
      } else if ((res.body as { status?: string } | null)?.status === "PUBLISHED") {
        out.live.push(r.card_id);
      }
    } catch {
      out.failed++;
    }
  }
  return out;
}

export type ReleaseResult = { released: true; ebayOfferDeleted: boolean };

/** S11 lifecycle: release a card's UNPUBLISHED draft. The local listings row is only
 * deleted after eBay's side is accounted for: a GET that 404s proves the offer is gone
 * (a Seller-Hub-deleted draft), a live UNPUBLISHED offer is deleted on eBay first, and a
 * PUBLISHED offer is refused - that one is ended in Seller Hub, not here. A card with no
 * eBay connection is refused rather than blindly deleting the local row. */
export async function releaseDraft(cardId: string, userId: string, deps: Deps): Promise<ReleaseResult> {
  const cfg = ebayConfig(deps.env);
  if (!cfg || !deps.env.EBAY_TOKEN_ENCRYPTION_KEY) throw new DraftError("not_configured", "eBay is not configured on the server (missing EBAY_* settings).");

  const { data: row } = await deps.db.from("listings").select("id, external_id").eq("card_id", cardId).eq("channel", "ebay").eq("status", "draft").limit(1).maybeSingle();
  if (!row) throw new DraftError("not_found", "This card has no eBay draft to release.");

  const conn = await connection(userId, deps);
  const { f, base } = conn;
  const headers = { authorization: `Bearer ${await conn.access()}`, "content-language": "en-US", "accept-language": "en-US" };
  const offerId = row.external_id as string;
  let ebayOfferDeleted = false;
  if (offerId) {
    const probe = await ebayFetch(`${base}/offer/${encodeURIComponent(offerId)}`, { method: "GET", headers }, f, deps.sleep, { allow404: true });
    if (probe.status !== 404) {
      if ((probe.body as { status?: string } | null)?.status === "PUBLISHED") throw new DraftError("ebay_error", "This draft is already live on eBay. End it in Seller Hub first; then this release cleans up the local row.");
      await ebayFetch(`${base}/offer/${encodeURIComponent(offerId)}`, { method: "DELETE", headers }, f, deps.sleep, { allow404: true });
    }
    ebayOfferDeleted = true; // deleted just now, or already gone on eBay
  }
  const { error: delErr } = await deps.db.from("listings").delete().eq("id", row.id as string);
  if (delErr) throw new DraftError("save_failed", `The eBay offer is gone, but deleting the local draft row failed: ${delErr.message}`);
  return { released: true, ebayOfferDeleted };
}

// --- S27: manage a draft from the app (edit / delete) ---------------------------------------------------

export type OwnDraft = { id: string; card_id: string; external_id: string | null; price_cents: number | null; title: string | null };

/** The signed-in user's own eBay draft listing, or a not_found. Ownership is checked in the query itself (user_id + channel + status). */
export async function ownDraft(listingId: string, userId: string, db: SupabaseClient): Promise<OwnDraft> {
  const { data, error } = await db.from("listings").select("id, card_id, external_id, price_cents, title")
    .eq("id", listingId).eq("user_id", userId).eq("channel", "ebay").eq("status", "draft").maybeSingle();
  if (error) throw new DraftError("save_failed", error.message);
  if (!data) throw new DraftError("not_found", "That eBay draft was not found.");
  return data as OwnDraft;
}

export type UpdateDraftChanges = { price_cents?: number; title?: string };
export type UpdateResult = { updated: true; priceUsdCents: number | null; warnings: string[] };

/** Fields eBay returns on a GET but does not take on a PUT. */
const OFFER_READ_ONLY = ["offerId", "status", "listing"] as const;

/**
 * Edit an UNPUBLISHED offer: GET it, change price (euro cents -> USD at the daily rate) and/or title, PUT the full body
 * back, then update the local row. A PUBLISHED (or otherwise non-draft) offer is refused untouched. Never publishes.
 * The card is resolved (and proven the user's) first. eBay keeps the listing title on the inventory item, not the offer, so a
 * title edit GETs the item and PUTs it back whole with product.title changed; if eBay has no such item the edit is refused.
 */
export async function updateDraft(listingId: string, userId: string, changes: UpdateDraftChanges, deps: Deps): Promise<UpdateResult> {
  const { price_cents: price, title: rawTitle } = changes;
  const title = rawTitle?.trim();
  if (price === undefined && title === undefined) throw new DraftError("no_price", "Nothing to change: give a price or a title.");
  if (price !== undefined && (!Number.isSafeInteger(price) || price <= 0)) throw new DraftError("no_price", "The price must be more than zero.");
  if (title !== undefined && (title === "" || title.length > 80)) throw new DraftError("no_price", "The title must be 1 to 80 characters (eBay's limit).");

  const row = await ownDraft(listingId, userId, deps.db);
  if (!row.external_id) throw new DraftError("not_found", "This draft has no eBay offer to edit.");
  const { data: card, error: cardErr } = await deps.db.from("cards").select("id").eq("id", row.card_id).eq("user_id", userId).maybeSingle();
  if (cardErr) throw new DraftError("save_failed", cardErr.message);
  if (!card) throw new DraftError("not_found", "The card for this draft was not found.");
  const sku = skuFor((card as { id: string }).id);
  const conn = await connection(userId, deps);
  const { f, base, warnings } = conn;
  const headers = { authorization: `Bearer ${await conn.access()}`, "content-type": "application/json", "content-language": "en-US", "accept-language": "en-US" };
  const url = `${base}/offer/${encodeURIComponent(row.external_id)}`;

  const live = await ebayFetch(url, { method: "GET", headers }, f, deps.sleep, { allow404: true });
  if (live.status === 404) throw new DraftError("not_found", "This draft no longer exists on eBay (deleted in Seller Hub). Reload the page to clear it.");
  const offer = live.body as Record<string, unknown> | null;
  if (!offer || typeof offer !== "object") throw new DraftError("ebay_error", "eBay returned no offer to edit.");
  if (!isDraftStatus(offer as OfferRow)) {
    throw new DraftError("ebay_error", `This offer is ${typeof offer.status === "string" ? offer.status : "not a draft"} on eBay, not a draft. Edit it in Seller Hub; nothing was changed.`);
  }

  const next: Record<string, unknown> = { ...offer };
  for (const k of OFFER_READ_ONLY) delete next[k];
  let priceUsdCents: number | null = null;
  if (price !== undefined) {
    const rate = await eurUsdRate(f).catch(() => null); // the rate is never guessed
    if (!rate) throw new DraftError("ebay_error", "The euro/dollar reference rate is unavailable right now - try again in a moment.");
    priceUsdCents = eurToUsdCents(price, rate.rate);
    const summary = (offer.pricingSummary ?? {}) as Record<string, unknown>;
    next.pricingSummary = { ...summary, price: { value: (priceUsdCents / 100).toFixed(2), currency: "USD" } };
  }

  // read the inventory item before any write, so a missing item refuses the whole edit instead of half-applying it
  let item: Record<string, unknown> | null = null;
  const itemUrl = `${base}/inventory_item/${encodeURIComponent(sku)}`;
  if (title !== undefined) {
    const got = await ebayFetch(itemUrl, { method: "GET", headers }, f, deps.sleep, { allow404: true });
    item = got.status === 404 ? null : (got.body as Record<string, unknown> | null);
    if (!item || typeof item !== "object") throw new DraftError("ebay_error", "eBay has no inventory item for this draft, so its title cannot be changed. Nothing was changed.");
  }

  if (price !== undefined) await ebayFetch(url, { method: "PUT", headers, body: JSON.stringify(next) }, f, deps.sleep);
  if (item && title !== undefined) {
    const product = (item.product ?? {}) as Record<string, unknown>;
    await ebayFetch(itemUrl, { method: "PUT", headers, body: JSON.stringify({ ...item, product: { ...product, title } }) }, f, deps.sleep);
  }

  const patch: Record<string, unknown> = {};
  if (price !== undefined) patch.price_cents = price;
  if (title !== undefined) patch.title = title;
  const { error } = await deps.db.from("listings").update(patch).eq("id", row.id).eq("user_id", userId);
  if (error) throw new DraftError("save_failed", `eBay took the change, but saving it here failed: ${error.message}`);
  return { updated: true, priceUsdCents, warnings };
}

/** Delete one of the user's draft listings (eBay offer first, then the local row) through releaseDraft. */
export async function deleteOwnDraft(listingId: string, userId: string, deps: Deps): Promise<ReleaseResult> {
  const row = await ownDraft(listingId, userId, deps.db);
  return releaseDraft(row.card_id, userId, deps);
}
