// eBay OAuth (user-token flow) helpers for S11. Server-only: never import from client code.
// Refresh tokens are stored AES-256-GCM encrypted; the key comes from EBAY_TOKEN_ENCRYPTION_KEY.

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

export type EbayEnv = Record<string, string | undefined>;
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export const SCOPES = [
  "https://api.ebay.com/oauth/api_scope/sell.inventory",
  "https://api.ebay.com/oauth/api_scope/commerce.identity.readonly",
  "https://api.ebay.com/oauth/api_scope", // the catalog lookup (lib/ebayCatalog.ts) mints with this one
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
// One master secret, one derived key per purpose (HKDF-SHA256), so a key leaked or misused for one
// purpose is useless for another. Rows written before the HKDF change used sha256(secret) directly:
// decrypt() still reads them, encrypt() never writes that form again.

export const REFRESH_TOKEN_PURPOSE = "ebay-refresh-token-v1";

const deriveKey = (secret: string, purpose: string) =>
  Buffer.from(hkdfSync("sha256", secret, "nflinventory", purpose, 32));
const legacyKey = (secret: string) => createHash("sha256").update(secret).digest();

/** AES-256-GCM, output `base64url(iv).base64url(tag).base64url(ciphertext)`. */
export function encrypt(plain: string, secret: string, purpose = REFRESH_TOKEN_PURPOSE): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret, purpose), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString("base64url")).join(".");
}

export function decrypt(blob: string, secret: string, purpose = REFRESH_TOKEN_PURPOSE): string {
  const [iv, tag, data] = blob.split(".").map((p) => Buffer.from(p, "base64url"));
  if (!iv || !tag || !data) throw new Error("malformed ciphertext");
  const open = (key: Buffer) => {
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString("utf8");
  };
  try {
    return open(deriveKey(secret, purpose));
  } catch {
    return open(legacyKey(secret)); // a token stored before per-purpose keys
  }
}

// --- consent round trip ---------------------------------------------------------------------------
// The callback is a plain browser redirect with no Authorization header. The `state` parameter that eBay
// sees (and logs) is an opaque random handle: who started the flow lives in a server-side row
// (lib/ebayOAuthState.ts), never in the URL. A second secret rides only in an HttpOnly cookie.

export const NONCE_COOKIE = "ebay_oauth_nonce";

/** Only same-site paths, so the callback can never be turned into an open redirect. */
export function safeReturnPath(p: string | null | undefined): string {
  return p && /^\/(?![/\\])/.test(p) ? p : "/";
}

// --- token calls ---------------------------------------------------------------------------------

export type TokenResult = { accessToken: string; refreshToken?: string; refreshExpiresIn?: number };

/** Why a token call failed: `invalid_grant` = the grant is dead, reconnect; `invalid_scope` = the stored grant predates a scope we now ask for, reconnect; `transient` = eBay or the network, retry. */
export type EbayAuthFailure = "invalid_grant" | "invalid_scope" | "transient" | "other";

export class EbayAuthError extends Error {
  kind: EbayAuthFailure;
  constructor(kind: EbayAuthFailure, message: string) {
    super(message);
    this.kind = kind;
  }
}

async function tokenRequest(c: EbayConfig, body: Record<string, string>, f: FetchLike): Promise<TokenResult> {
  let res: Response;
  try {
    res = await f(`${apiBase(c)}/identity/v1/oauth2/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64")}`,
      },
      body: new URLSearchParams(body).toString(),
    });
  } catch (e) {
    throw new EbayAuthError("transient", `eBay sign-in could not reach eBay: ${e instanceof Error ? e.message : String(e)}`);
  }
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof j.access_token !== "string") {
    const kind: EbayAuthFailure = j.error === "invalid_grant" ? "invalid_grant" : j.error === "invalid_scope" ? "invalid_scope" : res.status === 429 || res.status >= 500 ? "transient" : "other";
    throw new EbayAuthError(kind, `eBay sign-in failed: ${String(j.error_description ?? j.error ?? res.status)}`);
  }
  return {
    accessToken: j.access_token,
    refreshToken: typeof j.refresh_token === "string" ? j.refresh_token : undefined,
    refreshExpiresIn: typeof j.refresh_token_expires_in === "number" ? j.refresh_token_expires_in : undefined,
  };
}

/** The refresh token lives ~18 months. `soon` = lapses within 30 days, `expired` = already lapsed. */
export const REFRESH_WARN_MS = 30 * 24 * 60 * 60_000;
export function refreshExpiry(expiresAt: string | null | undefined, now = Date.now()): "ok" | "soon" | "expired" | "unknown" {
  const t = expiresAt ? Date.parse(expiresAt) : NaN;
  if (!Number.isFinite(t)) return "unknown";
  return t <= now ? "expired" : t - now <= REFRESH_WARN_MS ? "soon" : "ok";
}

export const exchangeCode = (c: EbayConfig, code: string, f: FetchLike = fetch) =>
  tokenRequest(c, { grant_type: "authorization_code", code, redirect_uri: c.runame }, f);

export const refreshAccessToken = (c: EbayConfig, refreshToken: string, f: FetchLike = fetch, scopes: string[] = SCOPES) =>
  tokenRequest(c, { grant_type: "refresh_token", refresh_token: refreshToken, scope: scopes.join(" ") }, f);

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
