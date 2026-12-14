// eBay OAuth (user-token flow) helpers for S11. Server-only: never import from client code.
// Refresh tokens are stored AES-256-GCM encrypted; the key comes from EBAY_TOKEN_ENCRYPTION_KEY.

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

export type EbayEnv = Record<string, string | undefined>;
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export const SCOPES = [
  "https://api.ebay.com/oauth/api_scope/sell.inventory",
  "https://api.ebay.com/oauth/api_scope/commerce.identity.readonly",
];

export type EbayConfig = { clientId: string; clientSecret: string; runame: string; sandbox: boolean };

export function ebayConfig(env: EbayEnv): EbayConfig | null {
  const clientId = env.EBAY_CLIENT_ID;
  const clientSecret = env.EBAY_CLIENT_SECRET;
  const runame = env.EBAY_RUNAME;
  if (!clientId || !clientSecret || !runame) return null;
  return { clientId, clientSecret, runame, sandbox: env.EBAY_ENV === "sandbox" };
}

export const apiBase = (c: { sandbox: boolean }) => (c.sandbox ? "https://api.sandbox.ebay.com" : "https://api.ebay.com");
const authBase = (c: { sandbox: boolean }) => (c.sandbox ? "https://auth.sandbox.ebay.com" : "https://auth.ebay.com");

/** The eBay consent page for this app. `redirect_uri` is the RuName, not a URL. */
export function authorizeUrl(c: EbayConfig, state: string): string {
  const q = new URLSearchParams({ client_id: c.clientId, response_type: "code", redirect_uri: c.runame, scope: SCOPES.join(" "), state });
  return `${authBase(c)}/oauth2/authorize?${q}`;
}

// --- encryption -------------------------------------------------------------------------------

/** Pre-HKDF key (plain SHA-256 of the secret): only used to read rows stored before per-purpose keys. */
const legacyKey = (secret: string) => createHash("sha256").update(secret).digest();
/** One key per purpose ("token" at rest, "state" in the OAuth round trip), so a blob from one cannot open the other. */
const keyFor = (secret: string, purpose: string) =>
  Buffer.from(hkdfSync("sha256", secret, "nflinventory-ebay-v1", purpose, 32));

export type KeyPurpose = "token" | "state";

/** AES-256-GCM, output `base64url(iv).base64url(tag).base64url(ciphertext)`. */
export function encrypt(plain: string, secret: string, purpose: KeyPurpose = "token"): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(secret, purpose), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString("base64url")).join(".");
}

export function decrypt(blob: string, secret: string, purpose: KeyPurpose = "token"): string {
  const [iv, tag, data] = blob.split(".").map((p) => Buffer.from(p, "base64url"));
  if (!iv || !tag || !data) throw new Error("malformed ciphertext");
  const open = (key: Buffer) => {
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString("utf8");
  };
  try {
    return open(keyFor(secret, purpose));
  } catch (e) {
    if (purpose !== "token") throw e; // only stored refresh tokens predate HKDF
    return open(legacyKey(secret));
  }
}

// --- state: carries the user's Supabase access token through the eBay round trip ------------------
// The callback is a plain browser redirect with no Authorization header, so the signed-in user's
// token travels inside the (encrypted, short-lived) `state`. RLS then scopes the token write.

export type OAuthState = { at: string; ret: string; exp: number; nonce?: string };

export const NONCE_COOKIE = "ebay_oauth_nonce";
export const newNonce = () => randomBytes(16).toString("base64url");

export function makeState(accessToken: string, ret: string, secret: string, now = Date.now(), nonce?: string): string {
  const s: OAuthState = { at: accessToken, ret: safeReturnPath(ret), exp: now + 15 * 60_000, nonce };
  return encrypt(JSON.stringify(s), secret, "state");
}

export function readState(state: string, secret: string, now = Date.now()): OAuthState | null {
  try {
    const s = JSON.parse(decrypt(state, secret, "state")) as OAuthState;
    return s.exp > now && typeof s.at === "string" ? { ...s, ret: safeReturnPath(s.ret) } : null;
  } catch {
    return null;
  }
}

/** Only same-site paths, so the callback can never be turned into an open redirect. */
export function safeReturnPath(p: string | null | undefined): string {
  return p && /^\/(?![/\\])/.test(p) ? p : "/";
}

// --- token calls ---------------------------------------------------------------------------------

export type TokenResult = { accessToken: string; refreshToken?: string; refreshExpiresIn?: number };

/** `permanent` = eBay refused the grant itself (invalid_grant & co): reconnecting is the only fix. Anything else may pass. */
export class TokenError extends Error {
  permanent: boolean;
  constructor(message: string, permanent: boolean) {
    super(message);
    this.permanent = permanent;
  }
}

async function tokenRequest(c: EbayConfig, body: Record<string, string>, f: FetchLike): Promise<TokenResult> {
  const res = await f(`${apiBase(c)}/identity/v1/oauth2/token`, {
    signal: AbortSignal.timeout(20_000),
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64")}`,
    },
    body: new URLSearchParams(body).toString(),
  });
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof j.access_token !== "string") {
    const permanent = res.status >= 400 && res.status < 500 && res.status !== 429 && /invalid_grant|invalid_scope|unauthorized_client/.test(String(j.error));
    throw new TokenError(`eBay sign-in failed: ${String(j.error_description ?? j.error ?? res.status)}`, permanent);
  }
  return {
    accessToken: j.access_token,
    refreshToken: typeof j.refresh_token === "string" ? j.refresh_token : undefined,
    refreshExpiresIn: typeof j.refresh_token_expires_in === "number" ? j.refresh_token_expires_in : undefined,
  };
}

export const exchangeCode = (c: EbayConfig, code: string, f: FetchLike = fetch) =>
  tokenRequest(c, { grant_type: "authorization_code", code, redirect_uri: c.runame }, f);

export const refreshAccessToken = (c: EbayConfig, refreshToken: string, f: FetchLike = fetch) =>
  tokenRequest(c, { grant_type: "refresh_token", refresh_token: refreshToken, scope: SCOPES.join(" ") }, f);

/** Best effort: who the eBay account is, so account-deletion notices can find the stored row. */
export async function fetchIdentity(c: EbayConfig, accessToken: string, f: FetchLike = fetch) {
  try {
    const host = c.sandbox ? "https://apiz.sandbox.ebay.com" : "https://apiz.ebay.com";
    const res = await f(`${host}/commerce/identity/v1/user/`, { headers: { authorization: `Bearer ${accessToken}` } });
    if (!res.ok) return { userId: null, username: null };
    const j = (await res.json()) as { userId?: string; username?: string };
    return { userId: j.userId ?? null, username: j.username ?? null };
  } catch {
    return { userId: null, username: null };
  }
}

/** Application (client-credentials) token, for public eBay endpoints such as the notification public key. */
export const appToken = (c: EbayConfig, f: FetchLike = fetch) =>
  tokenRequest(c, { grant_type: "client_credentials", scope: "https://api.ebay.com/oauth/api_scope" }, f);
