// Feature B: POST { card_ids, price_cents } makes ONE inventory item and ONE unpublished eBay offer for the
// selected cards and records the lot. Never publishes. Runs as the signed-in user; RLS scopes everything.

import { createLotDraft } from "@/lib/lotDraft";
import { DraftError } from "@/lib/ebayDraft";
import { json, userFromRequest } from "@/lib/ebayServer";
import { LOT_STATUS } from "@/lib/lotApi";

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
  try {
    return json({ ok: true, ...(await createLotDraft(ids as string[], body.price_cents, user.userId, { db: user.db, env: process.env })) });
  } catch (e) {
    if (e instanceof DraftError) return json({ error: e.code, message: e.message }, LOT_STATUS[e.code]);
    return json({ error: "unexpected", message: "Something went wrong creating the lot draft." }, 500);
  }
}
