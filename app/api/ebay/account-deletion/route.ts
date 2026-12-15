// eBay Marketplace Account Deletion endpoint.
// GET  ?challenge_code=… → { challengeResponse } (eBay's endpoint validation).
// POST notification      → verify the signature, erase stored data for that eBay user, answer 200 { erased, failed }.
// The POST has no user session, so the erase uses the Supabase secret key (server-only), scoped by eBay id.

import { ebayConfig } from "@/lib/ebayAuth";
import { challengeResponse, deletionTarget, eraseEbayData, recordEraseAlert, verifySignature } from "@/lib/ebayDeletion";
import { adminClient as makeAdminClient, json } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";

function adminClient() {
  const db = makeAdminClient();
  if (!db) console.error("eBay account deletion: SUPABASE_SECRET_KEY (or NEXT_PUBLIC_SUPABASE_URL) is not set; deletion notices cannot erase anything");
  return db;
}

const endpointUrl = (req: Request) => process.env.EBAY_DELETION_ENDPOINT ?? `${new URL(req.url).origin}${new URL(req.url).pathname}`;

export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get("challenge_code");
  const token = process.env.EBAY_VERIFICATION_TOKEN;
  if (!code || !token) return json({ error: "not_configured" }, code ? 503 : 400);
  return json({ challengeResponse: challengeResponse(code, token, endpointUrl(req)) });
}

async function erase(target: { userId: string | null; username: string | null }) {
  const db = adminClient();
  if (!db) {
    const failed = ["SUPABASE_SECRET_KEY or NEXT_PUBLIC_SUPABASE_URL is missing: nothing was erased"];
    await recordEraseAlert(null, target, failed); // no database to write to: the log line is all there is
    return { erased: 0, failed };
  }
  const result = await eraseEbayData(db, target);
  if (result.failed.length) await recordEraseAlert(db, target, result.failed);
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
    // 200: a retry cannot fix a malformed body - but eBay will not resend it either, so the owner is told
    await recordEraseAlert(makeAdminClient(), null, ["malformed body"]);
    return json({ erased: 0, failed: ["malformed body"] });
  }
  const target = deletionTarget(payload);
  if (!target) return json({ erased: 0, failed: [] });
  // eBay only needs 200/204; we answer after the erase so the response carries what happened.
  const result = await erase(target);
  // A failed erase answers 503 so eBay retries the notice, and the alert row tells the owner either way.
  return json(result, result.failed.length ? 503 : 200);
}
