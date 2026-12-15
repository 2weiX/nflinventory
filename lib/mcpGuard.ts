// Limits for the MCP endpoint (S7 minors): batch size, body size and a per-user request rate.
// In memory, per server instance: a cost and abuse guard, not a security boundary (auth is Supabase's job).

export const MAX_BATCH = 20;
export const MAX_BODY_BYTES = 256 * 1024;
export const RATE_LIMIT = 120;
export const RATE_WINDOW_MS = 60_000;

const hits = new Map<string, number[]>();

/** True when this user already made RATE_LIMIT requests in the last minute. Counts the request when it returns false. */
export function mcpRateLimited(userId: string, now: number): boolean {
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (recent.length >= RATE_LIMIT) {
    hits.set(userId, recent);
    return true;
  }
  recent.push(now);
  hits.set(userId, recent);
  if (hits.size > 1000) for (const [k, v] of hits) if (v.every((t) => now - t >= RATE_WINDOW_MS)) hits.delete(k);
  return false;
}

export const resetMcpRateLimit = () => hits.clear();

/** The request body as text, or null when it is bigger than the cap (checked on the header and on the real bytes). */
export async function readCappedText(req: Request, max = MAX_BODY_BYTES): Promise<string | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
