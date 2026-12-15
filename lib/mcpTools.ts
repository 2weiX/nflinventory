// The inventory tools served over MCP (S7). Pure logic: each tool takes validated arguments and a
// Supabase client that is already scoped to the signed-in user, so row-level security applies.
// Money is dollars in tool arguments and results, integer cents in the database.

import type { SupabaseClient } from "@supabase/supabase-js";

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
  put("unverified", bool(a, "unverified"));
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

/** Rows of a query, paged because PostgREST caps one response (default 1,000 rows), up to `cap` rows. */
async function fetchAll(make: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: { message: string } | null }>, what: string, cap = 50_000) {
  const rows: Row[] = [];
  let truncated = false;
  for (let from = 0; ; from += 1000) {
    if (from >= cap) {
      truncated = true;
      break;
    }
    const page = check(await make(from, from + 999), what);
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return { rows, truncated };
}

/** The calendar year it is right now in `timeZone` (the owner's), not in UTC: on 31 Dec / 1 Jan the two differ. */
export function yearInZone(now: Date, timeZone: string): number {
  try {
    return Number(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric" }).format(now));
  } catch {
    return now.getUTCFullYear(); // an unknown zone name must not break the summary
  }
}
export const OWNER_TIMEZONE_DEFAULT = "Europe/Berlin";

/** One row per (status, year, brand, set) with sums: what summarize() works on, so it never needs one row per card. */
export type Group = { status: string; year: number | null; brand: string | null; set_name: string | null; count: number; value_cents: number; cost_cents: number };

export function groupCards(cards: Row[]): Group[] {
  const m = new Map<string, Group>();
  for (const c of cards) {
    const key = JSON.stringify([c.status, c.year ?? null, c.brand ?? null, c.set_name ?? null]);
    const g = m.get(key) ?? { status: String(c.status), year: (c.year as number | null) ?? null, brand: (c.brand as string | null) ?? null, set_name: (c.set_name as string | null) ?? null, count: 0, value_cents: 0, cost_cents: 0 };
    g.count += 1;
    g.value_cents += ((c.comp_cents ?? c.estimate_cents ?? 0) as number);
    g.cost_cents += (c.cost_cents as number | null) ?? 0;
    m.set(key, g);
  }
  return [...m.values()];
}

export function summarize(groups: Group[], profit: Row[], year: number) {
  const by = (rows: Group[], key: (g: Group) => string) => {
    const m = new Map<string, { count: number; value_cents: number; cost_cents: number }>();
    for (const g of rows) {
      const b = m.get(key(g)) ?? { count: 0, value_cents: 0, cost_cents: 0 };
      b.count += g.count;
      b.value_cents += g.value_cents;
      b.cost_cents += g.cost_cents;
      m.set(key(g), b);
    }
    return Object.fromEntries([...m].map(([k, b]) => [k, { count: b.count, value: b.value_cents / 100, cost: b.cost_cents / 100 }]));
  };
  const ytd = profit.filter((p) => String(p.sold_at).startsWith(String(year)));
  const sum = (f: (p: Row) => number) => ytd.reduce((s, p) => s + f(p), 0);
  return {
    total_cards: groups.reduce((n, g) => n + g.count, 0),
    by_status: by(groups, (g) => g.status),
    in_stock_by_set: by(groups.filter((g) => g.status === "in_stock"), (g) => `${g.year ?? ""} ${g.brand ?? ""} ${g.set_name ?? "Unknown set"}`.replace(/\s+/g, " ").trim()),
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
  is_patch: { type: "boolean" }, unverified: { type: "boolean", description: "false = the card's identity has been checked by hand (clears the unverified flag)" }, grader: text, grade: text, grading_candidate: { enum: ["yes", "maybe", "no"] },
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
      // Same rule as add_card: a grade needs a grader, here the one on the card if the patch brings none
      // (a grade alone would feed the half-graded draft refusal).
      if (patch.grade !== undefined && patch.grader === undefined) {
        const r = await db.from("cards").select("grader").eq("id", id).maybeSingle();
        if (r.error) throw new ToolError(`couldn't read the card: ${r.error.message}`);
        if (!r.data) throw new ToolError("No card with that id");
        if (!String((r.data as Row).grader ?? "").trim()) throw new ToolError("grade needs a grader (PSA, BGS, SGC…): pass grader too");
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
      // Claim the card: only the call that flips it from not-sold to sold keeps its sale row, so two
      // record_sale calls racing on one card cannot both succeed (the loser removes its own sale).
      const upd = await db.from("cards").update({ status: "sold" }).eq("id", id).neq("status", "sold").select("id");
      const raced = !upd.error && (upd.data ?? []).length === 0;
      if (upd.error || raced) {
        const why = upd.error ? upd.error.message : "this card is already recorded as sold";
        // don't leave a sale on a card that isn't Sold - and say so if the rollback itself failed
        const undo = await db.from("sales").delete().eq("id", sale.id);
        if (undo.error) throw new ToolError(`couldn't mark the card sold (${why}), and the sale could not be removed either (${undo.error.message}): sale ${sale.id} is still recorded and needs deleting`);
        throw new ToolError(raced ? "this card is already recorded as sold" : `couldn't mark the card sold, sale not saved: ${why}`);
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
      const year = yearInZone(new Date(), process.env.OWNER_TIMEZONE || OWNER_TIMEZONE_DEFAULT);
      // One row per (status, set) from the card_rollup view; only if the view is not there yet (migration 0013) page the cards.
      let groups: Group[];
      let truncated = false;
      const rollup = await db.from("card_rollup").select("status,year,brand,set_name,count,value_cents,cost_cents").range(0, 4999);
      if (!rollup.error && Array.isArray(rollup.data)) {
        groups = rollup.data as Group[];
      } else {
        const paged = await fetchAll((f, t) => db.from("cards").select("status,year,brand,set_name,comp_cents,estimate_cents,cost_cents").order("id").range(f, t), "couldn't read cards", 10_000);
        groups = groupCards(paged.rows);
        truncated = paged.truncated;
      }
      // card_id is the tie-breaker: sales on the same day would otherwise swap or repeat across page boundaries
      const profit = (await fetchAll((f, t) => db.from("card_profit").select("*").gte("sold_at", `${year}-01-01`).order("sold_at").order("card_id").range(f, t), "couldn't read profit")).rows;
      const s = summarize(groups, profit, year);
      return truncated ? { ...s, note: `${s.note} Only the first 10,000 cards were counted: the totals are partial.`, truncated: true } : s;
    },
  },
];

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
