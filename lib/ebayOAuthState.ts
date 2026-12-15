// Server-side state for the eBay consent round trip. The `state` query parameter is an opaque handle
// (eBay and any proxy log it); the user id and return path live in an `ebay_oauth_states` row that only
// the server's secret key can reach. A second random value, the browser secret, rides in an HttpOnly
// cookie, so a callback URL replayed from another browser is refused. Rows are single use.

import { createHash, randomBytes } from "node:crypto";
import { safeReturnPath } from "./ebayAuth.ts";

type DbLike = { from: (t: string) => any };

export const OAUTH_STATE_TTL_MS = 15 * 60_000;
const hash = (v: string) => createHash("sha256").update(v).digest("hex");

export type StartedFlow = { state: string; browserSecret: string };

export async function createOAuthState(db: DbLike, userId: string, ret: string, now = Date.now()): Promise<StartedFlow> {
  const state = randomBytes(24).toString("base64url");
  const browserSecret = randomBytes(24).toString("base64url");
  // housekeeping: abandoned flows do not pile up
  await db.from("ebay_oauth_states").delete().lt("expires_at", new Date(now).toISOString());
  const { error } = await db.from("ebay_oauth_states").insert({
    state_hash: hash(state),
    browser_hash: hash(browserSecret),
    user_id: userId,
    ret: safeReturnPath(ret),
    expires_at: new Date(now + OAUTH_STATE_TTL_MS).toISOString(),
  });
  if (error) throw new Error(`could not store the sign-in state: ${error.message}`);
  return { state, browserSecret };
}

export type ConsumedFlow = { userId: string; ret: string };

/** Deletes the row and returns it only if it is unexpired and the browser secret matches. A wrong secret still burns the row. */
export async function consumeOAuthState(db: DbLike, state: string, browserSecret: string | undefined, now = Date.now()): Promise<ConsumedFlow | null> {
  if (!state) return null;
  const { data, error } = await db.from("ebay_oauth_states").delete().eq("state_hash", hash(state)).select("user_id, ret, browser_hash, expires_at");
  const row = (data ?? [])[0] as { user_id: string; ret: string; browser_hash: string; expires_at: string } | undefined;
  if (error || !row) return null;
  if (Date.parse(row.expires_at) <= now) return null;
  if (!browserSecret || hash(browserSecret) !== row.browser_hash) return null;
  return { userId: row.user_id, ret: safeReturnPath(row.ret) };
}
