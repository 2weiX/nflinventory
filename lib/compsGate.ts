// Gate in front of the comps MCP call. The football MCP allows 20 requests a minute per token, shared by every
// user of this deployment; ?refresh=1 skips the 24 h cache, so without a gate one signed-in user can burn the lot.
// The counters live in Supabase (mcp_gate_take), so every Vercel instance draws on the same budget; if the database
// cannot be reached an instance falls back to its own in-memory count. A cost guard, not a security boundary.

import { adminClient } from "./ebayServer.ts";
import { createLimiter, createSharedLimiter, type AsyncLimiter } from "./rateLimit.ts";
import { COMPS_TTL_MS, compsQuery, isFresh, normalizeComps, type Comp } from "./values.ts";
import { convertCompsToEur, type FxRate } from "./fx.ts";

export const REFRESH_COOLDOWN_MS = 60_000;
export const COMPS_USER_LIMIT = 5; // MCP calls per user per minute
export const COMPS_SHARED_LIMIT = 12; // all users together: leaves headroom under the MCP's 20/min for the other tools
export const COMPS_WINDOW_MS = 60_000;

export type GateVerdict = "go" | "cooldown" | "user_limited" | "shared_limited";

export function createCompsGate(limits: { user?: AsyncLimiter; shared?: AsyncLimiter } = {}) {
  const user = limits.user ?? createLimiter(COMPS_USER_LIMIT, COMPS_WINDOW_MS);
  const shared = limits.shared ?? createLimiter(COMPS_SHARED_LIMIT, COMPS_WINDOW_MS);
  return {
    /** `cachedAt`: when this card's comps were last fetched for the same query (null = never). */
    async check(userId: string, opts: { refresh: boolean; cachedAt: string | null }, now: number): Promise<GateVerdict> {
      const t = opts.cachedAt ? Date.parse(opts.cachedAt) : NaN;
      // a refresh of comps fetched a moment ago answers from the cache: double clicks cost nothing
      if (opts.refresh && Number.isFinite(t) && now >= t && now - t < REFRESH_COOLDOWN_MS) return "cooldown";
      if (await user.limited(`comps:user:${userId}`, now)) return "user_limited";
      if (await shared.limited("comps:all", now)) return "shared_limited";
      return "go";
    },
  };
}

/** Takes one hit from the shared store: true = over the limit, null = no store configured (use the local count). */
async function takeShared(key: string, limit: number, windowMs: number): Promise<boolean | null> {
  const db = adminClient();
  if (!db) return null;
  const { data, error } = await db.rpc("mcp_gate_take", { p_key: key, p_limit: limit, p_window_seconds: Math.ceil(windowMs / 1000) });
  if (error) throw new Error(error.message);
  return data === true;
}

/** The gate for every route that calls the MCP's ebay_search (comps, price), counted across all server instances. */
export let mcpGate = createCompsGate({
  user: createSharedLimiter(takeShared, COMPS_USER_LIMIT, COMPS_WINDOW_MS),
  shared: createSharedLimiter(takeShared, COMPS_SHARED_LIMIT, COMPS_WINDOW_MS),
});

/** Test hook: fresh counters (the tests fire many requests and the limits are per minute). */
export function resetCompsGate() {
  mcpGate = createCompsGate();
}

export type CompsAction = "cached" | "fetch" | "unavailable";

/** The comps route's decision, as one pure step: serve the cache, call the MCP, or report the gate's refusal. */
export async function decideComps(
  gate: ReturnType<typeof createCompsGate>,
  userId: string,
  c: { refresh: boolean; query: string; cached: { query: string; fetched_at: string } | null; fresh: boolean },
  now: number,
): Promise<{ action: CompsAction; verdict?: GateVerdict }> {
  if (c.cached && c.cached.query === c.query && c.fresh && !c.refresh) return { action: "cached" };
  const verdict = await gate.check(userId, { refresh: c.refresh, cachedAt: c.cached && c.cached.query === c.query ? c.cached.fetched_at : null }, now);
  if (verdict === "cooldown") return { action: "cached", verdict };
  if (verdict !== "go") return { action: "unavailable", verdict };
  return { action: "fetch", verdict };
}

