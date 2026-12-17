// Pairing a pile of model-read scan photos (fronts and backs mixed, any file names) the way the
// card-scan-splitter skill does it (references/card-scan-splitter/SKILL.md, steps 7 and 8), with the
// reader's `text_words` standing in for OCR:
//  1. LAYOUT first: two photos can pair only when they show the same number of cards; their card
//     centres are matched one-to-one (Hungarian) under three relations - same, mirror_lr, mirror_tb;
//  2. the image with more text is the back - never file order; the reader's `side` field breaks a
//     tie only when both photos of the candidate pair agree (one says front, the other says back);
//  3. a back's IDENTIFYING words are the ones found on no other back of its scan; the relation with
//     the most identifying words shared with the matched fronts wins (tie: the smaller centre
//     distance, a small preference for `same`);
//  4. flags: pairing_by_position_only, text_points_to_other_back.
// The model path has no measured boxes, so a card's centre comes from the reader's card index
// (row-major grid, see gridCentres) unless the caller supplies `center`.
// Pure: no React, no I/O.

export type PileCard = {
  /** unique per card (the row id) */
  key: string;
  /** the photo the card was read from: all cards of one photo share a side */
  image: string;
  /** significant words the reader saw (text_words) plus the player and team names */
  words: string[];
  /** how much text the card shows: text_words count, else the non-empty form fields */
  textAmount: number;
  /** the reader's 1-based card number within its photo (default: position among the photo's cards) */
  index?: number;
  /** how many cards the reader found in the photo, unreadable ones included (default: cards given) */
  slots?: number;
  /** measured centre when known (any unit, one scale per pile); else derived from index and slots */
  center?: [number, number];
  player?: string;
  team?: string;
  jersey?: string;
  /** the reader's guess: only a tie-breaker, and only when both photos of a pair agree */
  side?: "front" | "back" | null;
};

export type Relation = "same" | "mirror_lr" | "mirror_tb";
export type PilePair = { front: string; back: string; flags: string[]; uniqueHits: number; relation: Relation };
export type PilePairing = {
  pairs: PilePair[];
  unpairedFronts: { key: string; flags: string[] }[];
  unpairedBacks: { key: string; flags: string[] }[];
  /** the photos taken as backs, for display and tests */
  backImages: string[];
};

const MIN_WORD = 4;
const SCORE_UNIQUE = 3;
const SCORE_TEAM = 0.5;
const SCORE_JERSEY = 0.5;
const SAME_BONUS = 0.05; // grid units: `same` wins a distance tie
const RELATIONS: Relation[] = ["same", "mirror_lr", "mirror_tb"];

/** Upper-case letter-only words of at least MIN_WORD letters, de-duplicated. */
export function wordSet(raw: (string | null | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const r of raw) {
    // keep digits and hyphens: card numbers and subset codes ("206", "INS-20", "RVA-CL") are the
    // strongest identifiers a read carries - stripping them is what let identical-word cards blur
    for (const w of (r ?? "").toUpperCase().split(/[^A-Z0-9-]+/)) if (w.length >= MIN_WORD && /[A-Z0-9]/.test(w)) out.add(w);
  }
  return out;
}

const normTeam = (s?: string) => (s ?? "").toUpperCase().replace(/[^A-Z]+/g, "");
const normJersey = (s?: string) => (s ?? "").replace(/\D+/g, "").replace(/^0+(?=\d)/, "");

/** Centres of an n-card photo in reading order (row-major, 1 / 2 / 3 columns), relative to the
 * centre of all cards, in grid units. */
export function gridCentres(n: number): [number, number][] {
  const cols = n <= 1 ? 1 : n <= 6 ? 2 : 3;
  const raw = Array.from({ length: n }, (_, i) => [i % cols, Math.floor(i / cols)] as [number, number]);
  const mx = raw.reduce((s, p) => s + p[0], 0) / n, my = raw.reduce((s, p) => s + p[1], 0) / n;
  return raw.map(([x, y]) => [x - mx, y - my]);
}

