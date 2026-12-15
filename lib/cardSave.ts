// Pure helpers for the card page's save (S20): where a save lands, and the stale-row guard.

export type SaveNext = "open-saved" | "stay" | "next-card";

/** Where a save leads. A new card opens its saved page; an existing card stays mounted (no redirect to the
 * list); "Save & add another" is the next-card flow and keeps its own behavior. */
export function saveNext(isNew: boolean, andNew: boolean): SaveNext {
  if (andNew) return "next-card";
  return isNew ? "open-saved" : "stay";
}

export const STALE_MESSAGE =
  "This card was changed or removed elsewhere since you opened it. Nothing was saved - reload the card to see the current version.";

export type UpdateOutcome<R> =
  | { kind: "saved"; row: R }
  | { kind: "conflict"; message: string }
  | { kind: "error"; message: string };

/** Reads the result of `update(row).eq("id", id).eq("updated_at", loadedUpdatedAt).select("*")`. The
 * updated_at match is the guard: if someone else saved meanwhile the trigger moved updated_at, no row
 * matches, and the save surfaces a conflict instead of silently overwriting. */
export function interpretUpdate<R>(error: { message: string } | null, rows: R[] | null): UpdateOutcome<R> {
  if (error) return { kind: "error", message: error.message };
  if (!rows || rows.length === 0) return { kind: "conflict", message: STALE_MESSAGE };
  return { kind: "saved", row: rows[0] };
}
