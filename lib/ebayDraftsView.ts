// 'Drafts on eBay': the app reads the seller's UNPUBLISHED offers through the eBay MCP on the
// harness (same JSON-RPC tools/call transport as the lot tools, but the /ebay funnel path and its
// own token, EBAY_MCP_TOKEN — the NFL_MCP_TOKEN does not authenticate there). Read-only: nothing
// here publishes, edits or prices anything on eBay.

import { DraftError } from "./ebayDraft.ts";
import type { SupabaseClient } from "@supabase/supabase-js";

export type Env = Record<string, string | undefined>;
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
const TIMEOUT_MS = 55_000;

/** One offer as the eBay MCP reports it, plus the title this app knows for the SKU (nullable). */
export type EbayOffer = {
  offer_id: string;
  sku: string | null;
  status: string;
  price: string | null;
  currency: string | null;
  title: string | null;
};

type RawOffer = { offer_id?: unknown; sku?: unknown; status?: unknown; price?: unknown; currency?: unknown };

/** The user's own connected eBay username (RLS as the user), or null when not connected. */
export async function resolveSeller(db: SupabaseClient, userId: string): Promise<string | null> {
  const { data, error } = await db.from("ebay_tokens").select("ebay_username").eq("user_id", userId).limit(1);
  if (error) throw new DraftError("save_failed", error.message);
  const row = (data ?? [])[0] as { ebay_username?: string | null } | undefined;
  const name = typeof row?.ebay_username === "string" ? row.ebay_username.trim() : "";
  return name || null;
}

/** The draft listings saved by this app's draft flow (RLS as the user): external_id -> title. */
export type OfferListing = { external_id: string; title: string | null };

export async function draftListings(db: SupabaseClient): Promise<OfferListing[]> {
  const { data, error } = await db
    .from("listings")
    .select("external_id, title")
    .eq("channel", "ebay")
    .eq("status", "draft")
    .not("external_id", "is", null)
    .limit(500);
  if (error) throw new DraftError("save_failed", error.message);
  return (data ?? []).filter((l): l is OfferListing => typeof l.external_id === "string");
}

export const attachTitles = (offers: Omit<EbayOffer, "title">[], listings: OfferListing[]): EbayOffer[] =>
  offers.map((o) => ({ ...o, title: listings.find((l) => l.external_id === o.offer_id)?.title ?? null }));

/** Call the eBay MCP ebay_offers tool for the seller through the funnel. */
export async function draftOffersViaMcp(
  env: Env,
  seller: string,
  f: FetchLike = fetch,
): Promise<{ total: number; offers: Omit<EbayOffer, "title">[] }> {
  const url = env.HARNESS_SCAN_URL;
  const token = env.EBAY_MCP_TOKEN;
  if (!url || !token) {
    throw new DraftError("not_configured", "The eBay drafts feed (HARNESS_SCAN_URL / EBAY_MCP_TOKEN) is not configured on the server.");
  }
  let res: Response;
  try {
    res = await f(`${url}/ebay/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ebay_offers", arguments: { seller } } }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new DraftError("ebay_error", "The eBay drafts feed did not answer. Try again in a minute.");
  }
  const j = (await res.json().catch(() => null)) as { result?: { content?: { text?: string }[] }; error?: { message?: string } } | null;
  if (!res.ok) throw new DraftError("ebay_error", j?.error?.message ?? `The eBay drafts feed answered ${res.status}.`);
  const text = j?.result?.content?.[0]?.text;
  if (j?.error || !text) throw new DraftError("ebay_error", j?.error?.message ?? "The eBay drafts feed returned an unreadable answer.");
  let out: { total?: unknown; offers?: unknown; error?: unknown };
  try {
    out = JSON.parse(text);
  } catch {
    throw new DraftError("ebay_error", "The eBay drafts feed returned an unreadable answer.");
  }
  if (typeof out.error === "string") throw new DraftError("ebay_error", out.error);
  const raw = Array.isArray(out.offers) ? (out.offers as RawOffer[]) : [];
  return {
    total: typeof out.total === "number" ? out.total : raw.length,
    offers: raw
      .filter((o) => typeof o.offer_id === "string" && o.offer_id)
      .map((o) => ({
        offer_id: o.offer_id as string,
        sku: typeof o.sku === "string" ? o.sku : null,
        status: typeof o.status === "string" ? o.status : "UNKNOWN",
        price: o.price === null || o.price === undefined ? null : String(o.price),
        currency: typeof o.currency === "string" ? o.currency : null,
      })),
  };
}
