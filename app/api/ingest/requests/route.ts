// S16: the harness polls the pasted-link queue here (GET) and can mark a request failed with a reason (POST).
// A request becomes "priced" by itself when its board is ingested. Bearer INGEST_TOKEN.

import { json } from "@/lib/ebayServer";
import { ingestDenied, ingestTarget } from "@/lib/ingestServer";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const denied = ingestDenied(req);
  if (denied) return denied;
  const target = ingestTarget();
  if (target instanceof Response) return target;
  const { data, error } = await target.db.from("board_requests").select("break_id, url, created_at")
    .eq("user_id", target.owner).eq("status", "waiting").order("created_at").limit(200);
  if (error) return json({ error: "database", message: "Could not read the queue." }, 500);
  return json({ requests: data });
}

export async function POST(req: Request) {
  const denied = ingestDenied(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as { break_id?: unknown; status?: unknown; reason?: unknown } | null;
  if (typeof body?.break_id !== "string" || !body.break_id || body.status !== "failed" || typeof body.reason !== "string" || !body.reason.trim()) {
    return json({ error: "bad_request", message: 'Send { "break_id": "...", "status": "failed", "reason": "..." }.' }, 400);
  }
  const target = ingestTarget();
  if (target instanceof Response) return target;
  const { data, error } = await target.db.from("board_requests")
    .update({ status: "failed", reason: body.reason.slice(0, 300), updated_at: new Date().toISOString() })
    .eq("user_id", target.owner).eq("break_id", body.break_id).eq("status", "waiting").select("break_id");
  if (error) return json({ error: "database", message: "Could not update the request." }, 500);
  return json({ ok: true, updated: data?.length ?? 0 });
}
