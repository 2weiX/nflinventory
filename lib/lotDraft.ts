// Feature B (lots): the I/O the app itself still does around a lot. Creating, publishing and selling a lot go
// through the harness MCP tools (lib/lotMcp.ts); what remains here is cancelling a draft lot and the check that
// keeps a card with its own live listing out of a lot. Injectable db and fetch, like createDraft.

import type { SupabaseClient } from "@supabase/supabase-js";
import { apiBase, decrypt, ebayConfig, refreshAccessToken, type EbayEnv, type FetchLike } from "./ebayAuth.ts";
import { DraftError, ebayErrorMessage, type Sleep } from "./ebayDraft.ts";
import { ACTIVE_LISTING_STATUSES, activeListingBlock } from "./lotGuard.ts";

type Deps = { db: SupabaseClient; env: EbayEnv; fetch?: FetchLike; sleep?: Sleep };

export type LotRow = {
  id: string; title: string; description: string; price_cents: number; status: "draft" | "listed" | "sold";
  ebay_sku: string | null; ebay_offer_id: string | null; ebay_item_id: string | null;
};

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

async function loadLot(db: SupabaseClient, lotId: string): Promise<LotRow> {
  const { data, error } = await db.from("lots").select("*").eq("id", lotId).maybeSingle();
  if (error) throw dbFail("Reading the lot failed", error.message);
  if (!data) throw new DraftError("not_found", "Lot not found.");
  return data as LotRow;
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
