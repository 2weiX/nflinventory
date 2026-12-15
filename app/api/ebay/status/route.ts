// WP-eBay: the signed-in user's connection state (their own ebay_tokens row via RLS), plus the
// refresh-token expiry warning and any open owner alerts (S21).
import { refreshExpiry } from "@/lib/ebayAuth";
import { userFromRequest } from "@/lib/ebayServer";

export async function GET(req: Request) {
  const u = await userFromRequest(req);
  if (!u) return Response.json({ error: "Not signed in." }, { status: 401 });
  const { data } = await u.db
    .from("ebay_tokens")
    .select("ebay_username, ebay_user_id, refresh_expires_at, created_at")
    .eq("user_id", u.userId)
    .limit(1);
  const row = (data ?? [])[0];
  const { data: alerts } = await u.db
    .from("ebay_alerts")
    .select("id, kind, message, created_at")
    .is("resolved_at", null)
    .order("created_at", { ascending: false })
    .limit(10);
  return Response.json({
    connected: Boolean(row),
    ebay_username: row?.ebay_username ?? null,
    ebay_user_id: row?.ebay_user_id ?? null,
    connected_at: row?.created_at ?? null,
    refresh_expires_at: row?.refresh_expires_at ?? null,
    // "soon" = lapses within 30 days, "expired" = reconnect now; the page says so
    refresh_status: row ? refreshExpiry(row.refresh_expires_at) : null,
    alerts: alerts ?? [],
  });
}
