// S12: POST { card_id } -> ranked eBay catalog ePID candidates for a card. Read-only: it never sets the ePID;
// the owner confirms a candidate in the UI, which then saves it. Runs as the signed-in user.

import { lookupCandidates } from "@/lib/ebayCatalog";
import { DraftError } from "@/lib/ebayDraft";
import { json, userFromRequest } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const STATUS = { not_configured: 503, not_connected: 409, not_found: 404, no_price: 422, no_grade: 422, ebay_error: 502, save_failed: 500, in_lot: 409 } as const;

export async function POST(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);

  const body = (await req.json().catch(() => null)) as { card_id?: unknown } | null;
  if (typeof body?.card_id !== "string" || !body.card_id) return json({ error: "bad_request", message: "card_id is required." }, 400);

  try {
    return json({ ok: true, ...(await lookupCandidates(body.card_id, user.userId, { db: user.db, env: process.env })) });
  } catch (e) {
    if (e instanceof DraftError) return json({ error: e.code, message: e.message }, STATUS[e.code]);
    return json({ error: "unexpected", message: "Something went wrong looking up the eBay catalog." }, 500);
  }
}
