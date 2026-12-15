import { test } from "node:test";
import assert from "node:assert/strict";
import { conditionMappingProblems, fetchConditionPolicy, parseConditionPolicy } from "./ebayConditions.ts";
import { ebayConfig } from "./ebayAuth.ts";

const policy = (ids: string[], descriptors?: unknown) => ({
  itemConditionPolicies: [{
    categoryId: "261328",
    itemConditions: ids.map((conditionId) => ({ conditionId, conditionDescription: `c${conditionId}` })),
    ...(descriptors ? { conditionDescriptors: descriptors } : {}),
  }],
});

test("the mapping passes a policy that lists both condition ids", () => {
  assert.deepEqual(conditionMappingProblems(parseConditionPolicy(policy(["2750", "4000", "7000"]))), []);
});

test("a condition id eBay does not list is reported, naming what eBay allows", () => {
  const p = conditionMappingProblems(parseConditionPolicy(policy(["2750", "3000"])));
  assert.equal(p.length, 1);
  assert.match(p[0], /ungraded: condition 4000 \(USED_VERY_GOOD\)/);
  assert.match(p[0], /2750, 3000/);
});

test("descriptors are checked when the answer carries them, and a wrong value is caught", () => {
  const d = (name: string, values: string[]) => ({ conditionDescriptorId: name, conditionDescriptorValues: values.map((v) => ({ conditionDescriptorValueId: v })) });
  const ok = [d("40001", ["400010", "400011"]), d("27501", ["275010"]), d("27502", ["275020"])];
  assert.deepEqual(conditionMappingProblems(parseConditionPolicy(policy(["2750", "4000"], ok))), []);
  const bad = [d("40001", ["400011"]), d("27501", ["275010"]), d("27502", ["275020"])];
  assert.match(conditionMappingProblems(parseConditionPolicy(policy(["2750", "4000"], bad)))[0], /40001 has no value 400010/);
});

test("an unreadable answer is a problem, never a silent pass", () => {
  assert.equal(conditionMappingProblems(parseConditionPolicy({})).length, 1);
});

// Live check against eBay's sandbox. Runs only where sandbox keys are present (the harness); `npm test`
// elsewhere skips it. Run it before the first real draft and whenever lib/ebayDraft.ts's CONDITION changes.
const cfg = ebayConfig(process.env);
test("live: the condition mapping holds against the sandbox condition policy for category 261328", { skip: !cfg || !cfg.sandbox ? "needs EBAY_CLIENT_ID/EBAY_CLIENT_SECRET/EBAY_RUNAME and EBAY_ENV=sandbox" : false }, async () => {
  const live = await fetchConditionPolicy(cfg!);
  assert.deepEqual(conditionMappingProblems(live), []);
});
