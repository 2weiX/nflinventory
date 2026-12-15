import assert from "node:assert/strict";
import { test } from "node:test";
import { interpretUpdate, saveNext, STALE_MESSAGE } from "./cardSave.ts";

test("saving an existing card stays on the card: no redirect", () => {
  assert.equal(saveNext(false, false), "stay");
});

test("Save & add another keeps its next-card redirect flow", () => {
  assert.equal(saveNext(false, true), "next-card");
  assert.equal(saveNext(true, true), "next-card");
});

test("saving a new card opens its saved page", () => {
  assert.equal(saveNext(true, false), "open-saved");
});

test("an applied update returns the stored row to refresh the view in place", () => {
  const out = interpretUpdate(null, [{ id: "c1", updated_at: "t2" }]);
  assert.deepEqual(out, { kind: "saved", row: { id: "c1", updated_at: "t2" } });
});

test("no row matched the loaded updated_at: conflict, not a silent overwrite", () => {
  assert.deepEqual(interpretUpdate(null, []), { kind: "conflict", message: STALE_MESSAGE });
  assert.equal(interpretUpdate(null, null).kind, "conflict");
});

test("a database error is passed through as an error", () => {
  assert.deepEqual(interpretUpdate({ message: "boom" }, null), { kind: "error", message: "boom" });
});
