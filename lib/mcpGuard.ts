// Request guards for the MCP endpoint (S7): Origin check (the MCP spec's DNS-rebinding note), body cap,
// JSON-RPC batch limit and a per-user rate limit. Pure functions so they are testable without a server.

export const MAX_BODY_BYTES = 256 * 1024;
/** scan_card carries a photo (<= 5 MB, base64 inflates by a third), so that one call may be larger. */
export const MAX_SCAN_BODY_BYTES = 8 * 1024 * 1024;
export const MAX_BATCH = 20;
export const RATE_LIMIT = 120; // requests per user per window
export const RATE_WINDOW_MS = 60_000;

/**
 * Requests without an Origin header (CLI and server-side connectors) pass. A browser request must come from
 * the app's own origin or one listed in `extra` (comma separated, e.g. MCP_ALLOWED_ORIGINS).
 */
export function originAllowed(origin: string | null, requestUrl: string, extra = ""): boolean {
  if (!origin) return true;
  let own: string;
  try {
    own = new URL(requestUrl).origin;
  } catch {
    return false;
  }
  const allowed = [own, ...extra.split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean)];
  return allowed.includes(origin.replace(/\/$/, ""));
}

/** A fixed-window counter per key. `now` is injectable for tests. */
export function makeRateLimiter(limit = RATE_LIMIT, windowMs = RATE_WINDOW_MS) {
  const hits = new Map<string, { start: number; n: number }>();
  return (key: string, now = Date.now()): boolean => {
    if (hits.size > 5000) for (const [k, v] of hits) if (now - v.start >= windowMs) hits.delete(k);
    const h = hits.get(key);
    if (!h || now - h.start >= windowMs) {
      hits.set(key, { start: now, n: 1 });
      return true;
    }
    h.n += 1;
    return h.n <= limit;
  };
}

/** A batch over the limit is refused outright; silently truncating it left clients waiting for replies that never came. */
export const batchTooLarge = (n: number) => n > MAX_BATCH;

/** True for exactly one JSON-RPC tools/call of scan_card: the only request allowed past MAX_BODY_BYTES. */
export function isScanCall(msg: unknown): boolean {
  if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return false;
  const m = msg as { method?: unknown; params?: { name?: unknown } };
  return m.method === "tools/call" && m.params?.name === "scan_card";
}

/**
 * Reads a request body as text but stops at `max` BYTES (not string length: a multi-byte UTF-8 body is
 * longer in bytes than in characters, and a chunked body has no trustworthy Content-Length). Returns null
 * when the body is over the cap, else the text and its byte length; the stream is cancelled so the rest is never buffered.
 */
export async function readTextCapped(body: ReadableStream<Uint8Array> | null, max = MAX_BODY_BYTES): Promise<{ text: string; bytes: number } | null> {
  if (!body) return { text: "", bytes: 0 };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return { text: new TextDecoder().decode(all), bytes: total };
}