/** Minimum-cost one-to-one assignment (Hungarian method, O(n^2 m)) of the rows of `cost` to its
 * columns; rows <= columns is not required. Returns, per row, the column or -1. */
export function hungarian(cost: number[][]): number[] {
  const rows = cost.length, cols = rows ? cost[0].length : 0;
  if (!rows || !cols) return Array(rows).fill(-1);
  const t = rows > cols;
  const n = t ? cols : rows, m = t ? rows : cols;
  const c = (i: number, j: number) => (t ? cost[j][i] : cost[i][j]);
  const u = Array(n + 1).fill(0), v = Array(m + 1).fill(0), p = Array(m + 1).fill(0), way = Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = Array(m + 1).fill(Infinity), used = Array(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = c(i0 - 1, j - 1) - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const out: number[] = Array(rows).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) { if (t) out[j - 1] = p[j] - 1; else out[p[j] - 1] = j - 1; }
  return out;
}

type Photo = { image: string; cards: PileCard[]; slots: number; amount: number; side: "front" | "back" | null };

function photosOf(cards: PileCard[]): Photo[] {
  const byImage = new Map<string, PileCard[]>();
  for (const c of cards) byImage.set(c.image, [...(byImage.get(c.image) ?? []), c]);
  return [...byImage.entries()].map(([image, cs]) => {
    const sides = new Set(cs.map((c) => c.side ?? null));
    return {
      image, cards: cs,
      slots: Math.max(...cs.map((c) => c.slots ?? 0), cs.length),
      amount: cs.reduce((n, c) => n + c.textAmount, 0) / cs.length,
      side: sides.size === 1 ? [...sides][0] : null,
    };
  });
}

/** Which photo of a candidate (front, back) pair is the back: the one with more text; on equal text
 * the reader's side field decides only when BOTH photos agree (front + back). Otherwise undecided. */
export function backOfPair(a: { amount: number; side: "front" | "back" | null }, b: { amount: number; side: "front" | "back" | null }): "a" | "b" | null {
  if (a.amount !== b.amount) return a.amount > b.amount ? "a" : "b";
  if (a.side === "back" && b.side === "front") return "a";
  if (a.side === "front" && b.side === "back") return "b";
  return null;
}

type Match = { relation: Relation; pairs: [PileCard, PileCard][]; hits: number; distance: number };

