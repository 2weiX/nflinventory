"""Card detection and cropping for flatbed scans of trading cards.

Method: known-size rectangle fit. A card is a rectangle of known physical size
(default 2.5 x 3.5 in). For each angle and each orientation, compute how well the
four sides of such a rectangle are supported by straight edges in the image.
This finds the CARD edge, not the edge of the sleeve / toploader / magnetic holder,
and it works when holders touch each other.
"""
import math
import cv2
import numpy as np

DET_DPI = 100.0          # resolution of the coarse search
SOFT_K = 2.0             # half-saturation of side strength (grey levels per pixel)
MIN_SCORE_2 = 7.0        # accept threshold of the second pass (no ring penalty)
MIN_CONTENT_STD = 6.0    # a card is not a blank area
MIN_SCORE = 5.0          # accept threshold for a detection
RING = 4                 # px (at DET_DPI) outside the side where the "ring" is sampled
RING_T0, RING_L = 1.0, 3.0
BORDER_SIDE = 5.0        # neutral strength for a side that lies outside the scan
PAD_IN = 0.6             # padding around the scan, inches


def _grad(img):
    f = cv2.GaussianBlur(img, (0, 0), 1.0).astype(np.float32)
    gx = cv2.Sobel(f, cv2.CV_32F, 1, 0, ksize=3) / 8
    gy = cv2.Sobel(f, cv2.CV_32F, 0, 1, ksize=3) / 8
    return gx, gy


def _soft(s):
    """Compress edge strength to 0..10 so that a faint but straight edge (white card on a
    clear holder) counts almost as much as a strong edge."""
    return 10.0 * s / (s + SOFT_K)


def rect_score(img, w, h, valid, nseg=4):
    """Score map: value at (y, x) = quality of a w x h rectangle with top-left (x, y).

    Side strength = |sum of SIGNED gradient along the side| (texture cancels, a real
    edge adds up), computed in nseg segments, capped, then averaged.
    Ring penalty = image texture parallel to the side just outside the rectangle
    (outside a card there is only plain holder / background).
    valid = mask of pixels inside the original scan (0 in the padding).
    """
    gx, gy = _grad(img)
    H, W = img.shape[:2]
    inset = int(0.06 * min(w, h))            # ignore the rounded corners
    hi, wi = h - 2 * inset, w - 2 * inset
    ny, nx = H - h + 1, W - w + 1
    if ny <= 0 or nx <= 0:
        return None
    seg_v, seg_h = hi // nseg, wi // nseg
    iv = np.cumsum(np.pad(gx, ((1, 0), (0, 0), (0, 0))), axis=0)
    ih = np.cumsum(np.pad(gy, ((0, 0), (1, 0), (0, 0))), axis=1)
    Vs = np.zeros((H - hi + 1, W), np.float32)
    Hs = np.zeros((H, W - wi + 1), np.float32)
    for k in range(nseg):
        a = k * seg_v
        s = iv[a + seg_v:H + 1][:H - hi + 1] - iv[a:H + 1][:H - hi + 1]
        Vs += _soft(np.abs(s).max(axis=2) / seg_v)
        a = k * seg_h
        s = ih[:, a + seg_h:W + 1][:, :W - wi + 1] - ih[:, a:W + 1][:, :W - wi + 1]
        Hs += _soft(np.abs(s).max(axis=2) / seg_h)
    Vs /= nseg
    Hs /= nseg
    # sides outside the scan area get a neutral value (card cut off by the scan border)
    vfrac = cv2.blur(valid.astype(np.float32), (1, hi), anchor=(0, 0))[:H - hi + 1]
    hfrac = cv2.blur(valid.astype(np.float32), (wi, 1), anchor=(0, 0))[:, :W - wi + 1]
    Vout, Hout = vfrac < 0.5, hfrac < 0.5
    Vs = np.where(Vout, BORDER_SIDE, Vs)
    Hs = np.where(Hout, BORDER_SIDE, Hs)
    left, right = Vs[inset:inset + ny, 0:nx], Vs[inset:inset + ny, w - 1:w - 1 + nx]
    top, bot = Hs[0:ny, inset:inset + nx], Hs[h - 1:h - 1 + ny, inset:inset + nx]
    st = np.stack([left, right, top, bot])
    vf = valid.astype(np.float32)             # no texture in the padding
    ay = cv2.blur(np.abs(gy).max(axis=2) * vf, (3, 1))
    ax = cv2.blur(np.abs(gx).max(axis=2) * vf, (1, 3))
    iy = np.cumsum(np.pad(ay, ((1, 0), (0, 0))), axis=0)
    ix = np.cumsum(np.pad(ax, ((0, 0), (1, 0))), axis=1)
    RV = (iy[hi:H + 1] - iy[0:H - hi + 1]) / hi
    RH = (ix[:, wi:W + 1] - ix[:, 0:W - wi + 1]) / wi
    o = RING
    RVp = np.pad(RV, ((0, 0), (o, o)), mode='edge')
    RHp = np.pad(RH, ((o, o), (0, 0)), mode='edge')
    ring = np.stack([RVp[inset:inset + ny, 0:nx],
                     RVp[inset:inset + ny, w - 1 + 2 * o:w - 1 + 2 * o + nx],
                     RHp[0:ny, inset:inset + nx],
                     RHp[h - 1 + 2 * o:h - 1 + 2 * o + ny, inset:inset + nx]])
    pen = np.clip(ring - RING_T0, 0, None).sum(axis=0) * RING_L
    base = st.mean(axis=0) * 0.65 + st.min(axis=0) * 0.35
    n_out = (Vout[inset:inset + ny, 0:nx].astype(np.uint8) + Vout[inset:inset + ny, w - 1:w - 1 + nx] +
             Hout[0:ny, inset:inset + nx] + Hout[h - 1:h - 1 + ny, inset:inset + nx])
    base = np.where(n_out >= 2, -99.0, base)   # at most one side can be outside the scan
    return base - pen, base


