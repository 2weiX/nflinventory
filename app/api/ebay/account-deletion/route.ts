// eBay Marketplace Account Deletion endpoint.
// GET  ?challenge_code=… → { challengeResponse } (eBay's endpoint validation).
// POST notification      → verify the signature, answer 200 at once, then erase stored data for that eBay user.
// The POST has no user session, so the erase uses the Supabase secret key (server-only), scoped by eBay id.

import { createClient } from "@supabase/supabase-js";
import { after } from "next/server";
import { ebayConfig } from "@/lib/ebayAuth";
import { challengeResponse, deletionTarget, verifySignature } from "@/lib/ebayDeletion";
import { json } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";

const endpointUrl = (req: Request) => process.env.EBAY_DELETION_ENDPOINT ?? `${new URL(req.url).origin}${new URL(req.url).pathname}`;

export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get("challenge_code");
  const token = process.env.EBAY_VERIFICATION_TOKEN;
  if (!code || !token) return json({ error: "not_configured" }, code ? 503 : 400);
  return json({ challengeResponse: challengeResponse(code, token, endpointUrl(req)) });
}

async function erase(target: { userId: string | null; username: string | null }) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return;
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const owners: string[] = [];
  for (const [col, val] of [["ebay_user_id", target.userId], ["ebay_username", target.username]] as const) {
    if (!val) continue;
    const { data } = await db.from("ebay_tokens").select("user_id").eq(col, val);
    owners.push(...(data ?? []).map((r) => r.user_id as string));
  }
  if (!owners.length) return;
  // eBay ids and tokens go; the cards themselves are the user's own inventory and stay.
  await db.from("listings").delete().eq("channel", "ebay").in("user_id", owners);
  await db.from("ebay_tokens").delete().in("user_id", owners);
}

export async function POST(req: Request) {
  const cfg = ebayConfig(process.env);
  const raw = await req.text();
  if (!cfg || !(await verifySignature(raw, req.headers.get("x-ebay-signature"), cfg))) return json({ error: "bad_signature" }, 412);
  const target = deletionTarget(JSON.parse(raw || "null"));
  if (target) after(() => erase(target));
  return new Response(null, { status: 200 });
}
