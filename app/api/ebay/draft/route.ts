// S11: POST { card_id } creates an UNPUBLISHED eBay offer (a draft) and a `listings` row.
// Runs as the signed-in user (Bearer = Supabase access token); RLS scopes everything. Never publishes.

import { createDraft, DraftError, DraftSpecError, parseDraftSpec, releaseDraft } from "@/lib/ebayDraft";
import { json, userFromRequest } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // lib/ebayDraft.ts cuts its own eBay calls off at 50 s so this answers cleanly

const STATUS = { not_configured: 503, not_connected: 409, not_found: 404, no_price: 422, no_grade: 422, ebay_error: 502, save_failed: 500, in_lot: 409 } as const;

/** DELETE { card_id }: release this card's unpublished eBay draft. The eBay offer is
 * deleted (or proven already gone) before the local listings row goes; a PUBLISHED
 * offer is refused - end that one in Seller Hub. */
export async function DELETE(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);

  const body = (await req.json().catch(() => null)) as { card_id?: unknown } | null;
  if (typeof body?.card_id !== "string" || !body.card_id) return json({ error: "bad_request", message: "card_id is required." }, 400);

  try {
    const result = await releaseDraft(body.card_id, user.userId, { db: user.db, env: process.env });
    return json({ ok: true, ...result });
  } catch (e) {
    if (e instanceof DraftError) return json({ error: e.code, message: e.message }, STATUS[e.code]);
    return json({ error: "unexpected", message: "Something went wrong releasing the draft." }, 500);
  }
}

export async function POST(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);

  const body = (await req.json().catch(() => null)) as { card_id?: unknown; spec?: unknown } | null;
  if (typeof body?.card_id !== "string" || !body.card_id) return json({ error: "bad_request", message: "card_id is required." }, 400);

  let spec;
  try {
    spec = parseDraftSpec(body.spec);
  } catch (e) {
    if (e instanceof DraftSpecError) return json({ error: "bad_spec", message: e.message }, 400);
    throw e;
  }

  try {
    // no spec = the one-click fixed-price draft; a spec that is present but malformed is refused (400), never guessed at
    const result = await createDraft(body.card_id, user.userId, { db: user.db, env: process.env }, spec);
    return json({ ok: true, ...result });
  } catch (e) {
    if (e instanceof DraftError) return json({ error: e.code, message: e.message }, STATUS[e.code]);
    return json({ error: "unexpected", message: "Something went wrong creating the draft." }, 500);
  }
}
