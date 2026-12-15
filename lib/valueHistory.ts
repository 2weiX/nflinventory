// Value history (card_values) coverage for the app's own write paths: the card page and the importer.
// The MCP tools, the research page and the price route already record theirs. Pure rows here; the insert is best effort
// because the history is a convenience and must never fail the card write that already succeeded.

import type { SupabaseClient } from "@supabase/supabase-js";

export type ValueFields = { estimate_cents?: number | null; comp_cents?: number | null };
export type ValueRow = { card_id: string; value_cents: number; source: string };

/**
 * The history rows a card write owes: one per value (estimate, comp) that is now set and differs from `before`
 * (null `before` = a new card, so every set value counts). Equal values in one write collapse to one row.
 */
export function valueHistoryRows(cardId: string, before: ValueFields | null, after: ValueFields, source: string): ValueRow[] {
  const out: ValueRow[] = [];
  for (const k of ["estimate_cents", "comp_cents"] as const) {
    const now = after[k];
    if (typeof now !== "number" || !Number.isInteger(now) || now < 0) continue;
    if (before && before[k] === now) continue;
    if (out.some((r) => r.value_cents === now)) continue;
    out.push({ card_id: cardId, value_cents: now, source });
  }
  return out;
}

export async function recordValueHistory(db: SupabaseClient, rows: ValueRow[]): Promise<void> {
  if (!rows.length) return;
  try {
    await db.from("card_values").insert(rows);
  } catch {
    /* history is a convenience; the card write already succeeded */
  }
}
