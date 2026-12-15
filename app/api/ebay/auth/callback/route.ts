// S11: eBay redirects here (via the RuName) with ?code&state. Exchange the code, store the refresh
// token encrypted, send the user back. Nothing token-shaped ever reaches the browser.

import { NextResponse } from "next/server";
import { ebayConfig, encrypt, exchangeCode, fetchIdentity, NONCE_COOKIE } from "@/lib/ebayAuth";
import { consumeOAuthState } from "@/lib/ebayOAuthState";
import { adminClient } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const u = new URL(req.url);
  const clearNonce = `${NONCE_COOKIE}=; Path=/api/ebay/auth; Max-Age=0; HttpOnly; SameSite=Lax`;
  const back = (path: string, result: string) => {
    const dest = new URL(path, u.origin);
    dest.searchParams.set("ebay", result);
    const res = NextResponse.redirect(dest);
    res.headers.append("set-cookie", clearNonce);
    return res;
  };

  const cfg = ebayConfig(process.env);
  const secret = process.env.EBAY_TOKEN_ENCRYPTION_KEY;
  const admin = adminClient();
  if (!cfg || !secret || !admin) return back("/", "error");
  const cookie = req.headers.get("cookie")?.split(/;\s*/).find((c) => c.startsWith(`${NONCE_COOKIE}=`))?.slice(NONCE_COOKIE.length + 1);
  // single use: the row is gone after this call, whatever the outcome
  const flow = await consumeOAuthState(admin, u.searchParams.get("state") ?? "", cookie);
  if (!flow) {
    return new Response("This eBay sign-in link was not started in this browser, has expired, or has already been used. Start the connection again from the app.", {
      status: 401,
      headers: { "content-type": "text/plain; charset=utf-8", "set-cookie": clearNonce },
    });
  }
  if (u.searchParams.get("error") || !u.searchParams.get("code")) return back(flow.ret, "declined");

  try {
    const t = await exchangeCode(cfg, u.searchParams.get("code")!);
    if (!t.refreshToken) return back(flow.ret, "error");
    const who = await fetchIdentity(cfg, t.accessToken);
    // Never keep a token whose owner we cannot name: an eBay account-deletion notice could not find it.
    if (!who.userId && !who.username) return back(flow.ret, "identity_failed");
    // the secret-key client writes, scoped to the user id the server-side state row named
    const { error } = await admin.from("ebay_tokens").upsert({
      user_id: flow.userId,
      refresh_token_enc: encrypt(t.refreshToken, secret),
      refresh_expires_at: t.refreshExpiresIn ? new Date(Date.now() + t.refreshExpiresIn * 1000).toISOString() : null,
      ebay_user_id: who.userId,
      ebay_username: who.username,
    });
    return back(flow.ret, error ? "error" : "connected");
  } catch (e) {
    console.error("ebay callback failed:", e instanceof Error ? e.message : e);
    return back(flow.ret, `error:${e instanceof Error ? e.message.slice(0, 120) : "unknown"}`);
  }
}
