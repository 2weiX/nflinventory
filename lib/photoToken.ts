// S27o: signed, expiring, user-scoped photo tokens (server-only). A browser <img> cannot send an
// Authorization header, so the photo route also accepts `?pt=<token>`. The token proves "this user,
// until exp" for the photo route only; it is not a credential for anything else. Never log it.

import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

const key = (): Buffer => {
  const secret = process.env.EBAY_TOKEN_ENCRYPTION_KEY;
  if (!secret) throw new Error("EBAY_TOKEN_ENCRYPTION_KEY is not set");
  return Buffer.from(hkdfSync("sha256", secret, "nflinventory", "photo-token-v1", 32));
};

const mac = (payload: string) => createHmac("sha256", key()).update(payload).digest("hex");

export function signPhotoToken(userId: string, now = Date.now(), ttlMs = 10 * 60_000): string {
  const exp = now + ttlMs;
  return `${userId}.${exp}.${mac(`${userId}.${exp}`)}`;
}

/** The token's user id when it is genuine and unexpired, else null. */
export function photoTokenUser(token: string | null | undefined, now = Date.now()): string | null {
  try {
    const m = /^([0-9a-fA-F-]{36})\.(\d{1,16})\.([0-9a-f]{64})$/.exec(token ?? "");
    if (!m) return null;
    const [, userId, exp, sig] = m;
    if (Number(exp) <= now) return null;
    const want = Buffer.from(mac(`${userId}.${exp}`), "hex");
    const got = Buffer.from(sig, "hex");
    return got.length === want.length && timingSafeEqual(got, want) ? userId : null;
  } catch {
    return null;
  }
}

export const verifyPhotoToken = (token: string, now = Date.now()): boolean => photoTokenUser(token, now) !== null;
