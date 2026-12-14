// Feature B: POST publishes the lot's offer on eBay. The only publishing path in the app; the lots page
// asks the user to confirm before calling it. Never called by tests against live eBay.

import { publishLotViaMcp } from "@/lib/lotMcp";
import { DraftError } from "@/lib/ebayDraft";
import { json, userFromRequest } from "@/lib/ebayServer";
import { LOT_STATUS } from "@/lib/lotApi";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  const { id } = await params;
  const { data: mine } = await user.db.from("lots").select("id").eq("id", id).maybeSingle();
  if (!mine) return json({ error: "not_found", message: "Lot not found." }, 404);
  try {
    return json({ ok: true, ...(await publishLotViaMcp(process.env, id)) });
  } catch (e) {
    if (e instanceof DraftError) return json({ error: e.code, message: e.message }, LOT_STATUS[e.code]);
    return json({ error: "unexpected", message: "Something went wrong publishing the lot." }, 500);
  }
}