def _overlap(a, b):
    r1 = ((a['cx'], a['cy']), (a['w'], a['h']), -a['angle'])
    r2 = ((b['cx'], b['cy']), (b['w'], b['h']), -b['angle'])
    ret, pts = cv2.rotatedRectangleIntersection(r1, r2)
    if ret == 0 or pts is None or len(pts) < 3:
        return 0.0
    return cv2.contourArea(pts) / min(a['w'] * a['h'], b['w'] * b['h'])


def _has_content(gray, c):
    mask = np.zeros(gray.shape, np.uint8)
    box = cv2.boxPoints(((c['cx'], c['cy']), (c['w'] * 0.9, c['h'] * 0.9), -c['angle']))
    cv2.fillConvexPoly(mask, box.astype(np.int32), 1)
    return float(gray[mask > 0].std()) > MIN_CONTENT_STD


def detect_cards(scan, dpi, sizes_in=((2.5, 3.5),), angles=np.arange(-8, 8.01, 1.0)):
    """Return list of card rectangles in full-resolution scan coordinates.

    Each: dict(cx, cy, w, h, angle, score, cut_off). angle in degrees: the scan must be
    rotated by `angle` (counter-clockwise, OpenCV convention) to make the card axis-aligned.
    """
    s = DET_DPI / dpi
    small = cv2.resize(scan, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
    pad = int(PAD_IN * DET_DPI)
    img = cv2.copyMakeBorder(small, pad, pad, pad, pad, cv2.BORDER_REPLICATE)
    valid = np.zeros(img.shape[:2], np.uint8)
    valid[pad:-pad, pad:-pad] = 1
    H, W = img.shape[:2]
    cands, cands2 = [], []
    for ang in angles:
        M = cv2.getRotationMatrix2D((W / 2, H / 2), float(ang), 1.0)
        rot = cv2.warpAffine(img, M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        val = cv2.warpAffine(valid, M, (W, H), flags=cv2.INTER_NEAREST)
        Mi = cv2.invertAffineTransform(M)
        for (a, b) in sizes_in:
            for (wi_, hi_) in ((a, b), (b, a)):
                w, h = int(round(wi_ * DET_DPI)), int(round(hi_ * DET_DPI))
                r = rect_score(rot, w, h, val)
                if r is None:
                    continue
                for sc, thr, lst in ((r[0], MIN_SCORE, cands), (r[1], MIN_SCORE_2, cands2)):
                    peak = (sc == cv2.dilate(sc, np.ones((15, 15)))) & (sc > thr)
                    for y, x in zip(*np.where(peak)):
                        ox, oy = Mi @ np.array([x + w / 2, y + h / 2, 1.0])
                        lst.append(dict(score=float(sc[y, x]), cx=ox, cy=oy, w=w, h=h, angle=float(ang)))
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    keep = []
    # pass 1: candidates with ring penalty. pass 2: strong candidates without the penalty
    # (halves of an open booklet card have printed card area directly outside one side).
    for lst in (cands, cands2):
        lst.sort(key=lambda c: -c['score'])
        for c in lst:                         # greedy non-maximum suppression
            if all(_overlap(c, k) < 0.15 for k in keep) and _has_content(gray, c):
                keep.append(c)
    out = []
    for c in keep:
        box = cv2.boxPoints(((c['cx'], c['cy']), (c['w'], c['h']), -c['angle']))
        e = 0.03 * DET_DPI                    # closer than 0.03 in to the scan border = cut off
        cut = bool((box[:, 0].min() < pad + e) or (box[:, 1].min() < pad + e) or
                   (box[:, 0].max() > W - pad - e) or (box[:, 1].max() > H - pad - e))
        out.append(dict(cx=(c['cx'] - pad) / s, cy=(c['cy'] - pad) / s, w=c['w'] / s, h=c['h'] / s,
                        angle=c['angle'], score=c['score'], cut_off=cut))
    return out


def merge_booklets(scan, cards, dpi):
    """Two refined detections are one open booklet card if they are aligned, the gap between
    them is small, and the long sides CONTINUE through the gap (the spine is card material).
    Two separate cards in holders do not pass: there is only clear plastic at that position."""
    used, out = set(), []
    for i, a in enumerate(cards):
        if i in used:
            continue
        for j, b in enumerate(cards):
            if j <= i or j in used or abs(a['angle'] - b['angle']) > 0.65:
                continue
            if abs(a['w'] - b['w']) > 0.04 * dpi or abs(a['h'] - b['h']) > 0.04 * dpi:
                continue
            t = math.radians(-a['angle'])
            dx, dy = b['cx'] - a['cx'], b['cy'] - a['cy']
            u = dx * math.cos(t) + dy * math.sin(t)       # offset along the card's own x axis
            v = -dx * math.sin(t) + dy * math.cos(t)      # offset along the card's own y axis
            gap, tol = 0.40 * dpi, 0.05 * dpi
            if -tol <= abs(u) - a['w'] < gap and abs(v) < tol:
                m = dict(a, cx=(a['cx'] + b['cx']) / 2, cy=(a['cy'] + b['cy']) / 2, w=abs(u) + a['w'])
                axis = 'x'
            elif -tol <= abs(v) - a['h'] < gap and abs(u) < tol:
                m = dict(a, cx=(a['cx'] + b['cx']) / 2, cy=(a['cy'] + b['cy']) / 2, h=abs(v) + a['h'])
                axis = 'y'
            else:
                continue
            if not _spine_continues(scan, dpi, m, a, axis):
                continue
            m.update(score=min(a['score'], b['score']), cut_off=a['cut_off'] or b['cut_off'], booklet=True)
            used.add(j)
            a = m
            break
        out.append(a)
    return out


def _spine_continues(scan, dpi, m, half, axis):
    """True if the two long side lines of the halves go on through the gap, at the same
    position (+- 0.015 in) and with at least half of the edge strength they have on a half."""
    s = 200.0 / dpi
    mar = 0.1 * dpi
    patch, _ = _extract(scan, m['cx'], m['cy'], m['w'], m['h'], m['angle'], s, margin=mar)
    if axis == 'x':                                  # halves side by side -> turn to stacked
        patch = cv2.rotate(patch, cv2.ROTATE_90_CLOCKWISE)
        full, part, width = m['w'], half['w'], m['h']
    else:
        full, part, width = m['h'], half['h'], m['w']
    gx, _ = _grad(patch)
    mm = int(mar * s)
    g0, g1 = mm + int(part * s), mm + int((full - part) * s)      # rows of the gap
    if g1 - g0 < 4:
        return True
    r = int(round(0.015 * 200))
    ok = True
    for col in (mm, mm + int(width * s)):
        in_gap = (np.abs(gx[g0 + 2:g1 - 2].sum(axis=0)).max(axis=1) / (g1 - g0 - 4))[col - r:col + r + 1].max()
        h0, h1 = mm + int(0.1 * part * s), mm + int(0.9 * part * s)
        on_half = (np.abs(gx[h0:h1].sum(axis=0)).max(axis=1) / (h1 - h0))[col - r:col + r + 1].max()
        ok = ok and in_gap > 2.0 and in_gap > 0.5 * on_half
    return ok


def _extract(scan, cx, cy, w, h, angle, out_scale=1.0, margin=0):
    """Rotate about the card centre and cut a (w+2m) x (h+2m) window."""
    ow, oh = int(round((w + 2 * margin) * out_scale)), int(round((h + 2 * margin) * out_scale))
    M = cv2.getRotationMatrix2D((cx, cy), angle, out_scale)
    M[0, 2] += ow / 2 - cx
    M[1, 2] += oh / 2 - cy
    return cv2.warpAffine(scan, M, (ow, oh), flags=cv2.INTER_AREA if out_scale < 1 else cv2.INTER_CUBIC,
                          borderMode=cv2.BORDER_CONSTANT, borderValue=(255, 255, 255)), M


def _best_pair(p, start, size, r, tol, bonus_lo=None, bonus_hi=None):
    """Find positions (a, b) of two opposite sides: a in start +- r, b - a = size +- tol.
    p = edge strength profile (0..10). bonus_* = corner terms for the low / high side."""
    n = len(p)
    lo = p if bonus_lo is None else p + bonus_lo
    hi = p if bonus_hi is None else p + bonus_hi
    a = np.arange(max(0, start - r), min(n - 1, start + r) + 1)
    best = (-1e9, start, start + int(size))
    for d in range(int(size * (1 - tol)), int(size * (1 + tol)) + 1):
        ok = a + d < n
        if not ok.any():
            break
        v = lo[a[ok]] + hi[a[ok] + d]
        i = int(np.argmax(v))
        if v[i] > best[0]:
            best = (float(v[i]), int(a[ok][i]), int(a[ok][i] + d))
    return best


def _corner_terms(g_perp, line_a, line_b, e1, e2, kappa=0.5):
    """Corner rule: the two sides that run ACROSS the wanted pair (rows line_a, line_b of the
    perpendicular gradient) must exist just inside the corner and must stop just outside it.
    Returns (bonus_lo, bonus_hi) per position along the profile axis."""
    n = g_perp.shape[1]
    lo, hi = np.zeros(n, np.float32), np.zeros(n, np.float32)
    L = e2 - e1
    for row in (line_a, line_b):
        band = g_perp[max(0, row - 1):row + 2].sum(axis=0)              # signed, n x channels
        cs = np.cumsum(np.pad(band, ((1, 0), (0, 0))), axis=0)
        seg = np.zeros(n + 1, np.float32)                                # seg[c] = strength of [c, c+L)
        seg[:n - L + 1] = _soft(np.abs(cs[L:] - cs[:-L]).max(axis=1) / (3.0 * L))
        idx = np.arange(n)
        right_of = seg[np.clip(idx + e1, 0, n)]                          # segment just right of c
        left_of = seg[np.clip(idx - e2, 0, n)]                           # segment just left of c
        lo += kappa * (right_of - left_of)        # low side: edge inside (right), no edge outside (left)
        hi += kappa * (left_of - right_of)
    return lo, hi


def refine_card(scan, dpi, c, ref_dpi=300.0, narrow_in=0.06, wide_in=0.40, size_tol=0.015):
    """Fine fit at ref_dpi. For small angle changes: find the best (left, right) and
    (top, bottom) side pairs whose distance agrees with the coarse card size. The corner rule
    removes the typical error: a box that is moved along one axis because one true side is
    faint and a design line or a holder edge is stronger."""
    s = ref_dpi / dpi
    m = (wide_in + 0.08) * dpi
    mm = int(round(m * s))
    cw, ch = c['w'] * s, c['h'] * s
    ins = int(0.08 * min(cw, ch))
    e1, e2 = int(0.03 * ref_dpi), int(0.13 * ref_dpi)
    rn, rw = int(narrow_in * ref_dpi), int(wide_in * ref_dpi)
    best = None
    for da in (-0.6, -0.4, -0.2, 0.0, 0.2, 0.4, 0.6):
        patch, M = _extract(scan, c['cx'], c['cy'], c['w'], c['h'], c['angle'] + da, s, margin=m)
        gx, gy = _grad(patch)
        ph, pw = patch.shape[:2]

        def prof_x(y0, y1):      # strength of vertical edges, per column, rows y0..y1
            return _soft(np.abs(gx[y0 + ins:y1 - ins].sum(axis=0)).max(axis=1) / max(1, y1 - y0 - 2 * ins))

        def prof_y(x0, x1):
            return _soft(np.abs(gy[:, x0 + ins:x1 - ins].sum(axis=1)).max(axis=1) / max(1, x1 - x0 - 2 * ins))
        x0, x1 = mm, mm + int(cw)
        _, y0, y1 = _best_pair(prof_y(x0, x1), mm, ch, rn, size_tol)
        for _ in range(2):
            blo, bhi = _corner_terms(gy, y0, y1, e1, e2)
            vx, x0, x1 = _best_pair(prof_x(y0, y1), mm, cw, rw, size_tol, blo, bhi)
            blo, bhi = _corner_terms(np.transpose(gx, (1, 0, 2)), x0, x1, e1, e2)
            vy, y0, y1 = _best_pair(prof_y(x0, x1), mm, ch, rw, size_tol, blo, bhi)
        if best is None or vx + vy > best[0]:
            Mi = cv2.invertAffineTransform(M)
            ncx, ncy = Mi @ np.array([(x0 + x1) / 2 + 0.5, (y0 + y1) / 2 + 0.5, 1.0])
            best = (vx + vy, dict(c, cx=float(ncx), cy=float(ncy), w=(x1 - x0) / s, h=(y1 - y0) / s,
                                  angle=c['angle'] + da, fit=round(float(vx + vy), 1)))
    return best[1]


FIT_MIN = 45.0           # refine fit below this = suspect (correct boxes: 46.7 and more in the tests)


def refine_all(scan, dpi, cards):
    """Refine each card. If the fit of a card is low, the coarse position was possibly more than
    0.4 in off (white card in a clear holder: a holder edge was taken as card edge). Then start
    the refinement again from positions moved by 0.35 and 0.7 in along each axis, and keep the
    best fit that does not overlap an other card. A card that stays below FIT_MIN gets
    low_fit = True (the caller sets a flag)."""
    out = []
    for c in cards:
        # Several starts: the alternating search of refine_card can stop at a wrong position
        # when it starts 0.15 in or more from the card. Take an other start only if its fit is
        # clearly better (3.0 or more) and its result is within 0.25 in of the coarse box.
        # (A small gain far from the coarse box was a wrong position in the tests.)
        best = refine_card(scan, dpi, c)
        for dx, dy in ((0.17, 0), (-0.17, 0), (0, 0.17), (0, -0.17)):
            t = refine_card(scan, dpi, dict(c, cx=c['cx'] + dx * dpi, cy=c['cy'] + dy * dpi))
            near = max(abs(t['cx'] - c['cx']), abs(t['cy'] - c['cy'])) <= 0.25 * dpi
            if near and t['fit'] > best['fit'] + 3.0:      # clear gain, and near the coarse box
                best = t
        out.append(best)
    for i, r in enumerate(out):
        if r['fit'] >= FIT_MIN:
            continue
        c = cards[i]
        w, h = (3.5 * dpi, 2.5 * dpi) if c['w'] > c['h'] else (2.5 * dpi, 3.5 * dpi)
        if abs(c['w'] * c['h'] - w * h) > 0.1 * w * h:        # not a standard card: keep
            w, h = c['w'], c['h']
        best = r
        for dx in (-0.7, -0.35, 0.0, 0.35, 0.7):
            for dy in (-0.7, -0.35, 0.0, 0.35, 0.7):
                if dx == 0 and dy == 0:
                    continue
                seed = dict(c, cx=c['cx'] + dx * dpi, cy=c['cy'] + dy * dpi, w=w, h=h)
                t = refine_card(scan, dpi, seed)
                if t['fit'] > best['fit'] and all(_overlap(t, o) < 0.15 for j, o in enumerate(out) if j != i):
                    best = t
        best['low_fit'] = best['fit'] < FIT_MIN
        best['moved_by_retry'] = best is not r
        out[i] = best
    return out


def crop_card(scan, c, margin_px=6):
    """Axis-aligned crop of the card (still in scan orientation, deskewed)."""
    img, _ = _extract(scan, c['cx'], c['cy'], c['w'], c['h'], c['angle'], 1.0, margin=margin_px)
    return img
