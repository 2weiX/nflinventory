// Feature B: DELETE cancels a lot that is still a draft (removes the unpublished offer, frees the cards).

import { cancelLot } from "@/lib/lotDraft";
import { DraftError } from "@/lib/ebayDraft";
import { json, userFromRequest } from "@/lib/ebayServer";
import { LOT_STATUS } from "@/lib/lotApi";

export const dynamic = "force-dynamic";

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  const { id } = await params;
  try {
    return json({ ok: true, ...(await cancelLot(id, user.userId, { db: user.db, env: process.env })) });
  } catch (e) {
    if (e instanceof DraftError) return json({ error: e.code, message: e.message }, LOT_STATUS[e.code]);
    return json({ error: "unexpected", message: "Something went wrong cancelling the lot." }, 500);
  }
}
