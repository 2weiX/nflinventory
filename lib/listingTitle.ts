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

/** eBay ItemSpecifics -> card fields. His site is eBay.de, so the names arrive in German; EN aliases cover the rest. */
export type CardSpecs = {
  player?: string; cardNumber?: string; year?: number; set?: string; brand?: string; team?: string;
  parallel?: string; subset?: string; serialTo?: number; isAuto?: boolean; isPatch?: boolean; photo?: string;
};

const ALIASES: Record<keyof CardSpecs, string[]> = {
  player: ["player", "spieler/sportler", "spieler"],
  cardNumber: ["card number", "kartennummer"],
  year: ["year", "season", "saison", "herstellungsjahr"],
  set: ["set", "edition"],
  brand: ["brand", "manufacturer", "hersteller"],
  team: ["team"],
  parallel: ["parallel/variety", "parallel/variante", "variant", "variante"],
  subset: ["card name", "kartenname", "subset"],
  serialTo: ["print run", "auflage"],
  isAuto: ["autographed", "mit autogramm"],
  isPatch: [],
  photo: [],
};

const first = (specs: Record<string, string>, names: string[]): string | undefined => {
  for (const n of names) { const v = specs[n]; if (v && v.trim()) return v.trim(); }
  return undefined;
};

export function specsFromItemSpecifics(pairs: [string, string][]): CardSpecs {
  const specs: Record<string, string> = {};
  for (const [name, value] of pairs) specs[name.trim().toLowerCase()] = value.trim();
  const out: CardSpecs = {};
  const player = first(specs, ALIASES.player);
  if (player) out.player = player;
  const num = first(specs, ALIASES.cardNumber);
  if (num) out.cardNumber = num;
  const year = first(specs, ALIASES.year);
  if (year && /^\d{4}$/.test(year)) out.year = Number(year);
  const set = first(specs, ALIASES.set);
  if (set) out.set = set;
  const brand = first(specs, ALIASES.brand);
  if (brand) out.brand = brand;
  const team = first(specs, ALIASES.team);
  if (team && team.toLowerCase() !== "n/a") out.team = team;
  const par = first(specs, ALIASES.parallel);
  if (par) out.parallel = par;
  const sub = first(specs, ALIASES.subset);
  if (sub) out.subset = sub;
  const run = first(specs, ALIASES.serialTo);
  if (run && /^\d+$/.test(run)) out.serialTo = Number(run);
  const auto = first(specs, ALIASES.isAuto);
  if (auto && /^(ja|yes|1)$/i.test(auto)) out.isAuto = true;
  const features = ["besonderheiten", "features", "features/notes"].map((n) => specs[n]).filter(Boolean).join(" ");
  if (/patch/i.test(features)) out.isPatch = true;
  return out;
}
