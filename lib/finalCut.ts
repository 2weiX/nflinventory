// WP7: the final per-card photo is cut from the ORIGINAL dropped file, not from the
// downscaled work copy. The harness locates cards on the work copy (pixel coordinates of
// that copy); this module turns one measured box into a canvas recipe for the original.
// Pure geometry only - the page does the drawing (it needs a canvas).
//
// Conventions (harness geometry.py): `angle` is the rotation, counter-clockwise (OpenCV),
// that makes the card axis-aligned. On a canvas ccw is a NEGATIVE angle (the WP5 rule), and
// turns_ccw quarter-turns are applied after the angle, the same way.

export type CutBox = { cx: number; cy: number; w: number; h: number; angle: number };

/** What the page needs to cut one card: where it is on the work copy and how big that copy was. */
export type CutSpec = { fileName: string; box: CutBox; workW: number; workH: number };

export type CutPlan = {
  /** the output canvas size (after the quarter-turns) */
  outW: number; outH: number;
  /** canvas ops, in order: translate(outW/2, outH/2); rotate(theta); translate(-srcCx, -srcCy); drawImage(original, 0, 0) */
  theta: number;
  srcCx: number; srcCy: number;
  /** original px per work px */
  scale: number;
};

export type CutResult = { ok: true; plan: CutPlan } | { ok: false; flag: string };

/** Work and original must be the same picture at two sizes: the two axis ratios agree within 1 %. */
const MAX_RATIO_SKEW = 0.01;

/** The recipe for cutting one card from the original, or a flag naming why it cannot be done
 * (the caller keeps the harness crop and shows the flag - a crop is never invented). */
export function planFinalCut(spec: CutSpec, origW: number, origH: number, turnsCcw: number): CutResult {
  const { box, workW, workH } = spec;
  const nums = [box.cx, box.cy, box.w, box.h, box.angle, workW, workH, origW, origH];
  if (nums.some((n) => typeof n !== "number" || !Number.isFinite(n))) return { ok: false, flag: "final_photo_unavailable: box incomplete" };
  if (workW <= 0 || workH <= 0 || origW <= 0 || origH <= 0 || box.w <= 0 || box.h <= 0) return { ok: false, flag: "final_photo_unavailable: empty size" };
  const sx = origW / workW, sy = origH / workH;
  if (Math.abs(sx - sy) / Math.max(sx, sy) > MAX_RATIO_SKEW) return { ok: false, flag: "final_photo_unavailable: original and work copy differ in shape" };
  const scale = sx;
  const t = ((Math.round(turnsCcw) % 4) + 4) % 4;
  const w = Math.round(box.w * scale), h = Math.round(box.h * scale);
  const swap = t % 2 === 1;
  return {
    ok: true,
    plan: {
      outW: swap ? h : w, outH: swap ? w : h,
      theta: -(box.angle * Math.PI / 180) - t * Math.PI / 2,
      srcCx: box.cx * scale, srcCy: box.cy * scale,
      scale,
    },
  };
}
