// The inventory tools served over MCP (S7). Pure logic: each tool takes validated arguments and a
// Supabase client that is already scoped to the signed-in user, so row-level security applies.
// Money is dollars in tool arguments and results, integer cents in the database.

import type { SupabaseClient } from "@supabase/supabase-js";
import { ScanError, scanCard } from "./cardScan.ts";
import { setKey } from "./entry.ts";

export class ToolError extends Error {}

export const STATUSES = ["in_stock", "listed", "sold", "personal"] as const;
export const CHANNELS = ["ebay", "whatnot", "show", "other"] as const;
type Args = Record<string, unknown>;

// ---- dollars <-> cents -------------------------------------------------------------------------

/** Dollars (number or "$1,234.50") to integer cents. Rejects negatives, NaN and more than 2 decimals. */
export function dollarsToCents(v: unknown, name = "amount"): number {
  // Strings must be plain decimals: no hex, exponents or signs (Number() would take "0x10" and "1e3").
  const clean = typeof v === "string" ? v.replace(/[$,\s]/g, "") : null;
  if (clean !== null && !/^\d+(\.\d{1,2})?$/.test(clean)) {
    throw new ToolError(`${name} must be a dollar amount like 12.50 (no negatives, 2 decimals at most)`);
  }
  const n = clean !== null ? Number(clean) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) {
    throw new ToolError(`${name} must be a dollar amount like 12.50`);
  }
  if (n < 0) throw new ToolError(`${name} can't be negative`);
  const cents = Math.round(n * 100);
  if (Math.abs(cents / 100 - n) > 1e-9) throw new ToolError(`${name} has more than 2 decimal places`);
  if (cents > 2_000_000_000) throw new ToolError(`${name} is too large`);
  return cents;
}

export const centsToDollars = (c: number | null | undefined): number | null =>
  c === null || c === undefined ? null : Math.round(c) / 100;

