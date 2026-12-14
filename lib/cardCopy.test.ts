import assert from "node:assert/strict";
import { test } from "node:test";
import { duplicateCardRow, saleRollbackMessage } from "./cardCopy.ts";

test("duplicating a sold card yields a fresh in-stock row without the original's identity", () => {
  const sold = { id: "c1", user_id: "u1", created_at: "t0", updated_at: "t1", player_names: "A B", card_number: "9", status: "sold", lot_id: "L1", cost_cents: 500 };
  const copy = duplicateCardRow(sold) as Record<string, unknown>;
  assert.equal(copy.status, "in_stock");
  assert.equal(copy.lot_id, null);
  for (const k of ["id", "user_id", "created_at", "updated_at"]) assert.ok(!(k in copy), `${k} must not be copied`);
  assert.equal(copy.player_names, "A B");
  assert.equal(copy.cost_cents, 500);
});

test("a failed sale rollback is named, not swallowed", () => {
  assert.equal(saleRollbackMessage("boom", null), "Could not mark the card sold: boom");
  assert.match(saleRollbackMessage("boom", "rls denied"), /could not be undone \(rls denied\)/);
});
