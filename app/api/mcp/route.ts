// Remote MCP server for the inventory (S7), Streamable HTTP, stateless.
// Auth: a Supabase access token as Bearer. The tools run with that token on the publishable key, so
// row-level security scopes every query to the signed-in user. No service-role key is used here.

import { createClient } from "@supabase/supabase-js";
import { handleMessage } from "@/lib/mcpServer";
import { MAX_BATCH, mcpRateLimited, readCappedText, MAX_BODY_BYTES, RATE_LIMIT } from "@/lib/mcpGuard";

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

export async function POST(req: Request) {
  // A browser always sends Origin on a cross-site POST; curl and server-to-server clients send none.
  const origin = req.headers.get("origin");
  if (origin !== null && origin !== new URL(req.url).origin) return json({ error: "forbidden", error_description: "Cross-origin requests are not allowed" }, 403);
  if (!url || !key) return json({ error: "server is not configured" }, 500);
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return unauthorized(req);

  const db = createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) return unauthorized(req, "The access token is invalid or expired");

  // After sign-in, so an unauthenticated caller never has its body read.
  if (mcpRateLimited(data.user.id, Date.now())) {
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: `Too many requests: the limit is ${RATE_LIMIT} per minute` } }), {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "60" },
    });
  }
  const text = await readCappedText(req);
  if (text === null) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `Request body is over ${MAX_BODY_BYTES / 1024} KB` } }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }

  if (Array.isArray(body)) {
    if (!body.length) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Empty batch" } }, 400);
    // Never truncate: a client waiting for 21 replies would hang on 20.
    if (body.length > MAX_BATCH) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `Batch too large: at most ${MAX_BATCH} messages` } }, 400);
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
