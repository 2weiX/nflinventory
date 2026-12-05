// eBay marketplace account-deletion notifications (required before the app stores any eBay data).

import { createHash, createVerify } from "node:crypto";
import { apiBase, appToken, type EbayConfig, type FetchLike } from "./ebayAuth.ts";

/** Answer to eBay's GET challenge: hex SHA-256 of challengeCode + verificationToken + endpoint URL. */
export const challengeResponse = (challengeCode: string, verificationToken: string, endpoint: string) =>
  createHash("sha256").update(challengeCode).update(verificationToken).update(endpoint).digest("hex");

type Key = { pem: string; digest: string; at: number };
const keyCache = new Map<string, Key>();
const KEY_TTL = 60 * 60_000;
// Failed lookups are remembered too, so an unauthenticated POST naming the same bad kid cannot make us
// call eBay on every request.
const badKids = new Map<string, number>();
const BAD_KID_TTL = 10 * 60_000;
const BAD_KID_MAX = 500;

async function publicKey(cfg: EbayConfig, kid: string, f: FetchLike, now: number): Promise<Key> {
  const hit = keyCache.get(kid);
  if (hit && now - hit.at < KEY_TTL) return hit;
  const badAt = badKids.get(kid);
  if (badAt !== undefined && now - badAt < BAD_KID_TTL) throw new Error("public key lookup failed recently");
  let j: { key: string; digest?: string };
  try {
    const { accessToken } = await appToken(cfg, f);
    const res = await f(`${apiBase(cfg)}/commerce/notification/v1/public_key/${encodeURIComponent(kid)}`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) throw new Error(`public key lookup failed (${res.status})`);
    j = (await res.json()) as { key: string; digest?: string };
  } catch (e) {
    if (badKids.size >= BAD_KID_MAX) badKids.delete(badKids.keys().next().value!);
    badKids.set(kid, now);
    throw e;
  }
  const body = j.key.replace(/-----[A-Z ]+-----|\s/g, "");
  const key = { pem: `-----BEGIN PUBLIC KEY-----\n${body.match(/.{1,64}/g)!.join("\n")}\n-----END PUBLIC KEY-----\n`, digest: j.digest ?? "SHA1", at: now };
  keyCache.set(kid, key);
  return key;
}

/** Verifies `x-ebay-signature` over the raw request body with eBay's published ECDSA key. */
export async function verifySignature(rawBody: string, header: string | null, cfg: EbayConfig, f: FetchLike = fetch, now = Date.now()): Promise<boolean> {
  try {
    if (!header) return false;
    const sig = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { kid: string; signature: string; digest?: string };
    const key = await publicKey(cfg, sig.kid, f, now);
    const v = createVerify((sig.digest ?? key.digest).replace("-", ""));
    v.update(rawBody);
    return v.verify(key.pem, sig.signature, "base64");
  } catch {
    return false;
  }
}

/** Pulls the eBay account identifiers out of a notification payload. */
export function deletionTarget(payload: unknown): { userId: string | null; username: string | null } | null {
  const d = (payload as { notification?: { data?: { userId?: string; username?: string } } } | null)?.notification?.data;
  if (!d || (!d.userId && !d.username)) return null;
  return { userId: d.userId ?? null, username: d.username ?? null };
}

type DbLike = { from: (t: string) => any };

/**
 * Erases the stored eBay data of the account named in a deletion notice. Every delete result is checked;
 * failures are collected, not thrown, so one bad table does not stop the rest.
 * eBay ids and tokens go; the cards themselves are the user's own inventory and stay.
 */
export async function eraseEbayData(db: DbLike, target: { userId: string | null; username: string | null }): Promise<{ erased: number; failed: string[] }> {
  const failed: string[] = [];
  const owners = new Set<string>();
  for (const [col, val] of [["ebay_user_id", target.userId], ["ebay_username", target.username]] as const) {
    if (!val) continue;
    const { data, error } = await db.from("ebay_tokens").select("user_id").eq(col, val);
    if (error) failed.push(`ebay_tokens lookup by ${col}: ${error.message}`);
    for (const r of (data ?? []) as { user_id: string }[]) owners.add(r.user_id);
  }
  if (!owners.size) return { erased: 0, failed };
  const ids = [...owners];
  const steps: [string, () => Promise<{ error: { message: string } | null }>][] = [
    ["listings", () => db.from("listings").delete().eq("channel", "ebay").in("user_id", ids)],
    ["ebay_tokens", () => db.from("ebay_tokens").delete().in("user_id", ids)],
  ];
  for (const [table, run] of steps) {
    try {
      const { error } = await run();
      if (error) failed.push(`${table}: ${error.message}`);
    } catch (e) {
      failed.push(`${table}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { erased: failed.length ? 0 : ids.length, failed };
}
