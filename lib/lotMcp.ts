// Feature B: the lot actions run through the harness MCP tools ebay_draft_lot, ebay_publish_lot and
// ebay_mark_lot_sold (same transport as the scan tools: HARNESS_SCAN_URL + NFL_MCP_TOKEN).
// Dollars in tool arguments, cents in the app: the conversion happens here, at the edge.

import { DraftError } from "./ebayDraft.ts";

type Env = Record<string, string | undefined>;
const TIMEOUT_MS = 55_000;

export async function callLotTool(env: Env, name: string, args: Record<string, unknown>, f: typeof fetch = fetch): Promise<Record<string, unknown>> {
  const url = env.HARNESS_SCAN_URL;
  const token = env.NFL_MCP_TOKEN;
  if (!url || !token) throw new DraftError("not_configured", "The harness (HARNESS_SCAN_URL / NFL_MCP_TOKEN) is not configured on the server.");
  let res: Response;
  try {
    res = await f(url, {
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

export async function draftLotViaMcp(env: Env, cardIds: string[], priceCents: number, f?: typeof fetch) {
  const r = await callLotTool(env, "ebay_draft_lot", { card_ids: cardIds, price: dollars(priceCents) }, f);
  return { lotId: String(r.lot_id), offerId: String(r.offer_id), sku: String(r.sku), title: String(r.title) };
}

export const publishLotViaMcp = async (env: Env, lotId: string, f?: typeof fetch) => {
  const r = await callLotTool(env, "ebay_publish_lot", { lot_id: lotId }, f);
  return { lotId, listingId: (r.listing_id as string | null) ?? null };
};

export const markLotSoldViaMcp = async (env: Env, lotId: string, priceCents?: number, f?: typeof fetch) => {
  const r = await callLotTool(env, "ebay_mark_lot_sold", { lot_id: lotId, ...(priceCents ? { price: dollars(priceCents) } : {}) }, f);
  return { lotId, cards: Number(r.cards), totalCents: Math.round(Number(r.total) * 100) };
};
