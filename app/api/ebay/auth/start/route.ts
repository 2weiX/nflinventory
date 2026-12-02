// S11: begin the eBay consent flow. Called with fetch + Bearer token (the browser's address bar can't
// send one); answers { url } and the page navigates there. The Supabase token rides in the encrypted state.

import { authorizeUrl, ebayConfig, makeState, newNonce, NONCE_COOKIE, safeReturnPath } from "@/lib/ebayAuth";
import { json, userFromRequest } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await userFromRequest(req);
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  const cfg = ebayConfig(process.env);
  const secret = process.env.EBAY_TOKEN_ENCRYPTION_KEY;
  if (!cfg || !secret) return json({ error: "not_configured", message: "eBay is not configured on the server (missing EBAY_* settings)." }, 503);

  const ret = safeReturnPath(new URL(req.url).searchParams.get("return"));
  // The nonce rides in the encrypted state and in this cookie; the callback needs both to match, so a
  // copied callback URL replayed from another browser is refused.
  const nonce = newNonce();
  const res = json({ url: authorizeUrl(cfg, makeState(user.token, ret, secret, Date.now(), nonce)) });
  res.headers.append("set-cookie", `${NONCE_COOKIE}=${nonce}; Path=/api/ebay/auth; Max-Age=900; HttpOnly; SameSite=Lax${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
  return res;
}
