// S19 server side of the pricing panel: the cc-mcp calls (eBay search, pc) and the ask ladder, shared by the
// /pricing (read) and /price (write) routes. Every MCP call draws on the shared mcpGate (20/min cap).

import type { SupabaseClient } from "@supabase/supabase-js";
import { mcpGate } from "./compsGate.ts";
import { convertCompsToEur, type FxRate } from "./fx.ts";
import { ccPanel, median, parsePcReply, pickPcVariant, type PcRow, type Tier } from "./pricePanel.ts";
import { COMPS_TTL_MS, compsQueryTiers, isFresh, normalizeComps, type Comp } from "./values.ts";

export type CardForPrice = {
  year: number | null; brand: string | null; set_name: string | null; subset: string | null; player_names: string;
  card_number: string; parallel: string | null; serial_to: number | null; comp_cents: number | null; estimate_cents: number | null;
};

/** One tools/call against the cc-mcp (plain JSON or a single SSE frame); returns the structured content and the reply text. */
export async function callCcRaw(name: string, args: Record<string, unknown>): Promise<{ structured: unknown; text: string }> {
  const mcp = process.env.CC_MCP_URL;
  if (!mcp) throw new Error("CC_MCP_URL is not set");
  const res = await fetch(mcp, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(process.env.CC_MCP_TOKEN ? { authorization: `Bearer ${process.env.CC_MCP_TOKEN}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    cache: "no-store",
    signal: AbortSignal.timeout(30_000), // the pc call answers in ~1-11 s through the funnel; 15 s cut live runs off
  });
  if (!res.ok) throw new Error(`MCP answered ${res.status}`);
  const text = await res.text();
  const payload = text.trimStart().startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "";
  const rpc = JSON.parse(payload);
  const content = rpc?.result?.content;
  const reply = Array.isArray(content) ? content.map((c: { text?: unknown }) => (typeof c?.text === "string" ? c.text : "")).join("\n") : "";
  return { structured: rpc?.result?.structuredContent, text: reply };
}

/** One tools/call against the cc-mcp; returns the tool's structured content (else its text reply parsed as JSON). */
export async function callCc(name: string, args: Record<string, unknown>): Promise<unknown> {
  const { structured, text } = await callCcRaw(name, args);
  return structured ?? JSON.parse(text || "null");
}

export type Asks = { tier: Tier; query: string; comps: Comp[]; median_cents: number; fetched_at: string | null };
export type AsksResult = { asks: Asks | null; error?: string; busy?: boolean };

/**
 * The cheapest live asks for the card in EUR, walking the ladder exact -> set -> player. A fresh cache row
 * (24 h, query = one of the tiers) answers without an MCP call. `fresh: true` skips the cache (a write wants
 * the current numbers).
 */
export async function loadAsks(
  db: SupabaseClient, userId: string, cardId: string, card: CardForPrice, rate: FxRate, opts: { fresh?: boolean } = {},
): Promise<AsksResult> {
  const tiers = compsQueryTiers(card);
  if (!opts.fresh) {
    const { data } = await db.from("ebay_comps_cache").select("query, comps, fetched_at").eq("card_id", cardId).maybeSingle();
    const row = data as { query: string; comps: unknown; fetched_at: string } | null;
    const t = row && tiers.find((x) => x.query === row.query);
    const comps = row ? normalizeComps(row.comps) : [];
    if (row && t && comps.length && isFresh(row.fetched_at, Date.now(), COMPS_TTL_MS)) {
      return { asks: { tier: t.tier, query: row.query, comps, median_cents: median(comps.map((c) => c.price_cents)), fetched_at: row.fetched_at } };
    }
  }
  for (const t of tiers) {
    if (await mcpGate.check(userId, { refresh: false, cachedAt: null }, Date.now()) !== "go") {
      return { asks: null, busy: true, error: "Price lookups are busy right now. Try again in a minute." };
    }
    let found: Comp[];
    try {
      const c = await callCc("ebay_search", { query: t.query, limit: 20 }) as { items?: unknown; results?: unknown } | unknown[] | null;
      found = normalizeComps(Array.isArray(c) ? c : c?.items ?? c?.results);
    } catch (e) {
      return { asks: null, error: `The eBay search is not reachable right now: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (found.length) {
      const comps = convertCompsToEur(found, rate.rate);
      const fetched_at = new Date().toISOString();
      await db.from("ebay_comps_cache").upsert({ card_id: cardId, query: t.query, comps, fetched_at }, { onConflict: "card_id" });
      return { asks: { tier: t.tier, query: t.query, comps, median_cents: median(comps.map((c) => c.price_cents)), fetched_at } };
    }
  }
  return { asks: null };
}

/** The cc side (two estimates + PSA 10) for the card's variant, in EUR; `error` when the pc lookup itself failed. */
export async function loadCc(userId: string, card: CardForPrice, rate: FxRate) {
  if (await mcpGate.check(userId, { refresh: false, cachedAt: null }, Date.now()) !== "go") {
    return { ...ccPanel(null, rate.rate), row: null as PcRow | null, busy: true, error: "Price lookups are busy right now. Try again in a minute." };
  }
  try {
    // line-slug + year resolve the cc product (the room-stats ingest pattern); the variant is card number + parallel
    const reply = await callCcRaw("pc", {
      product: card.year ? String(card.year) : undefined,
      set: card.set_name ?? undefined,
      card_no: card.card_number,
      ...(card.serial_to ? { run: String(card.serial_to) } : {}),
      limit: 400,
    });
    // the pc rows live in the reply TEXT (a #PCJSON# line); structured content, if it ever carries rows, wins
    const fromStructured = parsePcReply(reply.structured);
    const row = pickPcVariant(fromStructured.length ? fromStructured : parsePcReply(reply.text), card);
    return { ...ccPanel(row, rate.rate), row, busy: false, error: undefined as string | undefined };
  } catch (e) {
    return { ...ccPanel(null, rate.rate), row: null as PcRow | null, busy: false, error: `The cc price lookup is not reachable right now: ${e instanceof Error ? e.message : String(e)}` };
  }
}
