// S6b: restore from the JSON backup that /api/export/backup writes. All-or-nothing: the shape is checked here, then the
// restore_backup database function (migration 0017) checks ids and inserts every table in a single transaction; any id that
// already exists refuses the entire restore. Rows keep their original id and created_at (lot_id / import_batch_id links are
// dropped by the function). Runs as the user (RLS), every row is stamped with their user_id.

import type { SupabaseClient } from "@supabase/supabase-js";
import { BACKUP_VERSION } from "./exportData.ts";

type Row = Record<string, unknown>;
export type RestoreDeps = { getUser: (req: Request) => Promise<{ db: SupabaseClient; userId: string } | null> };

/** Insert order respects the foreign keys: every other table points at cards(id). value_history is the card_values table. */
export const TABLES = [
  { key: "cards", table: "cards", required: ["card_number", "player_names"] },
  { key: "listings", table: "listings", required: ["card_id"] },
  { key: "sales", table: "sales", required: ["card_id", "channel", "price_cents"] },
  { key: "value_history", table: "card_values", required: ["card_id", "value_cents", "source"] },
] as const;
type Key = (typeof TABLES)[number]["key"];
export type Counts = Record<Key, number>;


export class RestoreError extends Error {
  status: number;
  code: "malformed" | "duplicates" | "restore_failed";
  constructor(status: number, code: RestoreError["code"], message: string) { super(message); this.status = status; this.code = code; }
}

const isRow = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const present = (v: unknown) => v !== null && v !== undefined && v !== "";
const name = (key: Key, i: number, row: Row) => `${key} row ${i + 1}${typeof row.id === "string" ? ` (${row.id})` : ""}`;
const sample = (ids: string[], total: number) => ids.join(", ") + (total > ids.length ? `, … (+${total - ids.length} more)` : "");

/** Shape check only (no database): the file's version, arrays, ids, created_at, required fields. Throws RestoreError(400). */
export function parseBackup(input: unknown): Record<Key, Row[]> {
  const bad = (m: string) => new RestoreError(400, "malformed", `Not a valid backup file: ${m} Nothing was restored.`);
  if (!isRow(input)) throw bad("expected a JSON object.");
  if (input.version !== BACKUP_VERSION) throw bad(`version must be ${BACKUP_VERSION}.`);
  const out = {} as Record<Key, Row[]>;
  for (const { key, required } of TABLES) {
    const rows = input[key];
    if (!Array.isArray(rows)) throw bad(`"${key}" must be a list.`);
    const seen = new Set<string>();
    rows.forEach((row, i) => {
      if (!isRow(row)) throw bad(`${key} row ${i + 1} is not an object.`);
      if (typeof row.id !== "string" || !row.id) throw bad(`${name(key, i, row)} has no id.`);
      if (seen.has(row.id)) throw bad(`${name(key, i, row)} repeats an id used earlier in the file.`);
      seen.add(row.id);
      for (const f of ["created_at", ...required]) if (!present(row[f])) throw bad(`${name(key, i, row)} is missing required field "${f}".`);
      if (typeof row.created_at !== "string" || Number.isNaN(Date.parse(row.created_at))) throw bad(`${name(key, i, row)} has an invalid created_at.`);
    });
    out[key] = rows as Row[];
  }
  return out;
}

type RpcResult =
  | { ok: true; restored: Counts }
  | { ok: false; error: "duplicates"; conflicts: Record<string, { count: number; ids: string[] }> }
  | { ok: false; error: "id_taken" | "dangling" | "malformed"; message: string };

/** Validates the file's shape, then hands it to the restore_backup database function (migration 0017): the duplicate check and
 *  all four inserts run in ONE transaction there, so a refusal or a failure leaves nothing behind. */
export async function restoreBackup(db: SupabaseClient, userId: string, input: unknown): Promise<Counts> {
  const file = parseBackup(input);
  const payload = {} as Record<Key, Row[]>;
  for (const t of TABLES) payload[t.key] = file[t.key].map((r) => ({ ...r, user_id: userId }));
  const { data, error } = await db.rpc("restore_backup", { p_backup: payload });
  if (error) throw new RestoreError(500, "restore_failed", `${error.message}. Nothing was restored.`);
  const res = data as RpcResult | null;
  if (!res) throw new RestoreError(500, "restore_failed", "The restore returned no result. Nothing was restored.");
  if (res.ok) return res.restored;
  if (res.error === "duplicates") {
    const hit = Object.entries(res.conflicts);
    const total = hit.reduce((s, [, c]) => s + c.count, 0);
    throw new RestoreError(409, "duplicates",
      `Restore refused: ${total} row${total === 1 ? "" : "s"} in this file already exist in your inventory (${hit.map(([k, c]) => `${c.count} ${k}`).join(", ")}). ` +
      `First conflicting ids: ${hit.map(([k, c]) => `${k}: ${sample(c.ids, c.count)}`).join("; ")}. Nothing was restored.`);
  }
  if (res.error === "id_taken") throw new RestoreError(409, "duplicates", `Restore refused: ${res.message} Nothing was restored.`);
  throw new RestoreError(400, "malformed", `Not a valid backup file: ${res.message} Nothing was restored.`);
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export async function handleRestore(req: Request, deps: RestoreDeps): Promise<Response> {
  const user = await deps.getUser(req);
  if (!user) return json(401, { error: "unauthorized", message: "Sign in first." });
  let body: unknown;
  try { body = await req.json(); } catch { return json(400, { error: "malformed", message: "Not a valid backup file: it is not JSON. Nothing was restored." }); }
  try {
    return json(200, { restored: await restoreBackup(user.db, user.userId, body) });
  } catch (e) {
    if (e instanceof RestoreError) return json(e.status, { error: e.code, message: e.message });
    return json(500, { error: "restore_failed", message: e instanceof Error ? e.message : "Restore failed." });
  }
}
