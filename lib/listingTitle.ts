/**
 * S27e: the eBay listing title is the only identity the import gets for Seller-Hub cards. Parse it into
 * card fields - best effort, flagged unverified, the owner fixes the details. Titles look like:
 *   "#RRS-EA Elic Ayomanor Rookie Auto Purple Rookie Reflections"
 *   "#82 KC Concepcion Rookie 20/20 BOOKEND Equinox"
 *   "#25 Mike Washington Jr. Rookie Moon Beam SSP 2026"
 */
export type ParsedTitle = { cardNumber: string | null; playerNames: string | null; year: number | null };

/** Words that end the player-name chunk in a trading-card title. */
const STOP = new Set([
  "rookie", "rc", "auto", "autograph", "patch", "rpa", "refractor", "prizm", "chrome", "ssp", "sp", "ice", "mosaic",
  "orange", "purple", "green", "gold", "red", "blue", "pink", "black", "white", "holo", "neon", "fuchsia", "teal",
  "numbered", "jersey", "relic", "bookend", "equinox", "rookies", "paper", "mojo", "black-1/1", "one", "of", "one-1",
]);

export function parseListingTitle(raw: string | null | undefined): ParsedTitle {
  if (!raw) return { cardNumber: null, playerNames: null, year: null };
  const title = raw.replace(/\s+/g, " ").trim();
  const num = /(?:^|\s)#([A-Za-z0-9][A-Za-z0-9/.-]{0,19})/.exec(title);
  const cardNumber = num ? num[1].replace(/[-/.]+$/, "") : null;
  const yearM = /(?:^|[\s([])((?:19|20)\d{2})(?=[\s)/].|$)/.exec(title);
  const year = yearM ? Number(yearM[1]) : null;
  // the chunk after the number token is the player, up to the first stopword; without a number token the
  // remainder is untrustworthy (it usually starts with the year or the set) - leave the player empty
  let playerNames: string | null = null;
  if (num) {
    const after = title.slice((num.index ?? 0) + num[0].length).trim();
    const words = after.split(" ");
    const kept: string[] = [];
    for (const w of words) {
      const bare = w.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (kept.length && STOP.has(bare)) break;
      if (!kept.length && STOP.has(bare)) break;
      kept.push(w);
      if (kept.length >= 6) break;
    }
    const joined = kept.join(" ").trim();
    if (joined && joined.length <= 40) playerNames = joined.replace(/[.,;:]+$/, "");
    else playerNames = null;
  }
  return { cardNumber, playerNames, year };
}