export function pairPile(cards: PileCard[]): PilePairing {
  const photos = photosOf(cards);
  // Single-card photos (the scanner-app pile: one card per image, every file named the same):
  // the front/back split by text amount is unreliable here - a read card produces about as many
  // fields whether it shows front or back, so a hard split scatters the real backs and half the
  // pile can never pair. Pair by WORD EVIDENCE first (the front's words live on its own back),
  // then assign the roles per pair: more text is the back; the reader's side field breaks a tie
  // when both agree; past that the merge is front-keeps-the-player, so a wrong call is visible
  // in review, not a corruption.
  // the split path needs the text amounts to SEPARATE: with the reader's text_words absent every
  // read card produces a similar field count and the split is a coin flip (a real back stranded
  // outside the split can never pair). Only trust the split when the two halves separate cleanly;
  // otherwise the single-card evidence pairing takes over.
  const sorted = photos.map((p) => p.amount).sort((a, b) => b - a);
  const half = Math.floor(sorted.length / 2);
  const splitViable = sorted.length >= 4 && sorted[half - 1] > sorted[half];
  if (photos.length >= 4 && photos.every((p) => p.slots <= 1) && !splitViable) return pairSingles(photos);
  // multi-card photos keep the scan-split path below
  // the backs of the pile, for the identifying words: the top half of the photos by text amount
  // (every photo tied at the cut stays in, so the order of the drop never matters; a tied photo whose
  // cards all say "front" is left out: the side field may break a tie when it is the only evidence)
  const amounts = photos.map((p) => p.amount).sort((a, b) => b - a);
  const cut = amounts[Math.max(0, Math.floor(photos.length / 2) - 1)] ?? 0;
  const backScope = photos.filter((p) => photos.length >= 2 && p.amount >= cut && !(p.amount === cut && p.side === "front"));
  const words = new Map(cards.map((c) => [c.key, wordSet(c.words)]));
  // identifying words of a back card: on no other back of its scan (a multi-card photo is a scan;
  // single-card photos share the scan of the whole pile)
  const identifying = new Map<string, Set<string>>();
  for (const p of backScope) {
    const peers = p.slots > 1 ? p.cards : backScope.filter((q) => q.slots <= 1).flatMap((q) => q.cards);
    for (const b of p.cards) {
      const others = peers.filter((o) => o !== b);
      identifying.set(b.key, new Set([...words.get(b.key)!].filter((w) => !others.some((o) => words.get(o.key)!.has(w)))));
    }
  }
  const shared = (f: PileCard, b: PileCard) => {
    const id = identifying.get(b.key);
    if (!id) return 0;
    const fw = words.get(f.key)!;
    return [...id].filter((w) => fw.has(w)).length;
  };
  const centreOf = (c: PileCard, p: Photo, i: number) => c.center ?? gridCentres(p.slots)[(c.index ?? i + 1) - 1] ?? [0, 0];
  const transform = (r: Relation, [x, y]: [number, number]): [number, number] =>
    r === "mirror_lr" ? [-x, y] : r === "mirror_tb" ? [x, -y] : [x, y];

  /** Step 8: three relations, Hungarian per relation, the relation with the most text evidence. */
  function matchPhotos(f: Photo, b: Photo): Match {
    const fc = f.cards.map((c, i) => centreOf(c, f, i)), bc = b.cards.map((c, i) => centreOf(c, b, i));
    let best: (Match & { rank: number }) | null = null;
    for (const relation of RELATIONS) {
      const cost = fc.map(([fx, fy]) => bc.map((q) => {
        const [bx, by] = transform(relation, q);
        return Math.hypot(fx - bx, fy - by);
      }));
      const at = hungarian(cost);
      const pairs: [PileCard, PileCard][] = [];
      let distance = 0;
      at.forEach((j, i) => { if (j >= 0) { pairs.push([f.cards[i], b.cards[j]]); distance += cost[i][j]; } });
      const hits = pairs.reduce((n, [fr, ba]) => n + shared(fr, ba), 0);
      const rank = distance / Math.max(1, pairs.length) - (relation === "same" ? SAME_BONUS : 0);
      if (!best || hits > best.hits || (hits === best.hits && rank < best.rank)) best = { relation, pairs, hits, distance, rank };
    }
    return best!;
  }

  // candidate photo pairs: same number of cards, a decided back, evidence (words, or team + jersey)
  type Edge = { f: Photo; b: Photo; m: Match; score: number };
  const edges: Edge[] = [];
  for (const x of photos) {
    for (const y of photos) {
      if (x === y || x.slots !== y.slots) continue;
      if (backOfPair(x, y) !== "b") continue; // x is the front, y the back
      const m = matchPhotos(x, y);
      if (!m.pairs.length) continue;
      const agree = m.pairs.filter(([fr, ba]) => normTeam(fr.team) && normTeam(fr.team) === normTeam(ba.team) && normJersey(fr.jersey) && normJersey(fr.jersey) === normJersey(ba.jersey)).length;
      if (m.hits === 0 && agree < m.pairs.length) continue;
      const bonus = m.pairs.reduce((n, [fr, ba]) => n
        + (normTeam(fr.team) && normTeam(fr.team) === normTeam(ba.team) ? SCORE_TEAM : 0)
        + (normJersey(fr.jersey) && normJersey(fr.jersey) === normJersey(ba.jersey) ? SCORE_JERSEY : 0), 0);
      edges.push({ f: x, b: y, m, score: m.hits * SCORE_UNIQUE + bonus });
    }
  }
  edges.sort((p, q) => q.score - p.score || p.m.distance - q.m.distance);
  const usedPhoto = new Set<string>();
  const pairs: PilePair[] = [];
  const pairedCards = new Set<string>();
  for (const e of edges) {
    if (usedPhoto.has(e.f.image) || usedPhoto.has(e.b.image)) continue;
    usedPhoto.add(e.f.image);
    usedPhoto.add(e.b.image);
    for (const [fr, ba] of e.m.pairs) {
      pairedCards.add(fr.key);
      pairedCards.add(ba.key);
      pairs.push({ front: fr.key, back: ba.key, relation: e.m.relation, uniqueHits: shared(fr, ba), flags: [] });
    }
  }

  // the role gate can strand the whole pile: when every card read to a similar text amount and the
  // reader gave no consistent side field, backOfPair is undecided for EVERY pair and no edge
  // survives. The evidence is still there (the front's words live on its own back) - so pair on it
  // directly, and decide the roles per matched card pair instead of per photo up front.
  // but only when the side field is ABSENT everywhere: when the reader answered and the answers
  // conflict, the refusal to pair is deliberate (a bad side signal is not evidence).
  // scans with a different card count still never cross-pair (the splitter's rule)
  if (photos.every((p) => p.side === null) && new Set(photos.map((p) => p.slots)).size === 1) {
    const left = cards.filter((c) => !pairedCards.has(c.key));
    // the leftovers get the card-level evidence pass whether nothing paired at all or the
    // split path left a few cards stranded
    if (pairs.length === 0 || left.length >= 2) {
      for (const m of evidencePairs(left)) {
        pairedCards.add(m.front);
        pairedCards.add(m.back);
        pairs.push({ front: m.front, back: m.back, relation: "same", uniqueHits: Math.floor(m.hits),
          flags: m.hits < 2 ? ["pairing_by_position_only"] : [] });
      }
    }
  }

  const byKey = new Map(cards.map((c) => [c.key, c]));
  const backCards = backScope.flatMap((p) => p.cards);
  /** a front that shares 2+ identifying words with a different back, or more than with its own */
  const flagFront = (f: PileCard, own: PileCard | null): string[] => {
    const mine = own ? shared(f, own) : 0;
    const flags: string[] = [];
    if (own && mine === 0) flags.push("pairing_by_position_only");
    if (backCards.some((b) => b !== own && b.image !== f.image && (shared(f, b) >= 2 || shared(f, b) > mine))) flags.push("text_points_to_other_back");
    return flags;
  };
  for (const p of pairs) p.flags = flagFront(byKey.get(p.front)!, byKey.get(p.back)!);

  const backImages = new Set(backScope.map((p) => p.image));
  const left = cards.filter((c) => !pairedCards.has(c.key));
  return {
    pairs,
    unpairedFronts: left.filter((c) => !backImages.has(c.image)).map((c) => ({ key: c.key, flags: ["unpaired_front", ...flagFront(c, null)] })),
    unpairedBacks: left.filter((c) => backImages.has(c.image)).map((c) => ({ key: c.key, flags: ["unpaired_back"] })),
    backImages: [...backImages],
  };
}

