// Photo scan (S15): the testable core of POST /api/scan. Checks the caller is signed in, runs the scan,
// and returns the candidate. It has no database handle beyond auth.getUser and never writes: saving
// happens only when the review UI posts a confirmed card to the add-card path.

import { ScanError, scanCard, type ScanResult } from "./cardScan.ts";

export type ScanDeps = {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  /** Resolves a Supabase access token to a user id, or null. */
  getUser: (token: string) => Promise<string | null>;
};

export async function handleScan(
  authorization: string,
  body: { image_b64?: unknown; media_type?: unknown; hint?: unknown } | null,
  deps: ScanDeps,
): Promise<{ status: number; json: ScanResult | { error: string } }> {
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (!token || !(await deps.getUser(token))) return { status: 401, json: { error: "Not signed in." } };
  if (!body || typeof body.image_b64 !== "string" || typeof body.media_type !== "string") {
    return { status: 400, json: { error: "Send image_b64 and media_type." } };
  }
  try {
    const json = await scanCard(
      { imageB64: body.image_b64, mediaType: body.media_type, hint: typeof body.hint === "string" ? body.hint : undefined },
      deps.env ?? process.env,
      deps.fetch ?? fetch,
    );
    return { status: 200, json };
  } catch (e) {
    if (e instanceof ScanError) return { status: e.status, json: { error: e.message } };
    return { status: 500, json: { error: "Scan failed. Try again." } };
  }
}
