// Scan feedback (S15d): the owner's correction of a scan reading, forwarded to the
// harness scan_feedback tool so the scan prompts replay it as few-shot guidance.
// Signed in first; best effort - a feedback failure never fails a saved card.

import { createClient } from "@supabase/supabase-js";
import { handleFeedback } from "@/lib/scanHandler";

export const maxDuration = 30;

export async function POST(req: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return Response.json({ error: "Not signed in." }, { status: 401 });
  const db = createClient(url, key, { auth: { persistSession: false } });
  const token = req.headers.get("authorization") ?? "";
  const { data } = await db.auth.getUser(token.replace(/^Bearer\s+/i, ""));
  if (!data?.user) return Response.json({ error: "Not signed in." }, { status: 401 });
  return handleFeedback(await req.json().catch(() => null));
}
