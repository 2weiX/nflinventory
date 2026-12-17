// Photo scan (S15): the testable core of POST /api/scan. Checks the caller is signed in, runs the scan,
// and returns the candidate. It has no database handle beyond auth.getUser and never writes: saving
// happens only when the review UI posts a confirmed card to the add-card path.

import { base64Bytes, MEDIA_TYPES, ScanError, scanCard, type Env, type ScanResult, type CardCandidate } from "./cardScan.ts";
import { harnessMcpUrl } from "./harnessUrl.ts";
import { createLimiter } from "./rateLimit.ts";
import type { JobStatus } from "./scanJob.ts";
import { splitSheet, type SplitResult } from "./sheetSplit.ts";

export type ScanDeps = {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  /** Resolves a Supabase access token to a user id, or null. */
  getUser: (token: string) => Promise<string | null>;
  /** S15d: scan the sheet on the harness (the crop cascade + the free CLI live there). */
  harnessScan?: HarnessScan;
  /** S15d: report the owner's correction back to the harness after a save. */
  harnessFeedback?: HarnessFeedback;
  /** WP4: deterministic pairing of two locate_sheet replies. */
  harnessPair?: ReturnType<typeof harnessPairFromEnv>;
  /** WP6: one read per card pair. */
  harnessReadPair?: ReturnType<typeof harnessReadPairFromEnv>;
  /** S15 job flow: the harness split_pair_start / _status / _collect tools. */
  harnessPairJob?: ReturnType<typeof harnessPairJobFromEnv>;
  now?: () => number;
  /** Sheet mode: the crop service and the single-card scan, injectable for tests. */
  splitSheet?: (image: Buffer, mediaType: string, opts?: { scanScale?: number; rows?: number; cols?: number }) => Promise<SplitResult>;
  scan?: typeof scanCard;
};

export type ScanBody = { image_b64?: unknown; media_type?: unknown; hint?: unknown; sheet?: unknown; scan_scale?: unknown; rows?: unknown; cols?: unknown; work_dpi?: unknown; job?: { action?: unknown; a_b64?: unknown; b_b64?: unknown; work_dpi?: unknown; job?: unknown; card?: unknown; n?: unknown }; pair?: { sheet_a: unknown; sheet_b: unknown }; read_pair?: { front_b64: unknown; back_b64: unknown } } | null;

/** S15d: the harness scan (nfl-mcp scan_sheet). Returns the reply JSON verbatim. */
export type HarnessFeedback = (
  original: unknown,
  corrected: unknown,
  hint?: string,
) => Promise<void>;

/** Fire-and-forget the owner's correction to the harness scan_feedback tool. Best effort:
 * a failure is logged, never thrown - saving the card must not depend on training data. */
export function harnessFeedbackFromEnv(env: Env, f: typeof fetch = fetch): HarnessFeedback {
  return async (original, corrected, hint) => {
    const url = env.HARNESS_SCAN_URL;
    const token = env.NFL_MCP_TOKEN;
    if (!url || !token) throw new Error("HARNESS_SCAN_URL or NFL_MCP_TOKEN is not set");
    const body = {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "scan_feedback", arguments: { original, corrected, ...(hint ? { hint } : {}) } },
    };
    const res = await f(harnessMcpUrl(url), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`harness answered ${res.status}`);
  };
}

export type HarnessScan = (
  image: Buffer,
  mediaType: string,
  opts?: { hint?: string; mode?: "photo" | "split"; rows?: number; cols?: number; scanScale?: number; workDpi?: number },
) => Promise<SheetScanResult>;

/** The harness whole-photo read can take longer than a split; leave headroom for
 * the function to still answer a clean 503 instead of being killed mid-flight. */
const HARNESS_SCAN_TIMEOUT_MS = 55_000;

/** Calls the harness nfl-mcp scan_sheet tool. Throws on any transport failure. */

/** WP4: pair two locate_sheet replies deterministically (harness pair_sheets). */
export type PairReply = {
  front: "a" | "b" | null; layout_relation?: string; text_matches?: number;
  pairs: { front_index: number; back_index: number; front_turns_ccw: number; back_turns_ccw: number;
           front_orientation_source: string; flags: string[] }[];
  unpaired_front: number[]; unpaired_back: number[]; note?: string;
};

