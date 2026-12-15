// S11: begin the eBay consent flow. Called with fetch + Bearer token (the browser's address bar can't
// send one); answers { url } and the page navigates there. The `state` is an opaque handle to a server-side
// row: no Supabase token ever appears in the URL eBay sees.

import { authorizeUrl, ebayConfig, NONCE_COOKIE, safeReturnPath } from "@/lib/ebayAuth";
import { createOAuthState } from "@/lib/ebayOAuthState";
import { adminClient, json, userFromRequest } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  const cfg = ebayConfig(process.env);
  const secret = process.env.EBAY_TOKEN_ENCRYPTION_KEY;
  if (!cfg || !secret) {
    // names only, never values: the page can say exactly what is missing
    const missing = [
      ...(process.env.EBAY_CLIENT_ID ? [] : ["EBAY_CLIENT_ID"]),
      ...(process.env.EBAY_CLIENT_SECRET ? [] : ["EBAY_CLIENT_SECRET"]),
      ...(process.env.EBAY_RUNAME ? [] : ["EBAY_RUNAME"]),
      ...(secret ? [] : ["EBAY_TOKEN_ENCRYPTION_KEY"]),
    ];
    return json({ error: "not_configured",
                  message: `eBay is not configured on the server. Missing: ${missing.join(", ")}.` }, 503);
  }

  const admin = adminClient();
  if (!admin) return json({ error: "not_configured", message: "eBay is not configured on the server. Missing: SUPABASE_SECRET_KEY." }, 503);

  const ret = safeReturnPath(new URL(req.url).searchParams.get("return"));
  // `state` is the handle to the server-side row; the browser secret rides only in this HttpOnly cookie, so
  // a callback URL replayed from another browser (or lifted from a log) is refused.
  let flow;
  try {
    flow = await createOAuthState(admin, user.userId, ret);
  } catch (e) {
    console.error("ebay auth start failed:", e instanceof Error ? e.message : e);
    return json({ error: "state_failed", message: "Could not start the eBay connection. Try again." }, 500);
  }
  const res = json({ url: authorizeUrl(cfg, flow.state) });
  res.headers.append("set-cookie", `${NONCE_COOKIE}=${flow.browserSecret}; Path=/api/ebay/auth; Max-Age=900; HttpOnly; SameSite=Lax${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
  return res;
}
