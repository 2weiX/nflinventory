// The pure pairing core for model (non-geometry) sheet replies: which backs
// group merges into which fronts group, decided ONLY by player-name overlap.
// The model's side field is noise (it answers "front" for a backs photo too
// often), so it is never consulted here. Extracted from app/scan/page.tsx so
// the state machine is testable without a browser.

/** A sheet's name keys in the READER's card-index space: names[i] belongs to the card the reader
 * numbered i + 1, and is "" for a card that errored or has no name. `readyCount` is how many of
 * those cards were read (defaults to names.length). */
export type NameGroup = { id: number; names: string[]; readyCount?: number };

/** A decided pair: backIdx group's rows map onto frontIdx group's rows by
 * mapping (front row i reads the back row mapping[i]). */
export type PartnerPick = { frontIdx: number; backIdx: number; mapping: number[]; overlap: number };

/** The player's name key: lower-case letters and spaces only, first name of a
 * "A B / C D" combo. Mirrors the page's nameOf. */
export function nameKey(playerNames: string): string {
  return playerNames.toLowerCase().split("/")[0].replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
}

/** pair_sheets reads box/words/chars/ocr_deep per card plus the sheet's dpi and
 * pixel shape, and its reference contract says the inputs come WITHOUT image_b64
 * (scanref_pair.py). The crop images are the bulk of a geometry reply: two whole
 * sheets in one pair request blew past the ~4.5 MB request cap, the edge killed
 * the request with a bare non-JSON reply, and the client showed "Pairing failed."
 * while read_pair never ran. Keep only what the tool reads, in the original card
 * order (the tool pairs by array position and returns 1-based positions). */
export function slimSheetForPair(sheet: { cards?: Array<Record<string, unknown>>; mode?: string; dpi?: number; width?: number; height?: number }): Record<string, unknown> {
  return {
    ...(sheet.mode ? { mode: sheet.mode } : {}),
    ...(sheet.dpi ? { dpi: sheet.dpi } : {}),
    ...(sheet.width ? { width: sheet.width } : {}),
    ...(sheet.height ? { height: sheet.height } : {}),
    cards: (sheet.cards ?? []).map((c) => ({
      ...(c.index !== undefined ? { index: c.index } : {}),
      ...(c.box ? { box: c.box } : {}),
      ...(c.words ? { words: c.words } : {}),
      ...(c.chars ? { chars: c.chars } : {}),
      ...(c.ocr_deep !== undefined ? { ocr_deep: c.ocr_deep } : {}),
    })),
  };
}

/** The four ways a backs photo's reading order can relate to the fronts photo's:
 * same order, reversed (the photo was shot the other way round), or one of the
 * two column/row transpositions (the phone was turned 90 degrees). */
export function mappingsFor(n: number): number[][] {
  const rows = Math.max(1, Math.ceil(n / 2));
  const id = Array.from({ length: n }, (_, i) => i);
  const rev = id.slice().reverse();
  const transpose = (flip: boolean) =>
    id.map((i) => {
      const r = i % rows, c = Math.floor(i / rows);
      const rr = flip ? rows - 1 - r : r;
      return rr * 2 + (c ? 1 : 0);
    });
  return [id, rev, transpose(false), transpose(true)];
}

/** How many front rows find a name-overlapping back under a mapping. A name
 * matches when one key contains the other or shares a long word (last names). */
export function overlapCount(fnames: string[], bnames: string[], mapping: number[]): number {
  const bn = (i: number) => bnames[mapping[i]] ?? "";
  return fnames.filter((n, i) => {
    const b = bn(i);
    if (!n || !b) return false;
    return b.includes(n) || n.includes(b) || n.split(" ").some((w) => w.length > 3 && b.includes(w));
  }).length;
}

/** The best-overlap back group for one front group, or null when no back group
 * beats the majority threshold (half the front's ready rows, rounded up). */
export function pickPartner(groups: NameGroup[], frontIdx: number, taken: Set<number>): PartnerPick | null {
  const front = groups[frontIdx];
  if (!front || front.names.length === 0 || (front.readyCount ?? front.names.length) === 0) return null;
  const threshold = Math.ceil((front.readyCount ?? front.names.length) / 2);
  let best: PartnerPick | null = null;
  for (let bi = 0; bi < groups.length; bi++) {
    if (bi === frontIdx || taken.has(bi) || taken.has(frontIdx)) continue;
    for (const mapping of mappingsFor(front.names.length)) {
      const overlap = overlapCount(front.names, groups[bi].names, mapping);
      if (overlap >= threshold && (!best || overlap > best.overlap)) {
        best = { frontIdx, backIdx: bi, mapping, overlap };
      }
    }
  }
  return best;
}

/** Name keys by the reader's card index: names[i] is the card numbered i + 1, "" for every card that
 * is not ready (an errored card keeps its slot, so the others do not shift). */
export function namesByIndex<T extends { index?: number; ready: boolean }>(rows: T[], nameOf: (row: T) => string): string[] {
  const names: string[] = [];
  rows.forEach((row, at) => {
    const i = (row.index ?? at + 1) - 1;
    while (names.length <= i) names.push("");
    if (row.ready) names[i] = nameOf(row);
  });
  return names;
}

/** The row the reader numbered `index` (1-based), never the one at that array position. */
export function rowByIndex<T extends { index?: number }>(rows: T[], index: number): T | undefined {
  return rows.find((r) => r.index === index);
}

/** Pairs each READY front row with the back the mapping gives for the front's OWN card index
 * (mapping is in index space: front card k reads back card mapping[k - 1] + 1). A front that is
 * not ready, or whose back is not ready, pairs with undefined and must be left untouched. */
export function pairFrontsWithBacks<F extends { index?: number; ready: boolean }, B extends { index?: number; ready: boolean }>(
  fronts: F[], backs: B[], mapping: number[],
): { front: F; back: B | undefined }[] {
  return fronts.map((front, at) => {
    if (!front.ready) return { front, back: undefined };
    const k = front.index ?? at + 1;
    const back = rowByIndex(backs, (mapping[k - 1] ?? -1) + 1);
    return { front, back: back?.ready ? back : undefined };
  });
}