// ---- argument validation -----------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(a: Args, k: string, required = false): string | undefined {
  const v = a[k];
  if (v === undefined || v === null) {
    if (required) throw new ToolError(`${k} is required`);
    return undefined;
  }
  if (typeof v !== "string") throw new ToolError(`${k} must be text`);
  const t = v.trim();
  if (!t) {
    if (required) throw new ToolError(`${k} is required`);
    return undefined;
  }
  return t;
}
function int(a: Args, k: string, min: number, max: number): number | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
    throw new ToolError(`${k} must be a whole number from ${min} to ${max}`);
  }
  return v;
}
function bool(a: Args, k: string): boolean | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw new ToolError(`${k} must be true or false`);
  return v;
}
function oneOf<T extends string>(a: Args, k: string, allowed: readonly T[], required = false): T | undefined {
  const v = str(a, k, required);
  if (v === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(v)) throw new ToolError(`${k} must be one of: ${allowed.join(", ")}`);
  return v as T;
}
function money(a: Args, k: string, required = false): number | undefined {
  const v = a[k];
  if (v === undefined || v === null) {
    if (required) throw new ToolError(`${k} is required`);
    return undefined;
  }
  return dollarsToCents(v, k);
}
function uuid(v: unknown, name = "card_id"): string {
  if (typeof v !== "string" || !UUID.test(v)) throw new ToolError(`${name} must be a card id (uuid) from search_cards`);
  return v;
}
function isoDate(a: Args, k: string): string | undefined {
  const v = str(a, k);
  if (v === undefined) return undefined;
  const d = new Date(`${v}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) {
    throw new ToolError(`${k} must be a date like 2026-11-28`);
  }
  return v;
}

/** Card columns shared by add_card and update_card. Returns only the fields that were given. */
export function parseCardFields(a: Args): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const put = (k: string, v: unknown) => {
    if (v !== undefined) out[k] = v;
  };
  for (const k of ["brand", "set_name", "subset", "team", "jersey_number", "parallel", "grader", "grade", "ebay_epid", "ebay_catalog_title", "price_source_url", "notes"]) {
    put(k, str(a, k));
  }
  put("year", int(a, "year", 1880, 2100));
  put("serial_to", int(a, "serial_to", 1, 1_000_000));
  put("serial_number", int(a, "serial_number", 1, 1_000_000));
  put("is_rookie", bool(a, "is_rookie"));
  put("is_auto", bool(a, "is_auto"));
  put("is_patch", bool(a, "is_patch"));
  put("auto_type", oneOf(a, "auto_type", ["on_card", "sticker"]));
  put("grading_candidate", oneOf(a, "grading_candidate", ["yes", "maybe", "no"]));
  put("status", oneOf(a, "status", STATUSES));
  put("cost_cents", money(a, "cost"));
  put("estimate_cents", money(a, "estimate"));
  put("comp_cents", money(a, "comp"));
  put("list_price_cents", money(a, "list_price"));
  if (out.serial_number !== undefined && out.serial_to !== undefined && (out.serial_number as number) > (out.serial_to as number)) {
    throw new ToolError("serial_number can't be higher than serial_to");
  }
  return out;
}

// ---- results -----------------------------------------------------------------------------------

type Row = Record<string, unknown>;

/** A database row with its *_cents columns turned into dollar fields. */
export function cardOut(row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === "user_id" || k === "import_batch_id") continue;
    if (k.endsWith("_cents")) out[k.slice(0, -6)] = centsToDollars(v as number | null);
    else out[k] = v;
  }
  return out;
}

const COMPACT = "id,year,brand,set_name,subset,card_number,player_names,team,parallel,serial_to,serial_number,is_rookie,is_auto,is_patch,grader,grade,status,cost_cents,comp_cents,estimate_cents,list_price_cents,ebay_epid";

function check<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error) throw new ToolError(`${what}: ${res.error.message}`);
  return res.data as T;
}

/** All rows of a query, paged because PostgREST caps one response (default 1,000 rows). */
async function fetchAll(make: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: { message: string } | null }>, what: string) {
  const rows: Row[] = [];
  for (let from = 0; from < 50_000; from += 1000) {
    const page = check(await make(from, from + 999), what);
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

export function summarize(cards: Row[], profit: Row[], year: number) {
  const value = (c: Row) => ((c.comp_cents ?? c.estimate_cents ?? 0) as number);
  const bucket = () => ({ count: 0, value_cents: 0, cost_cents: 0 });
  const by = (key: (c: Row) => string) => {
    const m = new Map<string, ReturnType<typeof bucket>>();
    for (const c of cards) {
      const b = m.get(key(c)) ?? bucket();
      b.count += 1;
      b.value_cents += value(c);
      b.cost_cents += (c.cost_cents as number | null) ?? 0;
      m.set(key(c), b);
    }
    return Object.fromEntries([...m].map(([k, b]) => [k, { count: b.count, value: b.value_cents / 100, cost: b.cost_cents / 100 }]));
  };
  const ytd = profit.filter((p) => String(p.sold_at).startsWith(String(year)));
  const sum = (f: (p: Row) => number) => ytd.reduce((s, p) => s + f(p), 0);
  return {
    total_cards: cards.length,
    by_status: by((c) => String(c.status)),
    in_stock_by_set: by((c) => `${c.year ?? ""} ${c.brand ?? ""} ${c.set_name ?? "Unknown set"}`.replace(/\s+/g, " ").trim()),
    profit_year_to_date: {
      year,
      sales: ytd.length,
      revenue: sum((p) => p.price_cents as number) / 100,
      fees_and_shipping: sum((p) => (p.fees_cents as number) + (p.shipping_cents as number)) / 100,
      cost: sum((p) => p.cost_cents as number) / 100,
      profit: sum((p) => p.profit_cents as number) / 100,
    },
    note: "value = Price (last comp), else Est. price. in_stock_by_set covers cards with status in_stock only.",
  };
}

// ---- tools -------------------------------------------------------------------------------------

export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  run: (args: Args, db: SupabaseClient) => Promise<unknown>;
};

const text = { type: "string" };
const dollars = { type: "number", minimum: 0, description: "US dollars, e.g. 12.5" };
const cardProps = {
  year: { type: "integer" }, brand: text, set_name: text, subset: text, team: text, jersey_number: text,
  parallel: text, serial_to: { type: "integer", description: "print run, the N in /N" },
  serial_number: { type: "integer", description: "this copy's number" },
  is_rookie: { type: "boolean" }, is_auto: { type: "boolean" }, auto_type: { enum: ["on_card", "sticker"] },
  is_patch: { type: "boolean" }, grader: text, grade: text, grading_candidate: { enum: ["yes", "maybe", "no"] },
  cost: dollars, estimate: { ...dollars, description: "Est. price in dollars" }, comp: { ...dollars, description: "Price: last eBay comp in dollars" },
  list_price: dollars, status: { enum: [...STATUSES] }, ebay_epid: text, ebay_catalog_title: text, price_source_url: text, notes: text,
  value_source: { type: "string", description: "where a new estimate or comp came from, kept in the value history (default \"mcp\")" },
};
/** Best-effort value history (card_values): a failed insert must never fail the card write. */
async function recordValues(db: SupabaseClient, cardId: string, cents: (number | undefined)[], source: string) {
  try {
    const rows = cents.filter((c): c is number => c !== undefined).map((value_cents) => ({ card_id: cardId, value_cents, source }));
    if (rows.length) await db.from("card_values").insert(rows);
  } catch {
    /* history is a convenience; the card write already succeeded */
  }
}
export const valueSource = (a: Args) => (str(a, "value_source") ?? "mcp").slice(0, 200);

const cardId = { type: "string", description: "card id from search_cards" };

/** The photo reader, swappable in tests. */
export const scanDeps = { scan: scanCard };

const MAX_CHECKLIST_CARDS = 2000;
export type ChecklistInsert = {
  set_key: string; set_label: string; card_no: string; player_names: string; team: string | null; subset: string | null;
  parallel: string | null; serial_to: number | null; is_rookie: boolean; is_auto: boolean; is_patch: boolean; checklist_date: string | null; fetched_at: string;
};

/** Validates fill_checklist's arguments into checklist_cache rows (no database). */
export function parseChecklist(a: Args, fetchedAt: string): ChecklistInsert[] {
  const setLabel = str(a, "set_label", true)!;
  const key = setKey(setLabel);
  if (!key) throw new ToolError("set_label needs letters or digits, e.g. \"2026 Topps Chrome\"");
  const date = isoDate(a, "checklist_date") ?? null;
  const cards = a.cards;
  if (!Array.isArray(cards) || cards.length === 0) throw new ToolError("cards must be a non-empty list");
  if (cards.length > MAX_CHECKLIST_CARDS) throw new ToolError(`at most ${MAX_CHECKLIST_CARDS} cards per call; send the set in several calls with replace=false`);
  return cards.map((c, i) => {
    if (typeof c !== "object" || c === null || Array.isArray(c)) throw new ToolError(`cards[${i}] must be an object`);
    const o = c as Args;
    const at = (k: string) => { try { return str(o, k, k === "card_no" || k === "player_names"); } catch (e) { throw new ToolError(`cards[${i}]: ${(e as Error).message}`); } };
    return {
      set_key: key, set_label: setLabel, card_no: at("card_no")!, player_names: at("player_names")!,
      team: at("team") ?? null, subset: at("subset") ?? null, parallel: at("parallel") ?? null,
      serial_to: int(o, "serial_to", 1, 1_000_000) ?? null,
      is_rookie: bool(o, "is_rookie") ?? false, is_auto: bool(o, "is_auto") ?? false, is_patch: bool(o, "is_patch") ?? false,
      checklist_date: date, fetched_at: fetchedAt,
    };
  });
}

export const TOOLS: Tool[] = [
  {
    name: "search_cards",
    description: "Find cards. All filters optional and combined. Returns compact rows (money in dollars) with an id for the other tools.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "matches player, card number, set or parallel" },
        status: { enum: [...STATUSES] },
        set: { type: "string", description: "set name contains" },
        has_epid: { type: "boolean" },
        graded: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "default 25" },
      },
    },
    annotations: { readOnlyHint: true },
    async run(a, db) {
      const status = oneOf(a, "status", STATUSES);
      const query = str(a, "query");
      const set = str(a, "set");
      const hasEpid = bool(a, "has_epid");
      const graded = bool(a, "graded");
      const limit = int(a, "limit", 1, 100) ?? 25;
      let q = db.from("cards").select(COMPACT, { count: "exact" });
      if (status) q = q.eq("status", status);
      if (set) q = q.ilike("set_name", `%${like(set)}%`);
      if (hasEpid !== undefined) q = hasEpid ? q.not("ebay_epid", "is", null) : q.is("ebay_epid", null);
      if (graded !== undefined) q = graded ? q.not("grader", "is", null) : q.is("grader", null);
      if (query) {
        // every word must match one of the text columns
        for (const w of query.split(/\s+/).slice(0, 8)) {
          const p = `%${like(w)}%`;
          q = q.or(`player_names.ilike.${p},card_number.ilike.${p},set_name.ilike.${p},parallel.ilike.${p},subset.ilike.${p},brand.ilike.${p}`);
        }
      }
      const res = await q.order("player_names").order("card_number").limit(limit);
      const rows = check(res as { data: Row[] | null; error: { message: string } | null }, "search failed");
      return { total_matches: res.count ?? rows.length, returned: rows.length, cards: rows.map(cardOut) };
    },
  },
  {
    name: "get_card",
    description: "One card with all fields, its sales and its listings.",
    inputSchema: { type: "object", properties: { card_id: cardId }, required: ["card_id"] },
    annotations: { readOnlyHint: true },
    async run(a, db) {
      const id = uuid(a.card_id);
      const card = check(await db.from("cards").select("*").eq("id", id).maybeSingle(), "lookup failed");
      if (!card) throw new ToolError("No card with that id");
      const sales = check(await db.from("sales").select("*").eq("card_id", id).order("sold_at", { ascending: false }), "sales lookup failed");
      const listings = check(await db.from("listings").select("*").eq("card_id", id).order("created_at", { ascending: false }), "listings lookup failed");
      return { card: cardOut(card), sales: sales.map(cardOut), listings: listings.map(cardOut) };
    },
  },
  {
    name: "add_card",
    description: "Create a card. Needs card_number and player_names; everything else is optional. Money in dollars. Returns the new card.",
    inputSchema: { type: "object", properties: { card_number: text, player_names: text, ...cardProps }, required: ["card_number", "player_names"] },
    async run(a, db) {
      const fields = parseCardFields(a);
      if (fields.grader === undefined && fields.grade !== undefined) throw new ToolError("grade needs a grader (PSA, BGS, SGC…)");
      const row = { card_number: str(a, "card_number", true), player_names: str(a, "player_names", true), ...fields };
      const card = check<{ id: string; [k: string]: unknown }>(await db.from("cards").insert(row).select("*").single(), "couldn't add the card");
      await recordValues(db, card.id, [fields.estimate_cents as number | undefined, fields.comp_cents as number | undefined], valueSource(a));
      return { id: card.id, card: cardOut(card) };
    },
  },
  {
    name: "update_card",
    description: "Change only the fields you pass (partial update); omitted fields stay as they are. Money in dollars. Returns the updated card.",
    inputSchema: { type: "object", properties: { card_id: cardId, card_number: text, player_names: text, ...cardProps }, required: ["card_id"] },
    async run(a, db) {
      const id = uuid(a.card_id);
      const patch = parseCardFields(a);
      const cn = str(a, "card_number");
      const pn = str(a, "player_names");
      if (cn !== undefined) patch.card_number = cn;
      if (pn !== undefined) patch.player_names = pn;
      if (!Object.keys(patch).length) throw new ToolError("Nothing to change: pass at least one field besides card_id");
      if (patch.grade !== undefined && patch.grader === undefined) {
        // A grade needs a grader, as in add_card; the grader may already be on the card.
        const r = await db.from("cards").select("grader").eq("id", id).maybeSingle();
        if (r.error) throw new ToolError(`lookup failed: ${r.error.message}`);
        if (!r.data) throw new ToolError("No card with that id");
        if (!(r.data as { grader: string | null }).grader) throw new ToolError("grade needs a grader (PSA, BGS, SGC…)");
      }
      const watching = patch.estimate_cents !== undefined || patch.comp_cents !== undefined;
      let before: Row | null = null;
      if (watching) {
        try {
          const r = await db.from("cards").select("estimate_cents,comp_cents").eq("id", id).maybeSingle();
          if (!r.error) before = r.data as Row | null;
        } catch {
          /* no history this time */
        }
      }
      const card = check(await db.from("cards").update(patch).eq("id", id).select("*").maybeSingle(), "couldn't update the card");
      if (!card) throw new ToolError("No card with that id");
      if (before) {
        const changed = (k: "estimate_cents" | "comp_cents") => (patch[k] !== undefined && patch[k] !== before![k] ? (patch[k] as number) : undefined);
        await recordValues(db, id, [changed("estimate_cents"), changed("comp_cents")], valueSource(a));
      }
      return { card: cardOut(card) };
    },
  },
  {
    name: "set_status",
    description: "Set the status of one or many cards (up to 100 ids).",
    inputSchema: {
      type: "object",
      properties: { card_ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 100 }, status: { enum: [...STATUSES] } },
      required: ["card_ids", "status"],
    },
    async run(a, db) {
      const status = oneOf(a, "status", STATUSES, true)!;
      if (!Array.isArray(a.card_ids) || !a.card_ids.length || a.card_ids.length > 100) throw new ToolError("card_ids must be a list of 1 to 100 card ids");
      const ids = [...new Set(a.card_ids.map((v) => uuid(v, "card_ids item")))];
      const rows = check(await db.from("cards").update({ status }).in("id", ids).select("id"), "couldn't set the status");
      const done = new Set(rows.map((r) => r.id as string));
      return { updated: done.size, not_found: ids.filter((i) => !done.has(i)) };
    },
  },
  {
    name: "record_sale",
    description: "Record a sale of a card and mark the card Sold. Price, fees and shipping in dollars (shipping = what it cost you). sold_at defaults to today.",
    inputSchema: {
      type: "object",
      properties: { card_id: cardId, channel: { enum: [...CHANNELS] }, price: dollars, fees: dollars, shipping: dollars, sold_at: { type: "string", description: "YYYY-MM-DD" }, notes: text },
      required: ["card_id", "channel", "price"],
    },
    async run(a, db) {
      const id = uuid(a.card_id);
      const row = {
        card_id: id,
        channel: oneOf(a, "channel", CHANNELS, true),
        price_cents: money(a, "price", true),
        fees_cents: money(a, "fees") ?? 0,
        shipping_cents: money(a, "shipping") ?? 0,
        ...(isoDate(a, "sold_at") ? { sold_at: isoDate(a, "sold_at") } : {}),
        ...(str(a, "notes") ? { notes: str(a, "notes") } : {}),
      };
      const card = check<{ id: string; cost_cents: number | null; status: string }>(await db.from("cards").select("id,cost_cents,status").eq("id", id).maybeSingle(), "lookup failed");
      if (!card) throw new ToolError("No card with that id");
      if (card.status === "sold") throw new ToolError("this card is already recorded as sold");
      const sale = check<{ id: string; [k: string]: unknown }>(await db.from("sales").insert(row).select("*").single(), "couldn't record the sale");
      const upd = await db.from("cards").update({ status: "sold" }).eq("id", id);
      if (upd.error) {
        await db.from("sales").delete().eq("id", sale.id); // don't leave a sale on a card that isn't Sold
        throw new ToolError(`couldn't mark the card sold, sale not saved: ${upd.error.message}`);
      }
      const profit = row.price_cents! - row.fees_cents - row.shipping_cents - ((card.cost_cents as number | null) ?? 0);
      return { sale: cardOut(sale), card_status: "sold", profit: profit / 100 };
    },
  },
  {
    name: "inventory_summary",
    description: "Counts and values by status and set (value = Price, else Est. price), plus profit year-to-date.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    async run(_a, db) {
      const cards = await fetchAll((f, t) => db.from("cards").select("status,year,brand,set_name,comp_cents,estimate_cents,cost_cents").order("id").range(f, t), "couldn't read cards");
      const year = yearInZone(new Date());
      const profit = await fetchAll((f, t) => db.from("card_profit").select("*").gte("sold_at", `${year}-01-01`).order("sold_at").order("card_id").range(f, t), "couldn't read profit");
      const inStock = cards.filter((c) => c.status === "in_stock");
      const s = summarize(cards, profit, year);
      return { ...s, in_stock_by_set: summarize(inStock, [], year).in_stock_by_set };
    },
  },
  {
    name: "fill_checklist",
    description:
      "Fill the checklist cache for one set (the harness calls this with data from the football MCP; mass entry and photo scan resolve against it). " +
      "Replaces the set's cached cards by default; send big sets in several calls with replace=false on every call after the first. This only feeds matching; it never touches your cards.",
    inputSchema: {
      type: "object",
      required: ["set_label", "cards"],
      properties: {
        set_label: { type: "string", description: "display name, e.g. \"2026 Topps Chrome\"" },
        checklist_date: { type: "string", description: "the football MCP's checklist date, YYYY-MM-DD" },
        replace: { type: "boolean", description: "drop this set's older cached rows once the new ones are in (default true)" },
        cards: {
          type: "array", maxItems: MAX_CHECKLIST_CARDS,
          items: { type: "object", required: ["card_no", "player_names"], properties: { card_no: text, player_names: text, team: text, subset: text, parallel: text, serial_to: { type: "integer" }, is_rookie: { type: "boolean" }, is_auto: { type: "boolean" }, is_patch: { type: "boolean" } } },
        },
      },
    },
    async run(a, db) {
      const startedAt = new Date().toISOString();
      const rows = parseChecklist(a, startedAt);
      const replace = bool(a, "replace") ?? true;
      for (let i = 0; i < rows.length; i += 500) check(await db.from("checklist_cache").insert(rows.slice(i, i + 500)), "couldn't write the checklist");
      // New rows are in first; only then are older rows for the set dropped, so a failed call never empties the cache.
      if (replace) check(await db.from("checklist_cache").delete().eq("set_key", rows[0].set_key).lt("fetched_at", startedAt), "couldn't drop the old checklist rows");
      return { set_key: rows[0].set_key, set_label: rows[0].set_label, cards: rows.length, replaced: replace };
    },
  },
  {
    name: "scan_card",
    description:
      "Read one card photo and return the printed details as a candidate (year, brand, set, number, player, parallel, serial, grader/grade, confidence). " +
      "Reads only: nothing is saved. Show the candidate to the owner, resolve it against the checklist (the football MCP's pc), and only then call add_card.",
    inputSchema: {
      type: "object",
      required: ["image_base64", "media_type"],
      properties: {
        image_base64: { type: "string", description: "the photo, base64 without a data: prefix, at most 5 MB decoded" },
        media_type: { enum: ["image/jpeg", "image/png", "image/webp", "image/gif"] },
        hint: { type: "string", description: "optional, e.g. the set you expect" },
      },
    },
    annotations: { readOnlyHint: true },
    async run(a) {
      const imageB64 = str(a, "image_base64", true)!;
      const mediaType = str(a, "media_type", true)!;
      try {
        const r = await scanDeps.scan({ imageB64, mediaType, hint: str(a, "hint") });
        return { candidate: r.candidate, provider: r.provider, model: r.model, saved: false };
      } catch (e) {
        if (e instanceof ScanError) throw new ToolError(e.message);
        throw e;
      }
    },
  },
];

/** The calendar year in the owner's timezone (INVENTORY_TZ, default Europe/Berlin), not UTC: New Year's night must not shift sales. */
export function yearInZone(d: Date, zone = process.env.INVENTORY_TZ || "Europe/Berlin"): number {
  try {
    return Number(new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric" }).format(d));
  } catch {
    return d.getUTCFullYear();
  }
}

/** Escape characters that mean something in PostgREST filters or LIKE patterns. */
function like(s: string) {
  return s.replace(/[%_\\,()*"]/g, " ").trim();
}

export async function callTool(name: string, args: unknown, db: SupabaseClient) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new ToolError(`Unknown tool: ${name}`);
  if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) {
    throw new ToolError("arguments must be an object");
  }
  return tool.run((args ?? {}) as Args, db);
}