type CardRow = Parameters<typeof compsQuery>[0];
type CacheRow = { query: string; comps: unknown; fetched_at: string };
type DbLike = { from: (t: string) => any };

export type CompsDeps = {
  /** Resolves a Supabase access token to a user id, or null. */
  getUser: (token: string) => Promise<string | null>;
  /** The caller's own client (RLS applies). */
  dbFor: (token: string) => DbLike;
  searchMcp: (query: string) => Promise<Comp[]>;
  fxRate: () => Promise<FxRate | null>;
  gate?: ReturnType<typeof createCompsGate>;
  now?: () => number;
};

type CompsBody = { status: "cached" | "fetched" | "unavailable"; comps: Comp[]; fetched_at: string | null; query: string | null; error?: string };
const reply = (b: CompsBody | { error: string }, status = 200) => Response.json(b, { status });

/** POST /api/cards/[id]/comps, cache-first; the route file only wires in the real Supabase, MCP and FX rate. */
export async function handleComps(req: Request, id: string, deps: CompsDeps): Promise<Response> {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  const userId = token ? await deps.getUser(token) : null;
  if (!token || !userId) return reply({ error: "Sign in first." }, 401);
  const now = deps.now ?? Date.now;
  const refresh = new URL(req.url).searchParams.get("refresh") === "1";

  const db = deps.dbFor(token);
  const { data: card, error } = await db.from("cards").select("year, brand, set_name, subset, player_names, card_number, parallel, serial_to").eq("id", id).maybeSingle();
  if (error) return reply({ error: error.message }, 400);
  if (!card) return reply({ error: "Card not found." }, 404);
  const query = compsQuery(card as CardRow);

  const { data: cachedRow } = await db.from("ebay_comps_cache").select("query, comps, fetched_at").eq("card_id", id).maybeSingle();
  const cached = (cachedRow ?? null) as CacheRow | null;
  const cachedBody = (status: CompsBody["status"], error?: string): CompsBody => ({
    status, comps: normalizeComps(cached?.comps), fetched_at: cached?.fetched_at ?? null, query: cached?.query ?? query, error,
  });
  // The MCP's 20/min cap is shared by every user: a refresh right after a fetch is answered from the cache, and
  // each user (and all users together) get a smaller budget than the cap.
  const { action, verdict } = await decideComps(deps.gate ?? mcpGate, userId, {
    refresh, query, cached, fresh: !!cached && isFresh(cached.fetched_at, now(), COMPS_TTL_MS),
  }, now());
  if (action === "cached") return reply(cachedBody("cached"));
  if (action === "unavailable") { // 200 like every other 'unavailable': the page keeps showing the cached comps
    return reply(cachedBody("unavailable", verdict === "user_limited"
      ? "You are refreshing prices too fast. Wait a minute and try again."
      : "Price lookups are busy right now. Try again in a minute."));
  }

  try {
    let comps = await deps.searchMcp(query);
    // owner ruling: comps are recorded and shown in EUR - convert the USD asks here
    const rate = await deps.fxRate().catch(() => null);
    if (!rate?.rate) throw new Error("the euro/dollar reference rate is unavailable right now");
    comps = convertCompsToEur(comps, rate.rate);
    const fetched_at = new Date(now()).toISOString();
    // A zero-hit answer is usually transient (an eBay index hiccup) - never cache it:
    // an empty cache row would read as "no active listings" for the whole 24 h TTL (claim C016).
    if (comps.length > 0) {
      const { error: upErr } = await db.from("ebay_comps_cache").upsert({ card_id: id, query, comps, fetched_at });
      if (upErr) return reply({ error: upErr.message }, 400);
    }
    return reply({ status: "fetched", comps, fetched_at, query });
  } catch (e) {
    return reply(cachedBody("unavailable", e instanceof Error ? e.message : String(e)));
  }
}
