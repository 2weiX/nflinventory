// Diagnostics for the eBay key mismatch: SHA-256 prefixes of the settings the
// running deployment actually sees. Hash prefixes of secrets - never values.
// Signed-in users only: the prefixes of an API secret are not for the public.
import { createHash } from "node:crypto";

export type FingerprintDeps = {
  env: Record<string, string | undefined>;
  /** Resolves a Supabase access token to a user id, or null. */
  getUser: (token: string) => Promise<string | null>;
};

const NAMES = ["EBAY_TOKEN_ENCRYPTION_KEY", "EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET", "EBAY_RUNAME"] as const;

export async function handleFingerprint(
  authorization: string,
  deps: FingerprintDeps,
): Promise<{ status: number; json: Record<string, string> }> {
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  const userId = token ? await deps.getUser(token).catch(() => null) : null;
  if (!userId) return { status: 401, json: { error: "Not signed in." } };
  const json: Record<string, string> = {};
  for (const name of NAMES) {
    const v = deps.env[name];
    json[name] = v ? createHash("sha256").update(v).digest("hex").slice(0, 12) : "MISSING";
  }
  return { status: 200, json };
}
