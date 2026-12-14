// "Sync eBay sales" (feature A): signed-in users only. The harness does the eBay call and the matching;
// the user id comes from the session. ?preview=1 runs a dry run that writes nothing.

import { createClient } from "@supabase/supabase-js";
import { runSalesSync } from "@/lib/salesSync";

export const maxDuration = 60;

export async function POST(req: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return Response.json({ error: "Not signed in." }, { status: 401 });
  const db = createClient(url, key, { auth: { persistSession: false } });
  const token = req.headers.get("authorization") ?? "";
  const { data } = await db.auth.getUser(token.replace(/^Bearer\s+/i, ""));
  if (!data?.user) return Response.json({ error: "Not signed in." }, { status: 401 });

  const preview = new URL(req.url).searchParams.get("preview") === "1";
  try {
    return Response.json(await runSalesSync(preview, { env: process.env }));
  } catch (e) {
    console.error("sales sync failed:", e);
    return Response.json({ error: e instanceof Error ? e.message : "Sync failed." }, { status: 502 });
  }
}
