// S21: verify the condition mapping in lib/ebayDraft.ts against eBay's live condition policy for the card category.
// The mapping was authored from memory; this reads eBay's own answer (Sell Metadata API getItemConditionPolicies)
// and reports every id the mapping uses that eBay does not list for CATEGORY_ID.

import { apiBase, appToken, type EbayConfig, type FetchLike } from "./ebayAuth.ts";
import { CATEGORY_ID, CONDITION, MARKETPLACE } from "./ebayDraft.ts";

export type ConditionPolicy = {
  categoryId: string;
  /** conditionId -> eBay's description, e.g. "2750" -> "Like New" */
  conditions: Map<string, string>;
  /** condition descriptor name -> allowed values, when the response carries descriptors (it may not) */
  descriptors: Map<string, string[]>;
};

/** Normalizes the metadata response; tolerant of the descriptor block being absent. */
export function parseConditionPolicy(body: unknown, categoryId = CATEGORY_ID): ConditionPolicy {
  const policies = (body as { itemConditionPolicies?: Record<string, unknown>[] } | null)?.itemConditionPolicies ?? [];
  const p = policies.find((x) => String(x.categoryId) === categoryId) ?? policies[0];
  const conditions = new Map<string, string>();
  for (const c of (p?.itemConditions as { conditionId?: unknown; conditionDescription?: unknown }[] | undefined) ?? []) {
    if (c.conditionId !== undefined) conditions.set(String(c.conditionId), String(c.conditionDescription ?? ""));
  }
  const descriptors = new Map<string, string[]>();
  for (const d of (p?.conditionDescriptors as { conditionDescriptorId?: unknown; conditionDescriptorValues?: { conditionDescriptorValueId?: unknown }[] }[] | undefined) ?? []) {
    if (d.conditionDescriptorId === undefined) continue;
    descriptors.set(String(d.conditionDescriptorId), (d.conditionDescriptorValues ?? []).map((v) => String(v.conditionDescriptorValueId)));
  }
  return { categoryId, conditions, descriptors };
}

/** Every disagreement between lib/ebayDraft.ts and eBay's policy, in plain words. Empty = the mapping holds. */
export function conditionMappingProblems(policy: ConditionPolicy): string[] {
  const problems: string[] = [];
  if (!policy.conditions.size) return [`eBay listed no conditions for category ${policy.categoryId}: the answer could not be read`];
  for (const [kind, c] of Object.entries(CONDITION)) {
    if (!policy.conditions.has(c.id)) problems.push(`${kind}: condition ${c.id} (${c.enum}) is not allowed in category ${policy.categoryId}; eBay allows ${[...policy.conditions.keys()].join(", ")}`);
  }
  // descriptor ids the mapping sends: only checkable when eBay's answer includes descriptors
  if (policy.descriptors.size) {
    for (const [name, value] of [["40001", "400010"], ["27501", "275010"], ["27502", "275020"]] as const) {
      const allowed = policy.descriptors.get(name);
      if (!allowed) problems.push(`condition descriptor ${name} is not offered in category ${policy.categoryId}`);
      else if (!allowed.includes(value)) problems.push(`condition descriptor ${name} has no value ${value}; eBay allows ${allowed.join(", ")}`);
    }
  }
  return problems;
}

/** Reads the live policy with an application token. Throws on any transport or HTTP failure. */
export async function fetchConditionPolicy(cfg: EbayConfig, f: FetchLike = fetch, categoryId = CATEGORY_ID): Promise<ConditionPolicy> {
  const { accessToken } = await appToken(cfg, f);
  const res = await f(`${apiBase(cfg)}/sell/metadata/v1/marketplace/${MARKETPLACE}/get_item_condition_policies?filter=${encodeURIComponent(`categoryIds:{${categoryId}}`)}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`eBay condition policy lookup failed (${res.status})`);
  return parseConditionPolicy(await res.json(), categoryId);
}
