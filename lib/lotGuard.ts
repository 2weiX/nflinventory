// Lot guards that need no server-only code, so both the lots routes and the card page can import them.

/** listings.status values that mean the card is on (or about to be on) eBay on its own. The table's check
 * constraint allows draft/active/ended/sold; "listed" is the lot status word and is accepted too. */
export const ACTIVE_LISTING_STATUSES = ["draft", "active", "listed"];

/** Why this card cannot join a lot because of its own eBay listing rows, or null when it can. */
export function activeListingBlock(
  c: { player_names: string; card_number: string },
  listings: { status: string | null }[],
): string | null {
  return listings.some((l) => l.status !== null && ACTIVE_LISTING_STATUSES.includes(l.status))
    ? `${c.player_names} #${c.card_number} cannot go in a lot: it has its own live eBay listing or draft. End or cancel that first.`
    : null;
}

/** A card in a live lot (draft or listed) sells through the lot's mark-sold, never individually. */
export function lotMemberBlock(lotId: string | null | undefined, lotStatus: string | null | undefined): string | null {
  return lotId && (lotStatus === "draft" || lotStatus === "listed")
    ? "This card is part of a live lot. Mark the lot sold on the Lots page; a lot member is never sold or changed on its own."
    : null;
}
