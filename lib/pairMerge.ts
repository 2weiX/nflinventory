// Merging a front read with its back read. The BACK is the authority for year/brand/set/number
// (that text is printed on the back). PLAYER NAMES are the exception, owner ruling 16 Dec: a
// card's back text legitimately names OTHER players (stats lines, checklist blurbs), so a back
// read that disagrees with the front's player is far more often the WRONG PAIR than the right
// identity - the front shows the actual card. On a player_names conflict the FRONT is kept and
// the read_mismatch flag says so; the owner corrects by hand if the front read was wrong.
import type { ReviewForm } from "./scanReview.ts";

const IDENTITY = ["year", "brand", "set_name", "card_number"] as const;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function mergeBackAuthority(front: ReviewForm, back: ReviewForm): { form: ReviewForm; mismatches: string[] } {
  const pick = <K extends keyof ReviewForm>(k: K): ReviewForm[K] => {
    const b = back[k], f = front[k];
    return (typeof b === "boolean" ? b || f : b || f) as ReviewForm[K];
  };
  const form = {} as ReviewForm;
  for (const k of Object.keys(back) as (keyof ReviewForm)[]) (form as Record<string, unknown>)[k] = pick(k);
  // the front wins the player, always: the front read is the card's actual player
  if (front.player_names?.trim()) form.player_names = front.player_names;
  const mismatches: string[] = [];
  if (front.player_names && back.player_names && norm(front.player_names) !== norm(back.player_names)) {
    mismatches.push(`read_mismatch: player_names front "${front.player_names}" vs back "${back.player_names}" (front kept)`);
  }
  for (const k of IDENTITY) {
    if (front[k] && back[k] && norm(String(front[k])) !== norm(String(back[k]))) {
      mismatches.push(`read_mismatch: ${k} front "${front[k]}" vs back "${back[k]}" (back kept)`);
    }
  }
  return { form, mismatches };
}
