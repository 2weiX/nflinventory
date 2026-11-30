// S11: eBay redirects here (via the RuName) with ?code&state. Exchange the code, store the refresh
// token encrypted, send the user back. Nothing token-shaped ever reaches the browser.

import { NextResponse } from "next/server";
import { ebayConfig, encrypt, exchangeCode, fetchIdentity, readState } from "@/lib/ebayAuth";
import { userFromToken } from "@/lib/ebayServer";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const u = new URL(req.url);
  const back = (path: string, result: string) => {
    const dest = new URL(path, u.origin);
    dest.searchParams.set("ebay", result);
    return NextResponse.redirect(dest);
  };

  const cfg = ebayConfig(process.env);
  const secret = process.env.EBAY_TOKEN_ENCRYPTION_KEY;
  const state = secret ? readState(u.searchParams.get("state") ?? "", secret) : null;
  if (!cfg || !secret || !state) return back("/", "error");
  if (u.searchParams.get("error") || !u.searchParams.get("code")) return back(state.ret, "declined");

  const user = await userFromToken(state.at);
  if (!user) return back(state.ret, "expired");

  try {
    const t = await exchangeCode(cfg, u.searchParams.get("code")!);
    if (!t.refreshToken) return back(state.ret, "error");
    const who = await fetchIdentity(cfg, t.accessToken);
    const { error } = await user.db.from("ebay_tokens").upsert({
      user_id: user.userId,
      refresh_token_enc: encrypt(t.refreshToken, secret),
      refresh_expires_at: t.refreshExpiresIn ? new Date(Date.now() + t.refreshExpiresIn * 1000).toISOString() : null,
      ebay_user_id: who.userId,
      ebay_username: who.username,
    });
    return back(state.ret, error ? "error" : "connected");
  } catch {
    return back(state.ret, "error");
  }
}
