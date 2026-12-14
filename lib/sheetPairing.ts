// The pure pairing core for model (non-geometry) sheet replies: which backs
// group merges into which fronts group, decided ONLY by player-name overlap.
// The model's side field is noise (it answers "front" for a backs photo too
// often), so it is never consulted here. Extracted from app/scan/page.tsx so
// the state machine is testable without a browser.

/** A sheet's ready rows as name keys, in row order. */
export type NameGroup = { id: number; names: string[] };

/** A decided pair: backIdx group's rows map onto frontIdx group's rows by
 * mapping (front row i reads the back row mapping[i]). */
export type PartnerPick = { frontIdx: number; backIdx: number; mapping: number[]; overlap: number };

/** The player's name key: lower-case letters and spaces only, first name of a
 * "A B / C D" combo. Mirrors the page's nameOf. */
export function nameKey(playerNames: string): string {
  return playerNames.toLowerCase().split("/")[0].replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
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
  if (!front || front.names.length === 0) return null;
  const threshold = Math.ceil(front.names.length / 2);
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
