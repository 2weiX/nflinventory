// The public parallel-naming table (data/parallel-names.json): reconciles how the checklist/odds page, SCP, eBay,
// the app and the cc catalog spell one parallel. Two names match when they are the same string once normalised, or
// when the table lists them under the SAME entry. Distinct entries never match (Gold Geometric is not Gold Wave).

import table from "../data/parallel-names.json" with { type: "json" };

export type ParallelEntry = {
  id: string;
  canonical: string;
  color: string;
  print_run: number;
  reviewed: boolean;
  names: Record<string, string[]>;
};

export const PARALLELS: ParallelEntry[] = table.parallels;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const BY_NAME = new Map<string, ParallelEntry>();
for (const e of PARALLELS) for (const list of Object.values(e.names)) for (const n of list) BY_NAME.set(norm(n), e);

/** The table entry a parallel name belongs to, in any naming system; null when the table does not know it. */
export function findParallel(name: string | null | undefined): ParallelEntry | null {
  return name ? BY_NAME.get(norm(name)) ?? null : null;
}

/** True when two parallel names denote the same parallel. A missing name is the base card; base matches only base. */
export function parallelsMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const isBase = (s: string | null | undefined) => !s || /^(base|none|)$/.test(norm(s));
  if (isBase(a) || isBase(b)) return isBase(a) && isBase(b);
  if (norm(a!) === norm(b!)) return true;
  const ea = findParallel(a), eb = findParallel(b);
  return !!ea && ea === eb;
}
