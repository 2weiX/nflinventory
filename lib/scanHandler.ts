// Photo scan (S15): the testable core of POST /api/scan. Checks the caller is signed in, runs the scan,
// and returns the candidate. It has no database handle beyond auth.getUser and never writes: saving
// happens only when the review UI posts a confirmed card to the add-card path.

import { ScanError, scanCard, type ScanResult } from "./cardScan.ts";

export type ScanDeps = {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  /** Resolves a Supabase access token to a user id, or null. */
  getUser: (token: string) => Promise<string | null>;
  now?: () => number;
};

export type ScanBody = { image_b64?: unknown; media_type?: unknown; hint?: unknown } | null;

// Per-user limit, in memory (per server instance: a cost guard, not a security boundary).
export const SCAN_LIMIT = 20;
export const SCAN_WINDOW_MS = 60_000;
const hits = new Map<string, number[]>();

export function rateLimited(userId: string, now: number): boolean {
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < SCAN_WINDOW_MS);
  if (recent.length >= SCAN_LIMIT) {
    hits.set(userId, recent);
    return true;
  }
  recent.push(now);
  hits.set(userId, recent);
  return false;
}

/** `readBody` is only called after sign-in and the rate limit pass, so an unauthenticated request never has its body consumed. */
export async function handleScan(
  authorization: string,
  readBody: () => Promise<ScanBody>,
  deps: ScanDeps,
): Promise<{ status: number; json: ScanResult | { error: string } }> {
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  const userId = token ? await deps.getUser(token) : null;
  if (!userId) return { status: 401, json: { error: "Not signed in." } };
  if (rateLimited(userId, (deps.now ?? Date.now)())) {
    return { status: 429, json: { error: `Too many scans: the limit is ${SCAN_LIMIT} per minute. Wait a moment and try again.` } };
  }
  const body = await readBody();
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

/** Reads the JSON or multipart body of a scan request. */
export async function readScanBody(req: Request): Promise<ScanBody> {
  if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return null;
    return { image_b64: Buffer.from(await file.arrayBuffer()).toString("base64"), media_type: file.type, hint: String(form?.get("hint") ?? "") };
  }
  return req.json().catch(() => null);
}

/** The whole route, with the Supabase client injected. The client is used for auth.getUser and nothing else. */
export function scanRequest(req: Request, db: { auth: { getUser: (token: string) => Promise<{ data: { user: { id: string } | null } }> } }, deps: Omit<ScanDeps, "getUser"> = {}) {
  return handleScan(req.headers.get("authorization") ?? "", () => readScanBody(req), {
    ...deps,
    getUser: async (token) => (await db.auth.getUser(token)).data.user?.id ?? null,
  });
}
