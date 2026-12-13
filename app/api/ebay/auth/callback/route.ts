// S11: eBay redirects here (via the RuName) with ?code&state. Exchange the code, store the refresh
// token encrypted, send the user back. Nothing token-shaped ever reaches the browser.

import { NextResponse } from "next/server";
import { ebayConfig, encrypt, exchangeCode, fetchIdentity, NONCE_COOKIE, readState } from "@/lib/ebayAuth";
import { userFromToken } from "@/lib/ebayServer";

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
  const state = secret ? readState(u.searchParams.get("state") ?? "", secret) : null;
  if (!cfg || !secret || !state) return back("/", "error");
  const cookie = req.headers.get("cookie")?.split(/;\s*/).find((c) => c.startsWith(`${NONCE_COOKIE}=`))?.slice(NONCE_COOKIE.length + 1);
  if (!state.nonce || cookie !== state.nonce) {
    return new Response("This eBay sign-in link was not started in this browser, or it has already been used. Start the connection again from the app.", {
      status: 401,
      headers: { "content-type": "text/plain; charset=utf-8", "set-cookie": clearNonce },
    });
  }
  if (u.searchParams.get("error") || !u.searchParams.get("code")) return back(state.ret, "declined");

  const user = await userFromToken(state.at);
  if (!user) return back(state.ret, "expired");

  try {
    const t = await exchangeCode(cfg, u.searchParams.get("code")!);
    if (!t.refreshToken) return back(state.ret, "error");
    const who = await fetchIdentity(cfg, t.accessToken);
    // Never keep a token whose owner we cannot name: an eBay account-deletion notice could not find it.
    if (!who.userId && !who.username) return back(state.ret, "identity_failed");
    const { error } = await user.db.from("ebay_tokens").upsert({
      user_id: user.userId,
      refresh_token_enc: encrypt(t.refreshToken, secret),
      refresh_expires_at: t.refreshExpiresIn ? new Date(Date.now() + t.refreshExpiresIn * 1000).toISOString() : null,
      ebay_user_id: who.userId,
      ebay_username: who.username,
    });
    return back(state.ret, error ? "error" : "connected");
  } catch (e) {
    console.error("ebay callback failed:", e instanceof Error ? e.message : e);
    return back(state.ret, `error:${e instanceof Error ? e.message.slice(0, 120) : "unknown"}`);
  }
}
