// eBay marketplace account-deletion notifications (required before the app stores any eBay data).

import { createHash, createVerify } from "node:crypto";
import { apiBase, appToken, type EbayConfig, type FetchLike } from "./ebayAuth.ts";

/** Answer to eBay's GET challenge: hex SHA-256 of challengeCode + verificationToken + endpoint URL. */
export const challengeResponse = (challengeCode: string, verificationToken: string, endpoint: string) =>
  createHash("sha256").update(challengeCode).update(verificationToken).update(endpoint).digest("hex");

type Key = { pem: string; digest: string; at: number };
const keyCache = new Map<string, Key>();
const KEY_TTL = 60 * 60_000;

async function publicKey(cfg: EbayConfig, kid: string, f: FetchLike, now: number): Promise<Key> {
  const hit = keyCache.get(kid);
  if (hit && now - hit.at < KEY_TTL) return hit;
  const { accessToken } = await appToken(cfg, f);
  const res = await f(`${apiBase(cfg)}/commerce/notification/v1/public_key/${encodeURIComponent(kid)}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`public key lookup failed (${res.status})`);
  const j = (await res.json()) as { key: string; digest?: string };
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
