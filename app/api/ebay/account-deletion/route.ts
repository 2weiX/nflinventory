// eBay Marketplace Account Deletion endpoint.
// GET  ?challenge_code=… → { challengeResponse } (eBay's endpoint validation).
// POST notification      → verify the signature, erase stored data for that eBay user, answer 200 { erased, failed }.
// The POST has no user session, so the erase uses the Supabase secret key (server-only), scoped by eBay id.

import { createClient } from "@supabase/supabase-js";
import { ebayConfig } from "@/lib/ebayAuth";
import { challengeResponse, deletionTarget, eraseEbayData, verifySignature } from "@/lib/ebayDeletion";
import { json } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) {
    console.error("eBay account deletion: SUPABASE_SECRET_KEY (or NEXT_PUBLIC_SUPABASE_URL) is not set; deletion notices cannot erase anything");
    return null;
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

const endpointUrl = (req: Request) => process.env.EBAY_DELETION_ENDPOINT ?? `${new URL(req.url).origin}${new URL(req.url).pathname}`;

export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get("challenge_code");
  const token = process.env.EBAY_VERIFICATION_TOKEN;
  if (!code || !token) return json({ error: "not_configured" }, code ? 503 : 400);
  return json({ challengeResponse: challengeResponse(code, token, endpointUrl(req)) });
}

/** A failed erase is a legal duty left undone: beyond the log, ping DELETION_ALERT_WEBHOOK (Slack/ntfy style, text body) if set. */
async function alertFailure(target: { userId: string | null; username: string | null }, failed: string[]) {
  const hook = process.env.DELETION_ALERT_WEBHOOK;
  if (!hook) return;
  try {
    await fetch(hook, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: `nflinventory: eBay account-deletion erase FAILED for ${target.username ?? target.userId ?? "unknown"}: ${failed.join("; ").slice(0, 300)}`,
      signal: AbortSignal.timeout(5000),
    });
  } catch (e) {
    console.error("eBay account deletion: alert webhook failed", e instanceof Error ? e.message : e);
  }
}

async function erase(target: { userId: string | null; username: string | null }) {
  const db = adminClient();
  const result = db
    ? await eraseEbayData(db, target)
    : { erased: 0, failed: ["SUPABASE_SECRET_KEY or NEXT_PUBLIC_SUPABASE_URL is missing: nothing was erased"] };
  if (result.failed.length) {
    console.error("eBay account deletion: erase failed", result.failed);
    await alertFailure(target, result.failed);
  }
  return result;
}

export async function POST(req: Request) {
  const cfg = ebayConfig(process.env);
  const raw = await req.text();
  if (!cfg || !(await verifySignature(raw, req.headers.get("x-ebay-signature"), cfg))) return json({ error: "bad_signature" }, 412);
  let payload: unknown = null;
  try {
    payload = JSON.parse(raw || "null");
  } catch {
    return json({ erased: 0, failed: ["malformed body"] }); // 200: eBay retries on errors, and a retry cannot fix this
  }
  const target = deletionTarget(payload);
  if (!target) return json({ erased: 0, failed: [] });
  // eBay only needs 200/204; we answer after the erase so the response carries what happened.
  const result = await erase(target);
  // A failed erase answers 503 so eBay retries the notice.
  return json(result, result.failed.length ? 503 : 200);
}
