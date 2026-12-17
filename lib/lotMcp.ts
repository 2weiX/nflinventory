// Feature B: the lot actions run through the harness MCP tools ebay_draft_lot, ebay_publish_lot and
// ebay_mark_lot_sold (same transport as the scan tools: HARNESS_SCAN_URL + NFL_MCP_TOKEN).
// Dollars in tool arguments, cents in the app: the conversion happens here, at the edge.

import { DraftError } from "./ebayDraft.ts";
import { harnessMcpUrl } from "./harnessUrl.ts";

type Env = Record<string, string | undefined>;
const TIMEOUT_MS = 55_000;

export async function callLotTool(env: Env, name: string, args: Record<string, unknown>, f: typeof fetch = fetch): Promise<Record<string, unknown>> {
  const url = env.HARNESS_SCAN_URL;
  const token = env.NFL_MCP_TOKEN;
  if (!url || !token) throw new DraftError("not_configured", "The harness (HARNESS_SCAN_URL / NFL_MCP_TOKEN) is not configured on the server.");
  let res: Response;
  try {
    res = await f(harnessMcpUrl(url), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new DraftError("ebay_error", "The harness did not answer. Try again in a minute.");
  }
  const j = (await res.json().catch(() => null)) as { result?: { content?: { text?: string }[] }; error?: { message?: string } } | null;
  const text = j?.result?.content?.[0]?.text;
  if (!res.ok || j?.error || !text) throw new DraftError("ebay_error", j?.error?.message ?? `The harness answered ${res.status}.`);
  let out: Record<string, unknown>;
  try { out = JSON.parse(text); } catch { throw new DraftError("ebay_error", "The harness returned an unreadable answer."); }
  if (typeof out.error === "string") throw new DraftError("ebay_error", out.error);
  return out;
}

const dollars = (cents: number) => cents / 100;

/** A reply field that must be a non-empty string; anything else is a plain DraftError, never "undefined". */
const need = (r: Record<string, unknown>, key: string, what: string): string => {
  const v = r[key];
  if (typeof v === "string" && v.trim()) return v;
  throw new DraftError("ebay_error", `The harness answered without ${what}. Check eBay Seller Hub before trying again.`);
};

export async function draftLotViaMcp(env: Env, cardIds: string[], priceCents: number, f?: typeof fetch) {
  const r = await callLotTool(env, "ebay_draft_lot", { card_ids: cardIds, price: dollars(priceCents) }, f);
  return { lotId: need(r, "lot_id", "a lot id"), offerId: need(r, "offer_id", "an offer id"), sku: String(r.sku ?? ""), title: String(r.title ?? "") };
}

export const publishLotViaMcp = async (env: Env, lotId: string, f?: typeof fetch) => {
  const r = await callLotTool(env, "ebay_publish_lot", { lot_id: lotId }, f);
  return { lotId, listingId: (r.listing_id as string | null) ?? null };
};

export const markLotSoldViaMcp = async (env: Env, lotId: string, priceCents?: number, f?: typeof fetch) => {
  const r = await callLotTool(env, "ebay_mark_lot_sold", { lot_id: lotId, ...(priceCents ? { price: dollars(priceCents) } : {}) }, f);
  const total = typeof r.total === "number" || (typeof r.total === "string" && r.total.trim() !== "") ? Number(r.total) : NaN;
  const cards = Number(r.cards);
  if (!Number.isFinite(total) || total < 0) throw new DraftError("ebay_error", "The harness answered without the lot's total. Check the Lots page before trying again.");
  if (!Number.isInteger(cards) || cards < 0 || r.cards === null || r.cards === undefined) throw new DraftError("ebay_error", "The harness answered without how many cards were marked sold. Check the Lots page before trying again.");
  // a note from the harness (e.g. members skipped because they already had a sale) rides along to the client
  return { lotId, cards, totalCents: Math.round(total * 100), ...(typeof r.note === "string" && r.note ? { note: r.note } : {}) };
};
