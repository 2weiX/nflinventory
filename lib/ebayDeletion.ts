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

/** What an erase clears besides the listings rows and the token: eBay ids on lots and on imported sales. */
const NULLED: [table: string, columns: string[]][] = [
  ["lots", ["ebay_sku", "ebay_offer_id", "ebay_item_id"]],
  ["sales", ["ebay_item_id", "ebay_transaction_id"]],
];

/**
 * Erases the stored eBay data of the account named in a deletion notice. Every delete result is checked;
 * failures are collected, not thrown, so one bad table does not stop the rest.
 * eBay ids and tokens go: listings rows are deleted, the eBay ids on lots and sales are nulled.
 * The cards, lots and sales themselves are the user's own inventory and bookkeeping and stay (owner scope
 * decision recorded in docs/EBAY_LIMITS.md). The token row goes LAST and only when everything else
 * worked: it is how a retried notice finds the owner again.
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
  const attempt = async (what: string, run: () => Promise<{ error: { message: string } | null }>) => {
    try {
      const { error } = await run();
      if (error) failed.push(`${what}: ${error.message}`);
    } catch (e) {
      failed.push(`${what}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  await attempt("listings", () => db.from("listings").delete().eq("channel", "ebay").in("user_id", ids));
  for (const [table, columns] of NULLED) {
    await attempt(table, () => db.from(table).update(Object.fromEntries(columns.map((c) => [c, null]))).in("user_id", ids));
  }
  if (!failed.length) await attempt("ebay_tokens", () => db.from("ebay_tokens").delete().in("user_id", ids));
  return { erased: failed.length ? 0 : ids.length, failed };
}

/**
 * An erase that did not complete must not live only in a log line: eBay may not retry (it does not once it
 * has seen a 200), and a retry that finds nothing left to do hides the residue. Writes an owner-visible row
 * to ebay_alerts (shown on the eBay page). Returns whether the alert was stored.
 */
export async function recordEraseAlert(
  db: DbLike | null,
  target: { userId: string | null; username: string | null } | null,
  failed: string[],
): Promise<boolean> {
  if (!failed.length) return true;
  const message = `An eBay account-deletion notice could not be fully honoured: ${failed.join("; ")}. Some eBay data may still be stored - check and erase it by hand.`;
  console.error("eBay account deletion ALERT:", message);
  if (!db) return false;
  try {
    // user_id stays null: the notice names an eBay account, and the app is the owner's own (null rows are
    // readable by every signed-in user, public sign-ups are off)
    const { error } = await db.from("ebay_alerts").insert({ user_id: null, kind: "ebay_erase_failed", message, detail: { target, failed } });
    if (error) console.error("eBay account deletion: storing the alert failed:", error.message);
    return !error;
  } catch (e) {
    console.error("eBay account deletion: storing the alert failed:", e instanceof Error ? e.message : e);
    return false;
  }
}
