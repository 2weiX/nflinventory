// Card photos (S15d): a confirmed card's front/back crops go to the harness
// store (card-photos/<user>/<card>/) for the later eBay draft. Auth-gated; the
// user id comes from the session, never the body. Best effort by design.

import { createClient } from "@supabase/supabase-js";
import { harnessMcpUrl } from "../../../lib/harnessUrl.ts";

export const maxDuration = 60;

/** The harness photo store: the same endpoint and token as the scan. */
const store = (env: Record<string, string | undefined>, f: typeof fetch = fetch) =>
  (async (args: Record<string, unknown>) => {
    const url = env.HARNESS_SCAN_URL;
    const token = env.NFL_MCP_TOKEN;
    if (!url || !token) throw new Error("HARNESS_SCAN_URL or NFL_MCP_TOKEN is not set");
    const res = await f(harnessMcpUrl(url), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "store_card_photo", arguments: args } }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`harness answered ${res.status}`);
    const text = await res.text();
    const payload = text.trimStart().startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "";
    const rpc = JSON.parse(payload);
    if (rpc?.error) throw new Error(String(rpc.error?.message ?? "harness error"));
    if (rpc?.result?.isError) throw new Error(String(rpc.result?.content?.[0]?.text ?? "harness error"));
  });

export async function POST(req: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return Response.json({ error: "Not signed in." }, { status: 401 });
  const db = createClient(url, key, { auth: { persistSession: false } });
  const token = req.headers.get("authorization") ?? "";
  const { data } = await db.auth.getUser(token.replace(/^Bearer\s+/i, ""));
  if (!data?.user) return Response.json({ error: "Not signed in." }, { status: 401 });

  const body = await req.json().catch(() => null) as { cardId?: unknown; side?: unknown; image_b64?: unknown } | null;
  const cardId = typeof body?.cardId === "string" ? body.cardId : "";
  const side = body?.side === "back" ? "back" : "front";
  if (!/^[0-9a-fA-F-]{36}$/.test(cardId) || typeof body?.image_b64 !== "string" || !body.image_b64) {
    return Response.json({ error: "Send cardId, side and image_b64." }, { status: 400 });
  }
  try {
    await store(process.env)({ user: data.user.id, card_id: cardId, side, image_b64: body.image_b64 });
    return Response.json({ ok: true });
  } catch (e) {
    // the card is already saved - a photo-store failure must not fail the request chain
    console.error("card photo store failed:", e);
    return Response.json({ ok: false }, { status: 202 });
  }
}
