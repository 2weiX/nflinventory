// eBay comps (last-3 asking prices) for one card, cached in ebay_comps_cache.
// Vercel cannot reach the football/cc MCP (it lives on the harness), so this route is cache-first:
//   1. fresh cache row (< 24 h)          -> return it, no query
//   2. stale/missing and CC_MCP_URL set  -> call the MCP's ebay_search, cache, return
//   3. stale/missing and no MCP reachable -> return whatever is cached (maybe nothing) with status "unavailable"
// The caller's own Supabase token is used, so row-level security applies; no service key.
import { createClient } from "@supabase/supabase-js";
import { handleComps } from "@/lib/compsGate";
import { userFromToken } from "@/lib/ebayServer";
import { normalizeComps, type Comp } from "@/lib/values";
import { eurUsdRate } from "@/lib/fx";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;

async function searchViaMcp(query: string): Promise<Comp[]> {
  const mcp = process.env.CC_MCP_URL;
  if (!mcp) throw new Error("CC_MCP_URL is not set");
  const res = await fetch(mcp, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(process.env.CC_MCP_TOKEN ? { authorization: `Bearer ${process.env.CC_MCP_TOKEN}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ebay_search", arguments: { query, limit: 3 } } }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`MCP answered ${res.status}`);
  const text = await res.text();
  // Plain JSON or a single SSE "data:" frame.
  const payload = text.trimStart().startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "";
  const rpc = JSON.parse(payload);
  const content = rpc?.result?.structuredContent ?? JSON.parse(rpc?.result?.content?.[0]?.text ?? "null");
  return normalizeComps(Array.isArray(content) ? content : content?.items ?? content?.results);
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return handleComps(req, id, {
    getUser: async (token) => (await userFromToken(token))?.userId ?? null,
    dbFor: (token) => createClient(url, key, { global: { headers: { Authorization: `Bearer ${token}` } } }),
    searchMcp: searchViaMcp,
    fxRate: () => eurUsdRate().catch(() => null),
  });
}
