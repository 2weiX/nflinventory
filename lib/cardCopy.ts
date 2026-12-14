// Pure helpers for the card page's duplicate and sale-rollback paths (kept out of the page so they are testable).

/** The insert payload for a duplicate: a NEW card. It drops the original's primary key, owner and
 * timestamps (the database makes its own), leaves any lot, and resets status to in_stock - a copy of a
 * sold card has no sale, so it must not inherit "sold". */
export function duplicateCardRow<T extends Record<string, unknown>>(card: T) {
  const { id: _id, user_id: _user, created_at: _created, updated_at: _updated, ...rest } = card;
  return { ...rest, lot_id: null, status: "in_stock" as const };
}

/** What to tell the owner when marking a card sold failed after its sale row was written. When the
 * rollback delete failed too, the sale is still there: say so instead of hiding it. */
export function saleRollbackMessage(statusError: string, rollbackError: string | null): string {
  return rollbackError
    ? `Could not mark the card sold: ${statusError}. The sale was recorded but could not be undone (${rollbackError}); delete it by hand.`
    : `Could not mark the card sold: ${statusError}`;
}
