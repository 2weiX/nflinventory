// WP-eBay: the signed-in user's connection state (their own ebay_tokens row via RLS).
import { userFromRequest } from "@/lib/ebayServer";

export async function GET(req: Request) {
  const u = await userFromRequest(req);
  if (!u) return Response.json({ error: "Not signed in." }, { status: 401 });
  const { data } = await u.db
    .from("ebay_tokens")
    .select("ebay_username, ebay_user_id, refresh_expires_at")
    .eq("user_id", u.userId)
    .limit(1);
  const row = (data ?? [])[0];
  return Response.json({
    connected: Boolean(row),
    ebay_username: row?.ebay_username ?? null,
    ebay_user_id: row?.ebay_user_id ?? null,
    connected_at: row?.refresh_expires_at ?? null, // legacy name: this is the expiry, not the connect time
    refresh_expires_at: row?.refresh_expires_at ?? null,
    expires_in_days: row?.refresh_expires_at ? Math.floor((Date.parse(row.refresh_expires_at as string) - Date.now()) / 86_400_000) : null,
  });
}
