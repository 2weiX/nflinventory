// Merging a front read with its back read. The BACK is the authority for the identity fields
// (player, year, set, number); a front read never overwrites it. Where the front says something
// different, a read_mismatch flag surfaces it instead of silently picking a side.
import type { ReviewForm } from "./scanReview.ts";

const IDENTITY = ["year", "brand", "set_name", "player_names", "card_number"] as const;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function mergeBackAuthority(front: ReviewForm, back: ReviewForm): { form: ReviewForm; mismatches: string[] } {
  const pick = <K extends keyof ReviewForm>(k: K): ReviewForm[K] => {
    const b = back[k], f = front[k];
    return (typeof b === "boolean" ? b || f : b || f) as ReviewForm[K];
  };
  const form = {} as ReviewForm;
  for (const k of Object.keys(back) as (keyof ReviewForm)[]) (form as Record<string, unknown>)[k] = pick(k);
  const mismatches: string[] = [];
  for (const k of IDENTITY) {
    if (front[k] && back[k] && norm(String(front[k])) !== norm(String(back[k]))) {
      mismatches.push(`read_mismatch: ${k} front "${front[k]}" vs back "${back[k]}" (back kept)`);
    }
  }
  return { form, mismatches };
}
