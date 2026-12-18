// S25: POST -> import the signed-in user's eBay offers into the inventory. Read-only on eBay (GET /offer only);
// writes only this user's cards and listings rows. Runs as the signed-in user.

import { DraftError } from "@/lib/ebayDraft";
import { importListings } from "@/lib/ebayImport";
import { json, userFromRequest } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const STATUS = { not_configured: 503, not_connected: 409, not_found: 404, no_price: 422, no_grade: 422, ebay_error: 502, save_failed: 500, in_lot: 409 } as const;

export async function POST(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);

  try {
    return json({ ok: true, ...(await importListings(user.userId, { db: user.db, env: process.env })) });
  } catch (e) {
    if (e instanceof DraftError) return json({ error: e.code, message: e.message }, STATUS[e.code]);
    return json({ error: "unexpected", message: "Something went wrong importing your eBay listings." }, 500);
  }
}
