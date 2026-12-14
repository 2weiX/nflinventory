// Feature B: POST { price_cents? } marks the lot sold and every member card sold, with a sale row each.

import { markLotSoldViaMcp } from "@/lib/lotMcp";
import { DraftError } from "@/lib/ebayDraft";
import { json, userFromRequest } from "@/lib/ebayServer";
import { LOT_STATUS } from "@/lib/lotApi";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { price_cents?: unknown } | null;
  const price = body?.price_cents;
  if (price !== undefined && (typeof price !== "number" || !Number.isInteger(price) || price <= 0)) {
    return json({ error: "bad_request", message: "price_cents must be a positive whole number." }, 400);
  }
  const { data: mine } = await user.db.from("lots").select("id").eq("id", id).maybeSingle();
  if (!mine) return json({ error: "not_found", message: "Lot not found." }, 404);
  try {
    return json({ ok: true, ...(await markLotSoldViaMcp(process.env, id, price as number | undefined)) });
  } catch (e) {
    if (e instanceof DraftError) return json({ error: e.code, message: e.message }, LOT_STATUS[e.code]);
    return json({ error: "unexpected", message: "Something went wrong marking the lot sold." }, 500);
  }
}
