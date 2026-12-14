// "Sync eBay sales" (feature A): signed-in users only. The harness does the eBay call and the matching;
// the user id comes from the session. ?preview=1 runs a dry run that writes nothing.

import { userFromRequest } from "@/lib/ebayServer";
import { runSalesSync } from "@/lib/salesSync";

export const maxDuration = 60;

export async function POST(req: Request) {
  const u = await userFromRequest(req);
  if (!u) return Response.json({ error: "Not signed in." }, { status: 401 });

  // The seller is always the caller's own eBay connection (their ebay_tokens row, via RLS): never a client value.
  const { data: tok } = await u.db.from("ebay_tokens").select("ebay_username").eq("user_id", u.userId).maybeSingle();
  const seller = (tok?.ebay_username as string | null | undefined) ?? "";
  if (!seller) return Response.json({ error: "Connect your eBay account first." }, { status: 409 });

  const preview = new URL(req.url).searchParams.get("preview") === "1";
  try {
    return Response.json(await runSalesSync(preview, { env: process.env, seller }));
  } catch (e) {
    console.error("sales sync failed:", e);
    return Response.json({ error: e instanceof Error ? e.message : "Sync failed." }, { status: 502 });
  }
}
