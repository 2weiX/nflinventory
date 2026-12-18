// S27h: serve a stored scan photo back to the app. The harness keeps card photos
// private (the owner ruling: files only, never publicly served) - so the app reads
// them through this auth-gated route: the caller's session decides ownership, the
// route reads only card-photos/<auth.uid>/<cardId>/, a missing file is a 404.
// Import photos (cards.photo_url, an eBay CDN url) stay a separate, public path.

import { createClient } from "@supabase/supabase-js";
import { harnessMcpUrl } from "@/lib/harnessUrl.ts";

export const dynamic = "force-dynamic";

const load = (env: Record<string, string | undefined>, f: typeof fetch = fetch) =>
  (async (args: Record<string, unknown>) => {
    const url = env.HARNESS_SCAN_URL;
    const token = env.NFL_MCP_TOKEN;
    if (!url || !token) throw new Error("HARNESS_SCAN_URL or NFL_MCP_TOKEN is not set");
    const res = await f(harnessMcpUrl(url), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "load_card_photo", arguments: args } }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`harness answered ${res.status}`);
    const text = await res.text();
    const payload = text.trimStart().startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "";
    const rpc = JSON.parse(payload);
    if (rpc?.error) throw new Error(String(rpc.error?.message ?? "harness error"));
    if (rpc?.result?.isError) throw new Error(String(rpc.result?.content?.[0]?.text ?? "harness error"));
    return rpc?.result?.structuredContent ?? JSON.parse(rpc?.result?.content?.[0]?.text ?? "null");
  });

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return new Response("Not configured.", { status: 503 });
  const db = createClient(url, key, { auth: { persistSession: false } });
  const token = req.headers.get("authorization") ?? "";
  const { data } = await db.auth.getUser(token.replace(/^Bearer\s+/i, ""));
  if (!data?.user) return new Response("Not signed in.", { status: 401 });

  const { id } = await ctx.params;
  if (!/^[0-9a-fA-F-]{36}$/.test(id)) return new Response("Bad card id.", { status: 400 });
  // ownership: under the caller's RLS a card they cannot see is a 404, never a leak
  const { data: rows } = await db.from("cards").select("id").eq("id", id).limit(1);
  if (!rows?.length) return new Response("Not found.", { status: 404 });

  const side = new URL(req.url).searchParams.get("side") === "back" ? "back" : "front";
  const r = await load(process.env)({ user: data.user.id, card_id: id, side });
  if (!r?.ok || !r.image_b64) return new Response("Not found.", { status: 404 });
  const bytes = Buffer.from(r.image_b64 as string, "base64");
  return new Response(new Uint8Array(bytes), {
    headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=300" },
  });
}
