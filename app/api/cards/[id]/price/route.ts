// POST /api/cards/[id]/price: the card page's "Update price" button.
// OWNER RULING (14 Dec 2026): card prices are MARKET DATA, exposed to any user of
// the app exactly like to the coworker and the telegram bot. So this route never
// touches the single-user harness DB session: the asking prices come from the
// cc-mcp eBay search on the application credential (any user), and the write into
// cards/card_values rides the signed-in user's own RLS session. The harness
// comps_refresh stays for the cowork/bulk path and keeps its C010 bulk rule.
import { convertCompsToEur, eurUsdRate, type FxRate } from "@/lib/fx";
import { mcpGate } from "@/lib/compsGate";
import { json, userFromRequest } from "@/lib/ebayServer";
import { compsQueryTiers, normalizeComps, type Comp } from "@/lib/values";

export const dynamic = "force-dynamic";
export const maxDuration = 120; // up to three search tiers, one search page each

type Reply = {
  ok: true;
  comp_cents: number | null;
  estimate_cents: number | null;
  estimate_set: boolean;
  n: number;
  tier: "exact" | "set" | "player";
  query: string;
  rate: number;
  rate_date: string;
  note: string;
};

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
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ebay_search", arguments: { query, limit: 20 } } }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`MCP answered ${res.status}`);
  const text = await res.text();
  const payload = text.trimStart().startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "";
  const rpc = JSON.parse(payload);
  const content = rpc?.result?.structuredContent ?? JSON.parse(rpc?.result?.content?.[0]?.text ?? "null");
  return normalizeComps(Array.isArray(content) ? content : content?.items ?? content?.results);
}

const median = (xs: number[]) => {
  const s = xs.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await userFromRequest(_req);
  if (!user) return json({ error: "Sign in first." }, 401);
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "card_id must be a card uuid." }, 400);

  const { data: card, error: cardErr } = await user.db
    .from("cards").select("year, brand, set_name, subset, player_names, card_number, parallel, serial_to, comp_cents, estimate_cents").eq("id", id).maybeSingle();
  if (cardErr) return json({ error: cardErr.message }, 400);
  if (!card) return json({ error: "Card not found." }, 404);

  const rate: FxRate = await eurUsdRate().catch(() => null as unknown as FxRate);
  if (!rate?.rate) return json({ error: "The euro/dollar reference rate is unavailable right now - try again in a moment." }, 503);

  let tier: "exact" | "set" | "player" | null = null;
  let matchedQuery = "";
  let comps: Comp[] = [];
  for (const t of compsQueryTiers(card)) {
    // each tier is one ebay_search call against the MCP's shared 20/min cap
    if (await mcpGate.check(user.userId, { refresh: false, cachedAt: null }, Date.now()) !== "go") {
      return json({ error: "Price lookups are busy right now. Try again in a minute." }, 429);
    }
    let found: Comp[];
    try {
      found = await searchViaMcp(t.query);
    } catch (e) {
      return json({ error: `The eBay search is not reachable right now: ${e instanceof Error ? e.message : String(e)}` }, 502);
    }
    if (found.length) {
      tier = t.tier;
      matchedQuery = t.query;
      comps = found;
      break;
    }
  }
  if (!tier) {
    const last = compsQueryTiers(card).at(-1)?.query ?? "";
    return json({ error: `eBay returned no asking prices, not even for the relaxed searches (tried down to "${last}").` }, 404);
  }

  // the bookkeeping currency is euro: convert the fetched asks before anything is stored or shown
  comps = convertCompsToEur(comps, rate.rate);
  const cents = median(comps.map((c) => c.price_cents));

  const exact = tier === "exact";
  const patch: Record<string, number> = {};
  if (exact) patch.comp_cents = cents;
  // a relaxed match is by definition an estimate for the card, never its comp
  const estimateSet = exact ? card.estimate_cents === null || card.estimate_cents === undefined : true;
  if (estimateSet) patch.estimate_cents = cents;
  const upd = await user.db.from("cards").update(patch).eq("id", id);
  if (upd.error) return json({ error: upd.error.message }, 400);
  // the history row is best-effort: the price write must not fail on it
  const source = exact ? "comps" : `comps-${tier}`;
  await user.db.from("card_values").insert({ card_id: id, value_cents: cents, source });
  // cache the fetched comps so the research page shows the same numbers
  await user.db.from("ebay_comps_cache").upsert(
    { card_id: id, query: matchedQuery, comps, fetched_at: new Date().toISOString() },
    { onConflict: "card_id" },
  );
  const what = exact
    ? `comp set to ${(cents / 100).toFixed(2)} EUR from ${comps.length} asking price${comps.length === 1 ? "" : "s"} of the exact card`
    : `estimate set to ${(cents / 100).toFixed(2)} EUR from ${comps.length} asking price${comps.length === 1 ? "" : "s"} of the ${tier === "set" ? "set (right card, any parallel/number)" : "player + year"} - not a comp for the exact card`;
  return json({
    ok: true,
    comp_cents: patch.comp_cents ?? null,
    estimate_cents: patch.estimate_cents ?? null,
    estimate_set: estimateSet,
    n: comps.length,
    tier,
    query: matchedQuery,
    rate: rate.rate,
    rate_date: rate.date,
    note: `${what}. Rate ${rate.rate} (${rate.date}, ${rate.source}).`,
  } satisfies Reply);
}
