// eBay comps (last-3 asking prices) for one card, cached in ebay_comps_cache.
// Vercel cannot reach the football/cc MCP (it lives on the harness), so this route is cache-first:
//   1. fresh cache row (< 24 h)          -> return it, no query
//   2. stale/missing and CC_MCP_URL set  -> call the MCP's ebay_search, cache, return
//   3. stale/missing and no MCP reachable -> return whatever is cached (maybe nothing) with status "unavailable"
// The caller's own Supabase token is used, so row-level security applies; no service key.
import { createClient } from "@supabase/supabase-js";
import { COMPS_TTL_MS, compsQuery, isFresh, normalizeComps, type Comp } from "@/lib/values";
import { convertCompsToEur, eurUsdRate, type FxRate } from "@/lib/fx";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;

type Body = { status: "cached" | "fetched" | "unavailable"; comps: Comp[]; fetched_at: string | null; query: string | null; error?: string };
const json = (b: Body | { error: string }, status = 200) => Response.json(b, { status });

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
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Sign in first." }, 401);
  const { id } = await ctx.params;
  const refresh = new URL(req.url).searchParams.get("refresh") === "1";

  const db = createClient(url, key, { global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: card, error } = await db.from("cards").select("year, brand, set_name, subset, player_names, card_number, parallel, serial_to").eq("id", id).maybeSingle();
  if (error) return json({ error: error.message }, 400);
  if (!card) return json({ error: "Card not found." }, 404);
  const query = compsQuery(card);

  const { data: cached } = await db.from("ebay_comps_cache").select("query, comps, fetched_at").eq("card_id", id).maybeSingle();
  const cachedBody = (status: Body["status"], error?: string): Body => ({
    status, comps: normalizeComps(cached?.comps), fetched_at: cached?.fetched_at ?? null, query: cached?.query ?? query, error,
  });
  if (cached && cached.query === query && isFresh(cached.fetched_at, Date.now(), COMPS_TTL_MS) && !refresh) return json(cachedBody("cached"));

  try {
    let comps = await searchViaMcp(query);
    // owner ruling: comps are recorded and shown in EUR - convert the USD asks here
    const rate = await eurUsdRate().catch(() => null as unknown as FxRate);
    if (!rate?.rate) throw new Error("the euro/dollar reference rate is unavailable right now");
    comps = convertCompsToEur(comps, rate.rate);
    const fetched_at = new Date().toISOString();
    const { error: upErr } = await db.from("ebay_comps_cache").upsert({ card_id: id, query, comps, fetched_at });
    if (upErr) return json({ error: upErr.message }, 400);
    return json({ status: "fetched", comps, fetched_at, query });
  } catch (e) {
    return json(cachedBody("unavailable", e instanceof Error ? e.message : String(e)));
  }
}
