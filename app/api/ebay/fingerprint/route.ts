// Diagnostics for the eBay key mismatch: SHA-256 prefixes of the settings the
// running deployment actually sees. Hash prefixes of secrets - never values.
// Requires a signed-in session (401 otherwise); the logic lives in lib/fingerprint.
import { createClient } from "@supabase/supabase-js";
import { handleFingerprint } from "@/lib/fingerprint";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return Response.json({ error: "Not signed in." }, { status: 401 });
  const db = createClient(url, key, { auth: { persistSession: false } });
  const { status, json } = await handleFingerprint(req.headers.get("authorization") ?? "", {
    env: process.env,
    getUser: async (token) => (await db.auth.getUser(token)).data.user?.id ?? null,
  });
  return Response.json(json, { status });
}
