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
  splitSheet?: (image: Buffer, mediaType: string, opts?: { scanScale?: number; rows?: number; cols?: number }) => Promise<SplitResult>;
  scan?: typeof scanCard;
};

export type ScanBody = { image_b64?: unknown; media_type?: unknown; hint?: unknown; sheet?: unknown; scan_scale?: unknown; rows?: unknown; cols?: unknown } | null;

/** One detected card of a sheet: its crop (for the preview) and either a result or a plain-word error. */
export type SheetCard = {
  index: number;
  bbox: [number, number, number, number];
  image_b64: string;
  media_type: "image/jpeg";
} & ({ result: ScanResult } | { error: string; no_card?: true });
export type SheetScanResult = { sheet: true; cards: SheetCard[]; skipped: number; note?: string };
export type ScanReply = ScanResult | SheetScanResult | { error: string; unavailable?: true };

/** A grid dimension from the request: undefined when absent, null when present but not an integer 1..4. */
export function gridDim(v: unknown): number | undefined | null {
  if (v === undefined || v === null || v === "") return undefined;
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : null;
}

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
  const rows = gridDim(body.rows);
  const cols = gridDim(body.cols);
  if (rows === null || cols === null) return { status: 400, json: { error: "Rows and columns must each be a whole number from 1 to 4." } };
  const scale = Number(body.scan_scale);
  const split = await (deps.splitSheet ?? splitSheet)(Buffer.from(b64, "base64"), mediaType, {
    ...(scale > 0 && scale <= 4 ? { scanScale: scale } : {}),
    ...(rows ? { rows } : {}),
    ...(cols ? { cols } : {}),
  });
  if (!split.ok) {
    // Only a missing crop service falls back to scanning the photo as one card; a timeout or crash must not
    // silently spend a model call on a whole sheet.
    if (split.reason === "unavailable") return { status: 503, json: { error: split.message, unavailable: true } };
    return { status: 502, json: { error: "The splitter failed - try again or scan the cards one by one." } };
  }

  // A band that neither passed the size guard nor refined to a card is empty holder or background: not scanned.
  const scan = deps.scan ?? scanCard;
  const cards: SheetCard[] = [];
  const todo: number[] = [];
  let skipped = 0;
  split.crops.forEach((crop, i) => {
    const base = { index: i + 1, bbox: crop.bbox, image_b64: crop.buffer.toString("base64"), media_type: "image/jpeg" as const };
    if (!crop.size_ok && !crop.refined) {
      cards.push({ ...base, error: "no card found", no_card: true });
    } else if (todo.length >= MAX_SHEET_CROPS) {
      skipped++;
    } else {
      todo.push(cards.length);
      cards.push(base as SheetCard);
    }
  });
  const found = todo.length + skipped;
  let nextCrop = 0;
  const worker = async () => {
    for (let i = nextCrop++; i < todo.length; i = nextCrop++) {
      const slot = todo[i];
      const base = cards[slot];
      try {
        cards[slot] = { ...base, result: await scan({ imageB64: base.image_b64, mediaType: base.media_type, hint: typeof body.hint === "string" ? body.hint : undefined }, deps.env ?? process.env, deps.fetch ?? fetch) };
      } catch (e) {
        cards[slot] = { ...base, error: e instanceof ScanError ? e.message : "Scan failed. Try again." };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SHEET_SCAN_CONCURRENCY, todo.length) }, worker));
  return {
    status: 200,
    json: {
      sheet: true,
      cards,
      skipped,
      ...(found === 0
        ? { note: "No cards were found on that sheet. Check the rows and columns setting, or scan the cards one by one." }
        : skipped
          ? { note: `Found ${found} cards; only the first ${MAX_SHEET_CROPS} were read. Scan the rest separately.` }
          : {}),
    },
  };
}

/** Reads the JSON or multipart body of a scan request. */
export async function readScanBody(req: Request): Promise<ScanBody> {
  if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return null;
    return { image_b64: Buffer.from(await file.arrayBuffer()).toString("base64"), media_type: file.type, hint: String(form?.get("hint") ?? ""), rows: form?.get("rows") ?? undefined, cols: form?.get("cols") ?? undefined, sheet: form?.get("sheet") ?? undefined, scan_scale: form?.get("scan_scale") ?? undefined };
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
