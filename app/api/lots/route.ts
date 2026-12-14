// Feature B: POST { card_ids, price_cents } makes ONE inventory item and ONE unpublished eBay offer for the
// selected cards and records the lot. Never publishes. Runs as the signed-in user; RLS scopes everything.

import { draftLotViaMcp } from "@/lib/lotMcp";
import { DraftError } from "@/lib/ebayDraft";
import { json, userFromRequest } from "@/lib/ebayServer";
import { LOT_STATUS } from "@/lib/lotApi";
import { listingBlockFor } from "@/lib/lotDraft";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);

  const body = (await req.json().catch(() => null)) as { card_ids?: unknown; price_cents?: unknown } | null;
  const ids = body?.card_ids;
  if (!Array.isArray(ids) || !ids.every((i) => typeof i === "string" && i)) return json({ error: "bad_request", message: "card_ids must be a list of card ids." }, 400);
  if (typeof body?.price_cents !== "number" || !Number.isInteger(body.price_cents) || body.price_cents <= 0) {
    return json({ error: "bad_request", message: "price_cents must be a positive whole number." }, 400);
  }
  // the harness acts as the owner: only forward cards this signed-in user can see (RLS)
  const { data: mine } = await user.db.from("cards").select("id, player_names, card_number").in("id", ids as string[]);
  if ((mine ?? []).length !== new Set(ids as string[]).size) return json({ error: "not_found", message: "One or more of the selected cards no longer exist." }, 404);
  try {
    // a card with its own live eBay draft/listing must not also be claimed into a lot
    const listingWhy = await listingBlockFor(user.db, mine as { id: string; player_names: string; card_number: string }[]);
    if (listingWhy) return json({ error: "in_lot", message: listingWhy }, LOT_STATUS.in_lot);
    return json({ ok: true, ...(await draftLotViaMcp(process.env, ids as string[], body.price_cents)) });
  } catch (e) {
    if (e instanceof DraftError) return json({ error: e.code, message: e.message }, LOT_STATUS[e.code]);
    return json({ error: "unexpected", message: "Something went wrong creating the lot draft." }, 500);
  }
}