/** The harness's own words for an error: a plain string, or an object with a message. */
function harnessErrorText(err: unknown, fallback: string): string {
  if (typeof err === "string") return err.trim() || fallback;
  if (err && typeof err === "object") {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string" && m.trim()) return m.trim();
  }
  return fallback;
}

/** One JSON-RPC tool call to the harness; returns the tool's parsed JSON result. A transport failure,
 * a JSON-RPC envelope error (string or object) and result.isError all throw the harness's own text. */
export async function callHarnessTool(env: Env, f: typeof fetch, tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const url = env.HARNESS_SCAN_URL;
  const token = env.NFL_MCP_TOKEN;
  if (!url || !token) throw new Error("HARNESS_SCAN_URL or NFL_MCP_TOKEN is not set");
  const res = await f(harnessMcpUrl(url), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    signal: AbortSignal.timeout(HARNESS_SCAN_TIMEOUT_MS),
  });
  const j = await res.json().catch(() => null) as { result?: { content?: { text?: string }[]; isError?: boolean }; error?: unknown } | null;
  if (j?.error) throw new Error(harnessErrorText(j.error, `${tool} failed`));
  const text = j?.result?.content?.[0]?.text;
  if (j?.result?.isError === true) throw new Error(typeof text === "string" && text.trim() ? text.trim() : `${tool} failed`);
  if (!res.ok || !text) throw new Error(`${tool} failed: HTTP ${res.status}`);
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error(`${tool} returned unreadable JSON`); }
  if (!parsed || typeof parsed !== "object") throw new Error(`${tool} returned unreadable JSON`);
  return parsed as Record<string, unknown>;
}

export function harnessPairFromEnv(env: Env, f: typeof fetch = fetch) {
  return async (sheetA: unknown, sheetB: unknown): Promise<PairReply> => {
    const r = await callHarnessTool(env, f, "pair_sheets", { sheet_a: sheetA, sheet_b: sheetB });
    if (r.error) throw new Error(harnessErrorText(r.error, "pair_sheets failed"));
    return r as unknown as PairReply;
  };
}


/** WP6: read one card pair on the harness (back first, front with context). */
export function harnessReadPairFromEnv(env: Env, f: typeof fetch = fetch) {
  return async (frontB64: string, backB64: string) => {
    const r = await callHarnessTool(env, f, "read_pair", { front_b64: frontB64, back_b64: backB64 });
    // a reader failure on one card rides the reply ({ candidate: null, error }): the client shows it verbatim
    if (r.error && !("candidate" in r)) throw new Error(harnessErrorText(r.error, "read_pair failed"));
    return r as unknown as { candidate: Record<string, unknown> | null; error?: string; flags?: string[]; front_read?: Record<string, unknown> | null };
  };
}

/** S15 job flow: split_pair_start / split_pair_status / split_pair_collect. Each call is fast (55 s abort
 * like every harness call); the JOB holds the long work. */
export function harnessPairJobFromEnv(env: Env, f: typeof fetch = fetch) {
  const call = async (tool: string, args: Record<string, unknown>) => {
    const r = await callHarnessTool(env, f, tool, args);
    if (r.error) throw new Error(harnessErrorText(r.error, `${tool} failed`));
    return r;
  };
  return {
    startJob: async (aB64: string, bB64: string, workDpi?: number): Promise<{ job: string }> => {
      const r = await call("split_pair_start", { image_a_b64: aB64, image_b_b64: bB64, media_type: "image/jpeg", ...(workDpi ? { work_dpi: workDpi } : {}) });
      if (typeof r.job !== "string" || !r.job) throw new Error("split_pair_start returned no job id");
      return { job: r.job };
    },
    jobStatus: async (job: string): Promise<JobStatus> => (await call("split_pair_status", { job })) as unknown as JobStatus,
    collect: async (user: string, job: string, card: string, n: number): Promise<void> => { await call("split_pair_collect", { job, user, card, n }); },
  };
}

