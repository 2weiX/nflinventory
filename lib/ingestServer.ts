// Shared plumbing for the harness ingest endpoints (server-only): the shared-secret check and the owner-scoped client.
// The harness has no Supabase session: it proves itself with INGEST_TOKEN, and rows are written as OWNER_USER_ID with
// the Supabase secret key. Neither value ever reaches the browser.

import { createHash, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, json } from "@/lib/ebayServer";

const digest = (s: string) => createHash("sha256").update(s).digest();

/** A 401/503 response when the caller is not the harness, else null. An unset INGEST_TOKEN closes the endpoint (never open). */
export function ingestDenied(req: Request): Response | null {
  const expected = process.env.INGEST_TOKEN;
  if (!expected) return json({ error: "not_configured", message: "INGEST_TOKEN is not set on the server." }, 503);
  const given = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  // compare fixed-length digests in constant time: no length or prefix leak
  if (!given || !timingSafeEqual(digest(given), digest(expected))) return json({ error: "unauthorized", message: "Missing or wrong ingest token." }, 401);
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The secret-key client and the owner id, or a 503 response naming what is missing. */
export function ingestTarget(): { db: SupabaseClient; owner: string } | Response {
  const owner = process.env.OWNER_USER_ID;
  const db = adminClient();
  const missing = [!db && "SUPABASE_SECRET_KEY", !owner && "OWNER_USER_ID"].filter(Boolean);
  if (!db || !owner || missing.length) return json({ error: "not_configured", message: `Not configured on the server. Missing: ${missing.join(", ")}.` }, 503);
  if (!UUID.test(owner)) return json({ error: "not_configured", message: "OWNER_USER_ID is not a uuid." }, 503);
  return { db, owner };
}