/** The scanner-app pile: one card per photo. Pair first by word evidence (the front's words -
 * its player, its team, any text the reader saw - live on the card's own back), then decide
 * which of the two is the back. No hard front/back split: with the reader's text_words absent
 * a split by field count is a coin flip, and a wrong split strands half the pile unpaired. */
export function pairSingles(photos: Photo[]): PilePairing {
  const ws = new Map(photos.map((p) => [p.image, wordSet(p.cards.flatMap((c) => c.words))]));
  const team = new Map(photos.map((p) => [p.image, normTeam(p.cards.map((c) => c.team).find((v) => v))]));
  const jersey = new Map(photos.map((p) => [p.image, normJersey(p.cards.map((c) => c.jersey).find((v) => v))]));
  const n = photos.length;
  const evidence = (i: number, j: number) => {
    if (i === j) return -1;
    let hits = [...ws.get(photos[i].image)!].filter((w) => ws.get(photos[j].image)!.has(w)).length;
    if (team.get(photos[i].image) && team.get(photos[i].image) === team.get(photos[j].image)) hits += 0.5;
    if (jersey.get(photos[i].image) && jersey.get(photos[i].image) === jersey.get(photos[j].image)) hits += 0.5;
    return hits;
  };
  const cost: number[][] = photos.map((_, i) => photos.map((_, j) => -evidence(i, j)));
  const assign = hungarian(cost);
  const pairs: PilePair[] = [];
  const left: Photo[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < n; i++) {
    const j = assign[i];
    if (j < 0 || seen.has(i) || seen.has(j) || evidence(i, j) < 1) continue;
    seen.add(i);
    seen.add(j);
    const a = photos[i], b = photos[j];
    // the role: more text is the back; the reader's side field breaks a tie when both agree
    let back = backOfPair({ amount: a.amount, side: a.side }, { amount: b.amount, side: b.side });
    if (back === null) back = a.amount >= b.amount ? "a" : "b";
    const frontPhoto = back === "a" ? b : a;
    const backPhoto = back === "a" ? a : b;
    const fc = frontPhoto.cards[0], bc = backPhoto.cards[0];
    const flags = evidence(i, j) < 2 ? ["pairing_by_position_only"] : [];
    pairs.push({ front: fc.key, back: bc.key, flags, uniqueHits: Math.floor(evidence(i, j)), relation: "same" });
  }
  for (const p of photos) if (!seen.has(photos.indexOf(p))) left.push(p);
  return {
    pairs,
    unpairedFronts: left.map((p) => ({ key: p.cards[0].key, flags: ["unpaired_front", "pairing_by_position_only"] })),
    unpairedBacks: [],
    backImages: [],
  };
}

