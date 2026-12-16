// S16: the harness pushes priced Whatnot boards here (docs/INGEST.md). Bearer INGEST_TOKEN, version 1.
// All-or-nothing: the whole push is validated first, then written by ONE database function (one transaction).

import { validateIngest } from "@/lib/boards";
import { json } from "@/lib/ebayServer";
import { ingestDenied, ingestTarget } from "@/lib/ingestServer";
import { readCappedText } from "@/lib/mcpGuard";

export const dynamic = "force-dynamic";
const MAX_BODY = 4 * 1024 * 1024;

export async function POST(req: Request) {
  const denied = ingestDenied(req);
  if (denied) return denied;
  const text = await readCappedText(req, MAX_BODY);
  if (text === null) return json({ error: "too_large", message: "Body is over 4 MB." }, 413);
  let payload: unknown;
  try { payload = JSON.parse(text); } catch { return json({ error: "bad_request", message: "Body is not valid JSON." }, 400); }
  const v = validateIngest(payload);
  if (!v.ok) return json({ error: "bad_request", message: v.errors[0], errors: v.errors }, v.status);

  const target = ingestTarget();
  if (target instanceof Response) return target;
  const { data, error } = await target.db.rpc("ingest_boards", { p_user: target.owner, p_boards: v.boards });
  if (error) {
    console.error("ingest_boards failed:", error.message);
    return json({ error: "database", message: "The boards could not be stored; nothing was written. Retry the push." }, 500);
  }
  return json({ ok: true, ...(data as { boards: number; spots: number }) });
}
