// Photo scan (S15): the testable core of POST /api/scan. Checks the caller is signed in, runs the scan,
// and returns the candidate. It has no database handle beyond auth.getUser and never writes: saving
// happens only when the review UI posts a confirmed card to the add-card path.

import { base64Bytes, MEDIA_TYPES, ScanError, scanCard, type ScanResult } from "./cardScan.ts";
import { splitSheet, type SplitResult } from "./sheetSplit.ts";

export type ScanDeps = {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  /** Resolves a Supabase access token to a user id, or null. */
  getUser: (token: string) => Promise<string | null>;
  now?: () => number;
  /** Sheet mode: the crop service and the single-card scan, injectable for tests. */
  splitSheet?: (image: Buffer, mediaType: string, opts?: { scanScale?: number }) => Promise<SplitResult>;
  scan?: typeof scanCard;
};

export type ScanBody = { image_b64?: unknown; media_type?: unknown; hint?: unknown; sheet?: unknown; scan_scale?: unknown } | null;

/** One detected card of a sheet: its crop (for the preview) and either a result or a plain-word error. */
export type SheetCard = {
  index: number;
  bbox: [number, number, number, number];
  image_b64: string;
  media_type: "image/jpeg";
} & ({ result: ScanResult } | { error: string });
export type SheetScanResult = { sheet: true; cards: SheetCard[]; skipped: number; note?: string };
export type ScanReply = ScanResult | SheetScanResult | { error: string; unavailable?: true };

export const MAX_SHEET_CROPS = 12;
export const MAX_SHEET_BYTES = 40 * 1024 * 1024;
const SHEET_SCAN_CONCURRENCY = 3;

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
): Promise<{ status: number; json: ScanReply }> {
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
  if (body.sheet === true || body.sheet === "true" || body.sheet === "1") return handleSheet(body, deps);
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

/** Sheet mode: split, then scan each crop through the single-card path. Still no database writes. */
async function handleSheet(body: NonNullable<ScanBody>, deps: ScanDeps): Promise<{ status: number; json: ScanReply }> {
  const mediaType = String(body.media_type);
  const b64 = String(body.image_b64);
  if (!(MEDIA_TYPES as readonly string[]).includes(mediaType)) return { status: 400, json: { error: "Use a JPEG, PNG, WebP or GIF photo." } };
  if (base64Bytes(b64) > MAX_SHEET_BYTES) return { status: 413, json: { error: "That sheet photo is over 40 MB. Shrink it and try again." } };
  const scale = Number(body.scan_scale);
  const split = await (deps.splitSheet ?? splitSheet)(Buffer.from(b64, "base64"), mediaType, scale > 0 && scale <= 4 ? { scanScale: scale } : {});
  if (!split.ok) return { status: split.reason === "unavailable" ? 503 : 502, json: { error: split.message, unavailable: true } };
  if (split.crops.length === 0) return { status: 503, json: { error: "No separate cards were found on that sheet, so it is scanned as a single card.", unavailable: true } };

  const used = split.crops.slice(0, MAX_SHEET_CROPS);
  const skipped = split.crops.length - used.length;
  const scan = deps.scan ?? scanCard;
  const cards: SheetCard[] = new Array(used.length);
  let nextCrop = 0;
  const worker = async () => {
    for (let i = nextCrop++; i < used.length; i = nextCrop++) {
      const crop = used[i];
      const base = { index: i + 1, bbox: crop.bbox, image_b64: crop.buffer.toString("base64"), media_type: "image/jpeg" as const };
      try {
        cards[i] = { ...base, result: await scan({ imageB64: base.image_b64, mediaType: base.media_type, hint: typeof body.hint === "string" ? body.hint : undefined }, deps.env ?? process.env, deps.fetch ?? fetch) };
      } catch (e) {
        cards[i] = { ...base, error: e instanceof ScanError ? e.message : "Scan failed. Try again." };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SHEET_SCAN_CONCURRENCY, used.length) }, worker));
  return {
    status: 200,
    json: { sheet: true, cards, skipped, ...(skipped ? { note: `Found ${split.crops.length} cards; only the first ${MAX_SHEET_CROPS} were read. Scan the rest separately.` } : {}) },
  };
}

/** Reads the JSON or multipart body of a scan request. */
export async function readScanBody(req: Request): Promise<ScanBody> {
  if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return null;
    return { image_b64: Buffer.from(await file.arrayBuffer()).toString("base64"), media_type: file.type, hint: String(form?.get("hint") ?? ""), sheet: form?.get("sheet") ?? undefined, scan_scale: form?.get("scan_scale") ?? undefined };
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