export function harnessScanFromEnv(env: Env, f: typeof fetch = fetch): HarnessScan {
  return async (image, mediaType, opts) => {
    const url = env.HARNESS_SCAN_URL;
    const token = env.NFL_MCP_TOKEN;
    if (!url || !token) throw new Error("HARNESS_SCAN_URL or NFL_MCP_TOKEN is not set");
    const body = {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "scan_sheet", arguments: {
        image_b64: image.toString("base64"),
        media_type: mediaType,
        ...(opts?.hint ? { hint: opts.hint } : {}),
        ...(opts?.mode ? { mode: opts.mode } : {}),
        ...(opts?.rows ? { rows: opts.rows } : {}),
        ...(opts?.cols ? { cols: opts.cols } : {}),
        ...(opts?.scanScale ? { scan_scale: opts.scanScale } : {}),
        ...(opts?.workDpi ? { work_dpi: opts.workDpi } : {}),
      } },
    };
    const res = await f(harnessMcpUrl(url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      cache: "no-store",
      // a clean 503 beats a function killed mid-flight (Hobby caps at 60 s)
      signal: AbortSignal.timeout(HARNESS_SCAN_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`harness answered ${res.status}`);
    const text = await res.text();
    const payload = text.trimStart().startsWith("{")
      ? text
      : text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "";
    const rpc = JSON.parse(payload);
    // an MCP error envelope carries the cause: read it, never parse it as JSON
    if (rpc?.error) throw new Error(String(rpc.error?.message ?? "the harness reported an error"));
    const isError = rpc?.result?.isError === true;
    const content = rpc?.result?.content?.[0]?.text
      ?? (typeof rpc?.result === "string" ? rpc.result : null);
    if (!content) throw new Error("the harness gave an unreadable answer");
    if (isError) throw new Error(content.trim());
    const inner = JSON.parse(content) as {
      provider?: string; model?: string; mode?: string; skipped?: number; note?: string;
      dpi?: number; width?: number; height?: number;
      batch_failure?: { crops?: number; cause?: string; retries?: number };
      cards?: Array<{ index: number; candidate?: unknown; error?: string; image_b64?: string; bbox?: number[];
                      box?: { cx: number; cy: number; w: number; h: number; angle: number; score: number }; words?: unknown; chars?: number[];
                      ocr_deep?: { turns: number; sure: boolean } | null; flags?: string[] }>;
    };
    // the harness speaks its own card shape ({ index, candidate }) - translate
    // to the app's { result: { candidate, provider, model } } here, at the seam
    const cards: SheetCard[] = (inner.cards ?? []).map((c): SheetCard => {
      const base = {
        index: c.index,
        ...(c.bbox ? { bbox: c.bbox as [number, number, number, number] } : {}),
        ...(c.image_b64 ? { image_b64: c.image_b64 } : {}),
        media_type: mediaType,
      };
      // WP3 geometry replies (mode "geometry"): the card carries the measured
      // box, not a reader candidate. It must ride through VERBATIM - dropping
      // the box turned every geometry card into an error row and the page's
      // pair_sheets path (which gates on cards[0].box) never fired again.
      if (c.box && !c.candidate) {
        return { ...base, box: c.box, geometry: true as const,
                 ...(c.words !== undefined ? { words: c.words } : {}),
                 ...(c.chars ? { chars: c.chars } : {}),
                 ...(c.ocr_deep !== undefined ? { ocr_deep: c.ocr_deep } : {}),
                 ...(c.flags ? { flags: c.flags } : {}) };
      }
      if (c.error || !c.candidate) {
        return { ...base, error: c.error ?? "the model did not return a readable answer for that card" };
      }
      const provider = (inner.provider ?? "cli") as ScanResult["provider"];
      return { ...base, result: { candidate: c.candidate as CardCandidate, provider, model: inner.model ?? "harness" } };
    });
    const note = batchFailureNote(inner.batch_failure, cards.length) ?? inner.note;
    return {
      sheet: true,
      cards,
      skipped: inner.skipped ?? 0,
      // the geometry bookkeeping pair_sheets needs (dpi + the work image shape)
      ...(inner.mode ? { mode: inner.mode } : {}),
      ...(inner.dpi ? { dpi: inner.dpi } : {}),
      ...(inner.width ? { width: inner.width } : {}),
      ...(inner.height ? { height: inner.height } : {}),
      ...(note ? { note } : {}),
    };
  };
}

/** A whole-batch reader failure (every crop dead in the CLI) gets one distinct message that
 * names the shared cause and the retry count, instead of N identical per-card lines. */
export function batchFailureNote(b: { crops?: number; cause?: string; retries?: number } | undefined, cardCount: number): string | undefined {
  if (!b || !b.cause) return undefined;
  const n = b.crops ?? cardCount;
  const r = b.retries ?? 0;
  return `The reader failed on all ${n} crop${n === 1 ? "" : "s"} of this photo with the same cause (retried ${r} time${r === 1 ? "" : "s"} per crop): ${b.cause}. The scan itself is fine; try again in a moment.`;
}

/** The correction report: never throws - training data must not fail the save. */
export async function handleFeedback(body: unknown, deps: Omit<ScanDeps, "getUser"> = {}): Promise<Response> {
  try {
    const o = (body && typeof body === "object" ? body : {}) as { original?: unknown; corrected?: unknown; hint?: unknown };
    if (!o.corrected || typeof o.corrected !== "object") return Response.json({ error: "Send corrected." }, { status: 400 });
    const env = deps.env ?? process.env;
    const fb = deps.harnessFeedback
      ?? (env.HARNESS_SCAN_URL && env.NFL_MCP_TOKEN ? harnessFeedbackFromEnv(env, deps.fetch ?? fetch) : null);
    if (!fb) return Response.json({ error: "Feedback is not configured." }, { status: 503 });
    await fb(o.original ?? {}, o.corrected, typeof o.hint === "string" ? o.hint : undefined);
    return Response.json({ ok: true });
  } catch (e) {
    console.error("scan feedback failed:", e);
    return Response.json({ ok: false }, { status: 202 }); // the save already succeeded
  }
}

/** The measured geometry of one located card (mode "geometry"): the reference's
 * box plus its OCR bookkeeping, consumed by the harness pair_sheets tool. */
export type GeometryBox = { cx: number; cy: number; w: number; h: number; angle: number; score: number };
export type GeometryExtras = {
  words?: unknown;
  chars?: number[];
  ocr_deep?: { turns: number; sure: boolean } | null;
  flags?: string[];
};
/** One detected card of a sheet: its crop (for the preview) and either a result, a measured
 * geometry box, or a plain-word error. */
export type SheetCard = {
  index: number;
  bbox?: [number, number, number, number];
  /** The band's crop; the whole-photo mode has none. */
  image_b64?: string;
  media_type: string;
} & ({ result: ScanResult } | { error: string; no_card?: true } | ({ box: GeometryBox; geometry: true } & GeometryExtras));
export type SheetScanResult = { sheet: true; cards: SheetCard[]; skipped: number; note?: string;
  /** mode "geometry" replies carry the work copy's dpi and pixel shape, which pair_sheets reads. */
  mode?: string; dpi?: number; width?: number; height?: number };
export type ScanReply = ScanResult | SheetScanResult | { error: string; unavailable?: true };

/** A grid dimension from the request: undefined when absent, null when present but not an integer 1..4. */
export function gridDim(v: unknown): number | undefined | null {
  if (v === undefined || v === null || v === "") return undefined;
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : null;
}

export const MAX_HINT_CHARS = 300;
export const MAX_SHEET_CROPS = 12;
export const MAX_SHEET_BYTES = 40 * 1024 * 1024;
const SHEET_SCAN_CONCURRENCY = 3;

// Per-user limit, in memory (per server instance: a cost guard, not a security boundary).
export const SCAN_LIMIT = 20;
export const SCAN_WINDOW_MS = 60_000;
const scanLimiter = createLimiter(SCAN_LIMIT, SCAN_WINDOW_MS);

const jobPollLimiter = createLimiter(60, SCAN_WINDOW_MS);

export const rateLimited = (userId: string, now: number): boolean => scanLimiter.limited(userId, now);

/** `readBody` is only called after sign-in and the rate limit pass, so an unauthenticated request never has its body consumed. */
export async function handleScan(
  authorization: string,
  readBody: () => Promise<ScanBody>,
  deps: ScanDeps,
): Promise<{ status: number; json: ScanReply }> {
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  const userId = token ? await deps.getUser(token) : null;
  if (!userId) return { status: 401, json: { error: "Not signed in." } };
  const nowMs = (deps.now ?? Date.now)();
  const tooMany = { status: 429, json: { error: `Too many scans: the limit is ${SCAN_LIMIT} per minute. Wait a moment and try again.` } };
  // job status polls (every 3 s while a job runs) would eat the scan budget: they have their own, wider window
  let body: ScanBody;
  try {
    body = await readBody();
  } catch (e) {
    if (e instanceof ScanError) return { status: e.status, json: { error: e.message } };
    throw e;
  }
  const polling = !!body && typeof body.job === "object" && body.job !== null && body.job.action === "status";
  if (polling ? jobPollLimiter.limited(userId, nowMs) : rateLimited(userId, nowMs)) return tooMany;
  // the harness contract caps the hint at 300 characters: cut it here, once, for every path below
  if (body && typeof body.hint === "string" && body.hint.length > MAX_HINT_CHARS) body.hint = body.hint.slice(0, MAX_HINT_CHARS);
  if (body && body.read_pair && typeof body.read_pair === "object") {
    const env = deps.env ?? process.env;
    const rp = deps.harnessReadPair
      ?? (env.HARNESS_SCAN_URL && env.NFL_MCP_TOKEN ? harnessReadPairFromEnv(env, deps.fetch ?? fetch) : null);
    if (!rp) return { status: 503, json: { error: "Reading needs the harness, which is not configured.", unavailable: true } };
    const fb = typeof body.read_pair.front_b64 === "string" ? body.read_pair.front_b64 : "";
    const bb = typeof body.read_pair.back_b64 === "string" ? body.read_pair.back_b64 : "";
    if (!fb || !bb) return { status: 400, json: { error: "read_pair needs front_b64 and back_b64." } };
    try {
      const out = await rp(fb, bb);
      return { status: 200, json: out as unknown as ScanReply };
    } catch (e) {
      return { status: 502, json: { error: `The pair read failed: ${e instanceof Error ? e.message : String(e)}` } };
    }
  }
  if (body && body.job && typeof body.job === "object") return handleJob(body.job, userId, deps);
  if (body && body.pair && typeof body.pair === "object") {
    // A pair body carries two locate_sheet replies: if a caller sends them with the
    // crop images still in, the body can exceed the ~4.5 MB request cap - the edge
    // would kill it with a bare non-JSON reply before this code ever runs, so this
    // guard only catches callers that slipped under the cap with a still-bloated body.
    if (JSON.stringify(body).length > 4_000_000) {
      return { status: 413, json: { error: "The pair request is too large: send the sheets without their crop images (slimSheetForPair)." } };
    }
    const env = deps.env ?? process.env;
    const pair = deps.harnessPair
      ?? (env.HARNESS_SCAN_URL && env.NFL_MCP_TOKEN ? harnessPairFromEnv(env, deps.fetch ?? fetch) : null);
    if (!pair) return { status: 503, json: { error: "Pairing needs the harness, which is not configured." , unavailable: true } };
    try {
      const out = await pair(body.pair.sheet_a, body.pair.sheet_b);
      return { status: 200, json: out as unknown as ScanReply };
    } catch (e) {
      return { status: 502, json: { error: `Pairing failed: ${e instanceof Error ? e.message : String(e)}` } };
    }
  }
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

/** S15 job flow: start / status / collect, each one fast harness call. */
async function handleJob(j: NonNullable<NonNullable<ScanBody>["job"]>, userId: string, deps: ScanDeps): Promise<{ status: number; json: ScanReply }> {
  const env = deps.env ?? process.env;
  const jobs = deps.harnessPairJob
    ?? (env.HARNESS_SCAN_URL && env.NFL_MCP_TOKEN ? harnessPairJobFromEnv(env, deps.fetch ?? fetch) : null);
  if (!jobs) return { status: 503, json: { error: "The measured engine needs the harness, which is not configured.", unavailable: true } };
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  try {
    if (j.action === "start") {
      if (!str(j.a_b64) || !str(j.b_b64)) return { status: 400, json: { error: "job start needs a_b64 and b_b64." } };
      const dpi = typeof j.work_dpi === "number" && j.work_dpi > 0 ? j.work_dpi : undefined;
      return { status: 200, json: (await jobs.startJob(str(j.a_b64), str(j.b_b64), dpi)) as unknown as ScanReply };
    }
    if (j.action === "status") {
      if (!str(j.job)) return { status: 400, json: { error: "job status needs a job id." } };
      return { status: 200, json: (await jobs.jobStatus(str(j.job))) as unknown as ScanReply };
    }
    if (j.action === "collect") {
      const n = Number(j.n);
      if (!str(j.job) || !/^[0-9a-fA-F-]{36}$/.test(str(j.card)) || !Number.isInteger(n) || n < 1) {
        return { status: 400, json: { error: "job collect needs job, card (an id) and n." } };
      }
      // the user is the signed-in caller, never a body field
      await jobs.collect(userId, str(j.job), str(j.card), n);
      return { status: 200, json: { ok: true } as unknown as ScanReply };
    }
    return { status: 400, json: { error: "Unknown job action." } };
  } catch (e) {
    return { status: 502, json: { error: `The measured engine failed: ${e instanceof Error ? e.message : String(e)}` } };
  }
}

/** Sheet mode: split, then scan each crop through the single-card path. Still no database writes. */
export async function handleSheet(body: NonNullable<ScanBody>, deps: ScanDeps): Promise<{ status: number; json: ScanReply }> {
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
    // The crop service on this server is missing (Vercel: no Python/OpenCV) and the
    // harness scan is configured: run the sheet there (S15d - the real crop cascade
    // plus the free CLI provider). A failed or timed-out split stays a hard error:
    // a wedged split must not silently spend a model call on a whole sheet.
    if (split.reason === "unavailable") {
      // production has no deps.env: the real variables live in process.env
      const env = deps.env ?? process.env;
      const harness = deps.harnessScan
        ?? (env.HARNESS_SCAN_URL && env.NFL_MCP_TOKEN
          ? harnessScanFromEnv(env, deps.fetch ?? fetch)
          : null);
      if (harness) {
        try {
          // mode auto (the harness default): Jev counts and locates the cards,
          // OpenCV crops each one upright, the band readers read the crops -
          // per-card images come back for the review rows
          const wdpi = Number(body.work_dpi);
          const out = await harness(Buffer.from(b64, "base64"), mediaType, {
            hint: typeof body.hint === "string" ? body.hint : undefined,
            ...(wdpi >= 150 && wdpi <= 2400 ? { workDpi: wdpi } : {}),
          });
          return { status: 200, json: out };
        } catch (e) {
          // harness unreachable: the cause is named, WITHOUT the unavailable flag -
          // the client must not answer a harness outage by scanning the whole
          // sheet as one card; only the not-configured case keeps that fallback
          console.error("harness scan failed:", e);
          return { status: 502, json: { error: `The harness reader failed: ${e instanceof Error ? e.message : String(e)}` } };
        }
      }
      return { status: 503, json: { error: split.message, unavailable: true } };
    }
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
        // the worker only runs the split path's bands, which always carry a crop
        cards[slot] = { ...base, result: await scan({ imageB64: base.image_b64!, mediaType: base.media_type, hint: typeof body.hint === "string" ? body.hint : undefined }, deps.env ?? process.env, deps.fetch ?? fetch) };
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

/** The biggest request body worth reading: a sheet at the cap, base64-inflated for JSON, plus a little for the envelope. */
export const MAX_BODY_BYTES = Math.ceil((MAX_SHEET_BYTES * 4) / 3) + 64 * 1024;

/** Reads a request body up to `limit` bytes, counting as it streams: a body that is too big (or lies about its
 * Content-Length) is cut off with a 413 instead of being buffered whole. */
export async function readCapped(req: Request, limit = MAX_BODY_BYTES): Promise<Uint8Array> {
  const tooBig = () => new ScanError("That upload is too large. Shrink the photo and try again.", 413);
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) throw tooBig();
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw tooBig();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Reads the JSON or multipart body of a scan request. Throws ScanError(413) past the size caps. */
export async function readScanBody(req: Request): Promise<ScanBody> {
  const type = req.headers.get("content-type") ?? "";
  const bytes = await readCapped(req);
  if (type.startsWith("multipart/form-data")) {
    const form = await new Response(new Blob([bytes as BlobPart]), { headers: { "content-type": type } }).formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return null;
    // the size is known before the bytes are copied into a base64 string (that copy is what spiked memory)
    if (file.size > MAX_SHEET_BYTES) throw new ScanError("That sheet photo is over 40 MB. Shrink it and try again.", 413);
    return { image_b64: Buffer.from(await file.arrayBuffer()).toString("base64"), media_type: file.type, hint: String(form?.get("hint") ?? ""), rows: form?.get("rows") ?? undefined, cols: form?.get("cols") ?? undefined, sheet: form?.get("sheet") ?? undefined, scan_scale: form?.get("scan_scale") ?? undefined };
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

/** The whole route, with the Supabase client injected. The client is used for auth.getUser and nothing else. */
export function scanRequest(req: Request, db: { auth: { getUser: (token: string) => Promise<{ data: { user: { id: string } | null } }> } }, deps: Omit<ScanDeps, "getUser"> = {}) {
  return handleScan(req.headers.get("authorization") ?? "", () => readScanBody(req), {
    ...deps,
    getUser: async (token) => (await db.auth.getUser(token)).data.user?.id ?? null,
  });
}
