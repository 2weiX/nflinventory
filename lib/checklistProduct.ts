// Maps an app set (set_name + year) to its cc catalog product id (cc.variant.product_id), so the harness sync
// (tools/checklist_sync.py) knows which checklist feeds checklist_cache. Pure. Unknown sets return null: never a guess.
// tools/checklist_sync.py carries the same list in PRODUCTS (it runs on the harness without this code);
// lib/checklistProduct.test.ts pins the two together.

/** Every nfl product with a checklist in the cc catalog, as of 2026-12-16. */
export const CC_NFL_PRODUCTS = [
  "nfl_absolute_2025", "nfl_bowman_2026", "nfl_chrome-black_2025", "nfl_chrome_2024", "nfl_chrome_2025", "nfl_chrome_2026",
  "nfl_cosmic-chrome_2024", "nfl_cosmic-chrome_2025", "nfl_donruss_2022", "nfl_donruss_2025", "nfl_donruss_2026",
  "nfl_finest_2024", "nfl_finest_2025", "nfl_flagship_2026", "nfl_heritage_2026", "nfl_holiday_2026", "nfl_illusions_2021",
  "nfl_inception_2024", "nfl_inception_2026", "nfl_midnight_2024", "nfl_midnight_2026", "nfl_mosaic_2025", "nfl_optic_2023",
  "nfl_optic_2024", "nfl_optic_2025", "nfl_phoenix_2025", "nfl_prizm_2025", "nfl_resurgence_2025", "nfl_score_1990",
  "nfl_select_2025", "nfl_signature-class_2025", "nfl_zenith_2023", "nfl_zenith_2024",
] as const;

const BRAND_WORDS = new Set(["topps", "panini", "upper", "deck", "bowman", "leaf", "fleer", "nfl", "football", "cards", "card"]);

/** Line slug of a set name: brand words dropped ("Topps Chrome Black" -> "chrome-black", "Donruss Optic" -> "optic"). */
export function lineSlug(setName: string): string {
  const words = setName.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  let rest = words.filter((w) => !BRAND_WORDS.has(w) && !/^(19|20)\d{2}$/.test(w));
  if (rest.length > 1 && rest[0] === "donruss" && rest[1] === "optic") rest = rest.slice(1);
  return rest.join("-");
}

/** cc product id for an app set, or null when the set does not map (report it, never guess). */
export function ccProductId(setName: string | null | undefined, year: number | null | undefined): string | null {
  if (!setName || !year) return null;
  const line = lineSlug(setName);
  if (!line) return null;
  const id = `nfl_${line}_${year}`;
  return (CC_NFL_PRODUCTS as readonly string[]).includes(id) ? id : null;
}
