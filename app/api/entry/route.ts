// Mass entry (S17). POST { rows } resolves rows against checklist_cache and creates cards;
// POST { choices } creates cards for review rows Dennis resolved. Runs as the signed-in user
// (their access token is forwarded), so row-level security applies to every read and write.
// The football MCP is not reachable from Vercel: the harness fills checklist_cache per set.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { cardFromResolution, cardKey, resolveRow, setKey, summarize, type CacheRow, type EntryRow, type Resolution, type ScanFlags } from "@/lib/entry";

const MAX_ROWS = 500;

async function loadCache(db: SupabaseClient, rows: EntryRow[]): Promise<CacheRow[]> {
  const keys = [...new Set(rows.map((r) => setKey(r.set)).filter(Boolean))];
  const nos = [...new Set(rows.map((r) => cardKey(r.cardNo)).filter(Boolean))];
  const out: CacheRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("checklist_cache").select("*").in("set_key", keys).in("card_key", nos).order("id").range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data as unknown as CacheRow[]));
    if (!data || data.length < 1000) return out;
  }
}

/** The photo scan's rookie/auto/patch flags and the serial it read off the copy. */
function scanFlags(v: unknown): ScanFlags {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const pick = (k: string) => (typeof o[k] === "boolean" ? (o[k] as boolean) : undefined);
  const int = (k: string) => {
    const n = o[k];
    return (typeof n === "number" && Number.isInteger(n) && n >= 0) || (typeof n === "string" && /^\d+$/.test(n)) ? Number(n) : undefined;
  };
  const txt = (k: string) => (typeof o[k] === "string" && o[k].trim() ? o[k].trim() : undefined);
  return { is_rookie: pick("is_rookie"), is_auto: pick("is_auto"), is_patch: pick("is_patch"),
           serial_to: int("serial_to"), serial_number: int("serial_number"),
           color: txt("color"), insert_name: txt("insert_name"),
           team: txt("team"), jersey_number: txt("jersey_number") };
}

const isRow = (r: unknown): r is EntryRow =>
  !!r && typeof r === "object" && ["set", "cardNo", "hint"].every((k) => typeof (r as Record<string, unknown>)[k] === "string");

export async function POST(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!auth.startsWith("Bearer ") || !url || !key) return Response.json({ error: "Not signed in." }, { status: 401 });
  const db = createClient(url, key, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });

  const body = (await req.json().catch(() => null)) as { rows?: unknown; choices?: unknown } | null;
  if (!body) return Response.json({ error: "Bad request." }, { status: 400 });

  try {
    // Review picks: { row, cacheId }. Re-read the chosen variant so the client can't invent identity.
    if (Array.isArray(body.choices)) {
      const choices = body.choices.slice(0, MAX_ROWS) as { row: unknown; cacheId: unknown; flags?: unknown }[];
      if (!choices.every((c) => isRow(c.row) && typeof c.cacheId === "string")) return Response.json({ error: "Bad request." }, { status: 400 });
      const { data, error } = await db.from("checklist_cache").select("*").in("id", choices.map((c) => c.cacheId as string));
      if (error) throw new Error(error.message);
      const byId = new Map((data as unknown as CacheRow[]).map((c) => [c.id, c]));
      const inserts = choices.flatMap((c) => {
        const m = byId.get(c.cacheId as string);
        return m ? [cardFromResolution({ kind: "matched", row: c.row as EntryRow, match: m }, undefined, scanFlags(c.flags))] : [];
      });
      if (inserts.length) {
        const { error: e, data: createdIds } = await db.from("cards").insert(inserts).select("id");
        if (e) throw new Error(e.message);
        return Response.json({ created: inserts.length, ids: (createdIds ?? []).map((r: { id: string }) => r.id) });
      }
      return Response.json({ created: 0, ids: [] });
    }

    if (!Array.isArray(body.rows) || !body.rows.every(isRow)) return Response.json({ error: "Bad request." }, { status: 400 });
    const rows = (body.rows as EntryRow[]).filter((r) => r.set.trim() || r.cardNo.trim() || r.hint.trim());
    if (rows.length === 0) return Response.json({ error: "No rows." }, { status: 400 });
    if (rows.length > MAX_ROWS) return Response.json({ error: `At most ${MAX_ROWS} rows per submit.` }, { status: 400 });
    if (rows.some((r) => !r.cardNo.trim())) return Response.json({ error: "Every row needs a card number." }, { status: 400 });

    const cache = await loadCache(db, rows);
    const res: Resolution[] = rows.map((r) => resolveRow(r, cache));
    const inserts = res.filter((r) => r.kind !== "review").map((r) => cardFromResolution(r));
    if (inserts.length) {
      const { error: e } = await db.from("cards").insert(inserts);
      if (e) throw new Error(e.message);
    }
    const dates: Record<string, string | null> = {};
    for (const c of cache) if (!dates[c.set_label] || (c.checklist_date ?? "") > (dates[c.set_label] ?? "")) dates[c.set_label] = c.checklist_date;
    return Response.json({
      summary: summarize(res),
      review: res.flatMap((r) => (r.kind === "review" ? [{ row: r.row, candidates: r.candidates }] : [])),
      unverified: res.flatMap((r) => (r.kind === "unverified" ? [{ row: r.row, reason: r.reason }] : [])),
      checklistDates: dates,
    });
  } catch (e) {
    console.error("entry route failed:", e instanceof Error ? e.message : e); // the raw database message stays in the log
    return Response.json({ error: "Couldn't save those rows. Check your connection, sign in again if it persists, and retry." }, { status: 500 });
  }
}
