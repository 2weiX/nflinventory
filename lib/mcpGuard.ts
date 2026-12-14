// Request guards for the MCP endpoint (S7): Origin check (the MCP spec's DNS-rebinding note), body cap,
// JSON-RPC batch limit and a per-user rate limit. Pure functions so they are testable without a server.

export const MAX_BODY_BYTES = 256 * 1024;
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
