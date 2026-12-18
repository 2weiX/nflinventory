// S6: export and backup. The signed-in user's rows as CSV or one versioned JSON file. Read-only: nothing here writes.
// Every query is filtered by the caller's user id on top of row-level security, so a route can only ever return
// that user's rows. Money stays integer cents (these are data exports, not a display).

import type { SupabaseClient } from "@supabase/supabase-js";

export const BACKUP_VERSION = 1;
const PAGE = 1000;

export type ExportDeps = { getUser: (req: Request) => Promise<{ db: SupabaseClient; userId: string } | null> };
type Row = Record<string, unknown>;

/** One CSV field: quoted when it holds a comma, quote, CR or LF; quotes doubled. Objects (jsonb) are written as JSON. */
export function csvField(v: unknown): string {
  const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 CSV (CRLF rows, no BOM). Columns are the union of every row's keys, first-seen order, so no column is lost. */
export function rowsToCsv(rows: Row[]): string {
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (!headers.length) return "";
  return [headers.map(csvField).join(","), ...rows.map((r) => headers.map((h) => csvField(r[h])).join(","))].join("\r\n") + "\r\n";
}

/** All of one table's rows for this user, paged past the 1000-row API cap in a stable order. */
export async function fetchAll(db: SupabaseClient, table: string, userId: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from(table).select("*").eq("user_id", userId).order("id").range(from, from + PAGE - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...((data ?? []) as Row[]));
    if (!data || data.length < PAGE) return out;
  }
}

export type Backup = { exported_at: string; version: number; cards: Row[]; sales: Row[]; listings: Row[]; value_history: Row[] };

export function buildBackup(parts: Omit<Backup, "exported_at" | "version">, now = new Date()): Backup {
  return { exported_at: now.toISOString(), version: BACKUP_VERSION, cards: parts.cards, sales: parts.sales, listings: parts.listings, value_history: parts.value_history };
}

const stamp = (now: Date) => now.toISOString().slice(0, 10);
const fail = (status: number, message: string) =>
  new Response(JSON.stringify({ error: status === 401 ? "unauthorized" : "export_failed", message }), { status, headers: { "content-type": "application/json" } });
const attachment = (body: string, type: string, name: string) =>
  new Response(body, { headers: { "content-type": type, "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" } });

export type ExportKind = "cards" | "sales" | "listings" | "backup";

export async function handleExport(req: Request, kind: ExportKind, deps: ExportDeps, now = new Date()): Promise<Response> {
  const user = await deps.getUser(req);
  if (!user) return fail(401, "Sign in first.");
  try {
    if (kind === "backup") {
      const [cards, sales, listings, value_history] = await Promise.all(["cards", "sales", "listings", "card_values"].map((t) => fetchAll(user.db, t, user.userId)));
      return attachment(JSON.stringify(buildBackup({ cards, sales, listings, value_history }, now), null, 2), "application/json; charset=utf-8", `nflinventory-backup-${stamp(now)}.json`);
    }
    return attachment(rowsToCsv(await fetchAll(user.db, kind, user.userId)), "text/csv; charset=utf-8", `nflinventory-${kind}-${stamp(now)}.csv`);
  } catch (e) {
    return fail(500, e instanceof Error ? e.message : "Export failed.");
  }
}
