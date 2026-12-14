// 'Drafts on eBay' feed: the signed-in user's UNPUBLISHED eBay offers, read through the eBay MCP
// on the harness. Runs as the user (Bearer = Supabase access token); RLS scopes everything, so a
// user only ever sees their own connected seller's drafts. Read-only: never publishes or edits.

import { DraftError } from "@/lib/ebayDraft";
import { attachTitles, draftListings, draftOffersViaMcp, resolveSeller } from "@/lib/ebayDraftsView";
import { json, userFromRequest } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";

const STATUS = { not_configured: 503, not_connected: 409, save_failed: 500, ebay_error: 502 } as const;

export async function GET(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);

  try {
    const seller = await resolveSeller(user.db, user.userId);
    if (!seller) return json({ error: "not_connected", message: "Connect your eBay account first." }, STATUS.not_connected);
    const listings = await draftListings(user.db);
    const { total, offers } = await draftOffersViaMcp(process.env, seller);
    return json({ seller, total, offers: attachTitles(offers, listings) });
  } catch (e) {
    if (e instanceof DraftError && e.code in STATUS) return json({ error: e.code, message: e.message }, STATUS[e.code as keyof typeof STATUS]);
    return json({ error: "unexpected", message: "Something went wrong reading the eBay drafts." }, 500);
  }
}