/** Card-level word-evidence pairing for the leftovers: rarity-weighted shared words (a word on
 * many cards is almost no evidence), team and jersey as small bonuses, the reader's positions as
 * the tie-break between identical-word cards. One-to-one; a pair needs at least one unique word. */
export function evidencePairs(pool: PileCard[]): { front: string; back: string; hits: number }[] {
  if (pool.length < 2) return [];
  const ws = new Map(pool.map((c) => [c.key, wordSet(c.words)]));
  const df = new Map<string, number>();
  for (const w of ws.values()) for (const word of w) df.set(word, (df.get(word) ?? 0) + 1);
  const rarity = (word: string) => 1 / (df.get(word) ?? 1);
  const span = Math.max(...pool.flatMap((c) => [c.center?.[0] ?? 0, c.center?.[1] ?? 0]), 1);
  // greedy mutual-best over rarity-weighted scores: the scale is small (a pile of scans) and the
  // optimum assignment helper mis-handles the blocked same-photo cells, so take the strongest
  // evidence first - the true pairs outrank every cross pair by construction
  const cands: { i: number; j: number; score: number }[] = [];
  for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) {
    const a = pool[i], b = pool[j];
    if (a.image === b.image) continue;
    let hits = [...ws.get(a.key)!].filter((w) => ws.get(b.key)!.has(w)).reduce((n, w) => n + rarity(w), 0);
    if (normTeam(a.team) && normTeam(a.team) === normTeam(b.team)) hits += 0.25;
    if (normJersey(a.jersey) && normJersey(a.jersey) === normJersey(b.jersey)) hits += 0.25;
    if (a.center && b.center) hits -= (Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) / span) * 0.4;
    cands.push({ i, j, score: hits });
  }
  cands.sort((x, y) => y.score - x.score || x.i - y.i || x.j - y.j);
  const taken = new Set<number>();
  const out: { front: string; back: string; hits: number }[] = [];
  for (const c of cands) {
    if (c.score < 1 || taken.has(c.i) || taken.has(c.j)) continue;
    taken.add(c.i);
    taken.add(c.j);
    const a = pool[c.i], b = pool[c.j];
    const dir = backOfPair({ amount: a.textAmount, side: a.side ?? null }, { amount: b.textAmount, side: b.side ?? null });
    const [fr, ba] = dir === "a" ? [b, a] : [a, b];
    out.push({ front: fr.key, back: ba.key, hits: c.score });
  }
  return out;
}
