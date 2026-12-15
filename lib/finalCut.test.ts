import { test } from "node:test";
import assert from "node:assert/strict";
import { planFinalCut, type CutSpec } from "./finalCut.ts";

const spec: CutSpec = { fileName: "a.jpg", workW: 1000, workH: 1400, box: { cx: 300, cy: 400, w: 250, h: 350, angle: 0 } };

test("scales the box by original/work and keeps the card upright at angle 0", () => {
  const r = planFinalCut(spec, 3000, 4200, 0);
  assert.ok(r.ok);
  assert.equal(r.plan.scale, 3);
  assert.deepEqual([r.plan.outW, r.plan.outH], [750, 1050]);
  assert.deepEqual([r.plan.srcCx, r.plan.srcCy], [900, 1200]);
  assert.equal(r.plan.theta, -0);
});

test("angle is a negative canvas rotation (ccw), turns add further ccw quarter-turns", () => {
  const r = planFinalCut({ ...spec, box: { ...spec.box, angle: 2 } }, 1000, 1400, 1);
  assert.ok(r.ok);
  assert.ok(Math.abs(r.plan.theta - (-(2 * Math.PI / 180) - Math.PI / 2)) < 1e-12);
  assert.deepEqual([r.plan.outW, r.plan.outH], [350, 250]); // odd turns swap the canvas
});

test("turns wrap modulo 4, negatives included", () => {
  const a = planFinalCut(spec, 1000, 1400, 4), b = planFinalCut(spec, 1000, 1400, -1), c = planFinalCut(spec, 1000, 1400, 3);
  assert.ok(a.ok && b.ok && c.ok);
  assert.equal(a.plan.theta, -0);
  assert.equal(b.plan.theta, c.plan.theta);
  assert.deepEqual([a.plan.outW, a.plan.outH], [250, 350]);
});

test("an original of a different shape is flagged, never cut", () => {
  const r = planFinalCut(spec, 3000, 3000, 0);
  assert.ok(!r.ok);
  assert.match(r.flag, /^final_photo_unavailable/);
});

test("missing or non-finite box fields are flagged", () => {
  const r = planFinalCut({ ...spec, box: { ...spec.box, cx: NaN } }, 1000, 1400, 0);
  assert.ok(!r.ok);
  const z = planFinalCut({ ...spec, box: { ...spec.box, w: 0 } }, 1000, 1400, 0);
  assert.ok(!z.ok);
});

test("small rounding of the downscale (1 px) still cuts", () => {
  assert.ok(planFinalCut(spec, 3001, 4200, 0).ok);
});
