// Remote MCP server for the inventory (S7), Streamable HTTP, stateless.
// Auth: a Supabase access token as Bearer. The tools run with that token on the publishable key, so
// row-level security scopes every query to the signed-in user. No service-role key is used here.

import { createClient } from "@supabase/supabase-js";
import { handleMessage } from "@/lib/mcpServer";
import { MAX_BATCH, MAX_BODY_BYTES, MAX_SCAN_BODY_BYTES, batchTooLarge, isScanCall, makeRateLimiter, originAllowed, readTextCapped } from "@/lib/mcpGuard";

export const dynamic = "force-dynamic";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

function unauthorized(req: Request, detail?: string) {
  const metadata = `${new URL(req.url).origin}/.well-known/oauth-protected-resource`;
  return new Response(JSON.stringify({ error: "unauthorized", ...(detail ? { error_description: detail } : {}) }), {
    status: 401,
    headers: {
      "content-type": "application/json",
      "WWW-Authenticate": `Bearer resource_metadata="${metadata}"${detail ? `, error="invalid_token"` : ""}`,
    },
  });
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const allow = makeRateLimiter();
const tooLarge = () => json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }, 413);

export async function POST(req: Request) {
  if (!url || !key) return json({ error: "server is not configured" }, 500);
  if (!originAllowed(req.headers.get("origin"), req.url, process.env.MCP_ALLOWED_ORIGINS)) return json({ error: "origin not allowed" }, 403);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_SCAN_BODY_BYTES) return tooLarge();
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return unauthorized(req);

  const db = createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) return unauthorized(req, "The access token is invalid or expired");
  if (!allow(data.user.id)) return new Response(JSON.stringify({ error: "rate limited" }), { status: 429, headers: { "content-type": "application/json", "retry-after": "60" } });

  let body: unknown;
  try {
    const raw = await readTextCapped(req.body, MAX_SCAN_BODY_BYTES);
    if (raw === null) return tooLarge();
    body = JSON.parse(raw.text);
    if (raw.bytes > MAX_BODY_BYTES && !isScanCall(body)) return tooLarge(); // only a scan_card photo may be big
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }

  if (Array.isArray(body)) {
    if (!body.length) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Empty batch" } }, 400);
    if (batchTooLarge(body.length)) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `Batch too large (max ${MAX_BATCH})` } }, 400);
    const replies = (await Promise.all(body.map((m) => handleMessage(m, db)))).filter((r) => r !== null);
    return replies.length ? json(replies) : new Response(null, { status: 202 });
  }
  const reply = await handleMessage(body, db);
  return reply ? json(reply) : new Response(null, { status: 202 });
}

// No server-initiated stream and no sessions: tell clients so, as the spec allows.
const notAllowed = () => new Response(null, { status: 405, headers: { Allow: "POST" } });
export const GET = notAllowed;
export const DELETE = notAllowed;
