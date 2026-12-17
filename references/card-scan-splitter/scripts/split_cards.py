#!/usr/bin/env python3
"""Split flatbed scans of trading cards into one upright front image and one upright back
image for each card.

Usage:  python3 split_cards.py <scan_folder> <output_folder> [--dpi 600] [--jobs 2]

Output: <output>/<pair>_<n>_front.jpg, <output>/<pair>_<n>_back.jpg, manifest.json,
        review/<pair>.jpg (contact sheet: each front above its back).
Needs:  opencv-python, numpy, scipy, pillow, pytesseract (+ tesseract binary).
"""
import argparse
import json
import os
import re
import sys
import multiprocessing
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np
from PIL import Image
from scipy.optimize import linear_sum_assignment

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import geometry as G  # noqa: E402

Image.MAX_IMAGE_PIXELS = None
EXTS = ('.jpg', '.jpeg', '.png', '.tif', '.tiff', '.bmp')
OCR_DPI = 200.0
MIN_BACK_CHARS = 25      # below this the back orientation is "not sure"
MIN_FRONT_CHARS = 8      # below this (and no name match) the front uses the flip rule


# ----------------------------------------------------------------------------- step 1: scans
def natural_key(name):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', name)]


def meta_dpi(path):
    """DPI from the file metadata, or None if it is missing or not plausible (below 150)."""
    try:
        d = float(Image.open(path).info.get('dpi')[0])
    except Exception:
        return None
    return d if d >= 150 else None


def read_scan(path):
    return cv2.cvtColor(np.array(Image.open(path).convert('RGB')), cv2.COLOR_RGB2BGR)


# ----------------------------------------------------------------------------- step 2: OCR
def ocr_words(gray):
    import pytesseract
    d = pytesseract.image_to_data(gray, config='--psm 11', output_type=pytesseract.Output.DICT)
    words = []
    for t, c in zip(d['text'], d['conf']):
        t = re.sub(r'[^A-Za-z]', '', t).upper()
        if len(t) >= 3 and float(c) >= 60:
            words.append(t)
    return words


def ocr_rotations(crop, dpi):
    """OCR the crop in the 4 rotations. Result[k] = words found after k x 90 deg CCW rotation."""
    g = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    g = cv2.resize(g, None, fx=OCR_DPI / dpi, fy=OCR_DPI / dpi, interpolation=cv2.INTER_AREA)
    return [ocr_words(np.ascontiguousarray(np.rot90(g, k))) for k in range(4)]


def process_scan(args):
    """Detect, refine, crop and OCR all cards of one scan. Runs in a worker process."""
    path, dpi, tmp = args
    scan = read_scan(path)
    if dpi is None:                       # no DPI known in the full batch: try common values and
        best = None                       # keep the one where the cards cover most of the scan
        for cand in (600.0, 300.0, 1200.0, 400.0):
            cards = G.detect_cards(scan, cand)
            cover = sum(c['w'] * c['h'] for c in cards) / float(scan.shape[0] * scan.shape[1])
            if best is None or cover > best[0]:
                best = (cover, cand, cards)
        _, dpi, cards = best
    else:
        cards = G.detect_cards(scan, dpi)
    cards = G.refine_all(scan, dpi, cards)
    cards = G.merge_booklets(scan, cards, dpi)
    out = []
    for i, c in enumerate(cards):
        crop = G.crop_card(scan, c, margin_px=int(round(0.01 * dpi)))
        p = os.path.join(tmp, f'{os.path.basename(path)}.{i}.png')
        cv2.imwrite(p, crop)
        rots = ocr_rotations(crop, dpi)
        out.append(dict(c, crop=p, words=rots, chars=[sum(len(w) for w in r) for r in rots]))
    return dict(path=path, name=os.path.basename(path), dpi=dpi, shape=scan.shape[:2], cards=out)


# ----------------------------------------------------------------------------- step 3: pair scans
def layout(scan):
    """Card centres in inches, relative to the centre of all cards."""
    pts = np.array([[c['cx'], c['cy']] for c in scan['cards']], float) / scan['dpi']
    return pts - (pts.min(axis=0) + pts.max(axis=0)) / 2 if len(pts) else pts


def match_positions(a_pts, b_pts):
    """Best one-to-one match for 3 possible relations between the two layouts."""
    res = {}
    for name, sx, sy in (('same', 1, 1), ('mirror_lr', -1, 1), ('mirror_tb', 1, -1)):
        cost = np.linalg.norm(a_pts[:, None, :] * [sx, sy] - b_pts[None, :, :], axis=2)
        r, c = linear_sum_assignment(cost)
        res[name] = (float(cost[r, c].mean()), list(zip(r.tolist(), c.tolist())))
    return res


def text_amount(scan):
    v = [max(c['chars']) for c in scan['cards']]
    return float(np.median(v)) if v else 0.0


def pair_scans(scans):
    """Scans are in capture order. Two neighbours are a pair if they have the same number of
    cards and the same layout. The scan with more text is the back."""
    pairs, lonely, i = [], [], 0
    while i < len(scans):
        a = scans[i]
        b = scans[i + 1] if i + 1 < len(scans) else None
        ok = b is not None and len(a['cards']) == len(b['cards']) and len(a['cards']) > 0
        if ok:
            m = match_positions(layout(a), layout(b))
            ok = min(v[0] for v in m.values()) < 0.75          # inches
        if ok:
            front, back = (a, b) if text_amount(a) <= text_amount(b) else (b, a)
            pairs.append((front, back))
            i += 2
        else:
            lonely.append(a)
            i += 1
    return pairs, lonely


# ----------------------------------------------------------------------------- step 4: match cards
def best_rot(card):
    return int(np.argmax(card['chars']))


def unique_words(cards, sel):
    """Words (4+ letters) that occur on only one card of the scan side: these identify a card."""
    sets = [set(w for w in sel(c) if len(w) >= 4) for c in cards]
    count = {}
    for s in sets:
        for w in s:
            count[w] = count.get(w, 0) + 1
    return [set(w for w in s if count[w] == 1) for s in sets]


def match_cards(front, back):
    fw_all = [set(w for r in c['words'] for w in r if len(w) >= 4) for c in front['cards']]
    bu = unique_words(back['cards'], lambda c: c['words'][best_rot(c)])
    m = match_positions(layout(front), layout(back))
    scored = []
    for name, (dist, pairs) in m.items():
        if dist > 0.75:
            continue
        hits = sum(len(fw_all[f] & bu[b]) for f, b in pairs)
        scored.append((hits, -dist - (0 if name == 'same' else 0.05), name, pairs))
    scored.sort(reverse=True)
    hits, _, name, pairs = scored[0]
    # conflict: a front shares 2 or more identifying words with a DIFFERENT back, and more than
    # with its own back. (One word is not enough: OCR noise.)
    conflicts = []
    for f, b in pairs:
        own = len(fw_all[f] & bu[b])
        other = max([len(fw_all[f] & bu[j]) for j in range(len(bu)) if j != b] or [0])
        if other >= 2 and other > own:
            conflicts.append(f)
    return name, pairs, hits, conflicts


# ----------------------------------------------------------------------------- step 5: orientation
def orient_pair(fc, bc):
    """Return (k_front, k_back, evidence_front, evidence_back). k = number of 90 deg CCW turns."""
    kb = best_rot(bc)
    back_ok = bc['chars'][kb] >= MIN_BACK_CHARS and bc['chars'][kb] >= 2 * sorted(bc['chars'])[-2]
    bwords = set(w for w in bc['words'][kb] if len(w) >= 4)
    score = []
    for k in range(4):
        match = sum(len(w) for w in fc['words'][k] if w in bwords)
        score.append(3 * match + fc['chars'][k])
    kf = int(np.argmax(score))
    matched = any(w in bwords for w in fc['words'][kf])
    front_ok = (matched or fc['chars'][kf] >= MIN_FRONT_CHARS) and score[kf] >= 2 * sorted(score)[-2]
    return kf, kb, ('ocr' if front_ok else None), ('ocr' if back_ok else None)


FRONT_WORDS = {'TOPPS', 'CHROME', 'BOWMAN', 'PANINI', 'PRIZM', 'DONRUSS', 'HERITAGE', 'ROOKIE', 'CARD',
               'AUTOGRAPH', 'AUTOGRAPHS', 'CERTIFIED', 'ISSUE', 'RELIC', 'PATCH', 'WIDE', 'RECEIVER',
               'QUARTERBACK', 'RUNNING', 'BACK', 'TIGHT', 'END', 'LINEBACKER', 'SAFETY', 'CORNERBACK'}


def deep_front_ocr(args):
    """Second try for a front with little text: 300 dpi, 3 image variants, 4 rotations.
    A word counts fully only if it is also on the back or is a usual card word."""
    crop_path, dpi, back_words = args
    img = cv2.imread(crop_path)
    f = 300.0 / dpi
    gray = cv2.resize(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
    variants = [gray, cv2.createCLAHE(3.0, (8, 8)).apply(gray),
                cv2.resize(img.min(axis=2), None, fx=f, fy=f, interpolation=cv2.INTER_AREA)]
    known = set(back_words) | FRONT_WORDS
    score = []
    for k in range(4):
        words = set()
        for v in variants:
            words |= set(ocr_words(np.ascontiguousarray(np.rot90(v, k))))
        score.append(sum(len(w) if w in known else (0.5 * len(w) if len(w) >= 4 else 0) for w in words))
    k = int(np.argmax(score))
    sure = score[k] >= 4 and score[k] >= 2 * sorted(score)[-2]
    return k, sure


def apply_flip_rule(all_items):
    """Fronts that are still not sure get their rotation from the flip rule.
    A person turns all cards the same way, so r = (kf + kb) mod 4 is constant for cards with the
    same design layout. r is learned from the sure cards, separately for cards with a portrait
    back and cards with a landscape back: first in the same scan pair, then in the full batch.
    Default: r = 0 (card turned like a book page)."""
    def votes(items, shape):
        v = [(it['kf'] + it['kb']) % 4 for it in items if it['ef'] and it['eb'] and it['bshape'] == shape]
        return max(set(v), key=v.count) if v else None
    flat = [it for items in all_items for it in items]
    for items in all_items:
        for it in items:
            if it['ef']:
                continue
            r = votes(items, it['bshape'])
            src = 'flip_rule'
            if r is None:
                r, src = votes(flat, it['bshape']), 'flip_rule_batch'
            if r is None:
                r, src = 0, 'guess'
            it['kf'] = (r - it['kb']) % 4
            it['ef'] = src if it['eb'] else 'guess'


def rotate_k(img, k):
    return np.ascontiguousarray(np.rot90(img, k))


# ----------------------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('scan_folder')
    ap.add_argument('output_folder')
    ap.add_argument('--dpi', type=float, default=None, help='scan resolution if the file metadata is wrong')
    ap.add_argument('--jobs', type=int, default=2)
    ap.add_argument('--quality', type=int, default=92)
    a = ap.parse_args()
    os.makedirs(a.output_folder, exist_ok=True)
    tmp = os.path.join(a.output_folder, '_tmp')
    rev = os.path.join(a.output_folder, 'review')
    os.makedirs(tmp, exist_ok=True)
    os.makedirs(rev, exist_ok=True)
    files = sorted([f for f in os.listdir(a.scan_folder) if f.lower().endswith(EXTS)], key=natural_key)
    paths = [os.path.join(a.scan_folder, f) for f in files]
    metas = [a.dpi or meta_dpi(p) for p in paths]
    known = [d for d in metas if d]
    common = max(set(known), key=known.count) if known else None   # scans of one batch have one DPI
    jobs = [(p, d or common, tmp) for p, d in zip(paths, metas)]
    cache = os.path.join(tmp, 'scans.json')
    if os.path.exists(cache):
        scans = json.load(open(cache))
    else:
        with ProcessPoolExecutor(a.jobs, mp_context=multiprocessing.get_context('spawn')) as ex:
            scans = list(ex.map(process_scan, jobs))
        json.dump(scans, open(cache, 'w'))
    for s in scans:
        print(f"{s['name']}: {len(s['cards'])} cards, dpi {s['dpi']:.0f}", flush=True)

    pairs, lonely = pair_scans(scans)
    manifest = dict(pairs=[], unpaired_scans=[s['name'] for s in lonely])
    all_items, meta = [], []
    for front, back in pairs:
        relation, cpairs, hits, conflicts = match_cards(front, back)
        items = []
        for f, b in cpairs:
            fc, bc = front['cards'][f], back['cards'][b]
            kf, kb, ef, eb = orient_pair(fc, bc)
            bh, bw = cv2.imread(bc['crop']).shape[:2]
            if kb % 2:
                bh, bw = bw, bh
            items.append(dict(f=f, b=b, kf=kf, kb=kb, ef=ef, eb=eb, fc=fc, bc=bc,
                              bshape='portrait' if bh >= bw else 'landscape'))
        all_items.append(items)
        meta.append((relation, hits, conflicts))
    # second OCR try for fronts that are not sure
    todo = [it for items, (front, back) in zip(all_items, pairs) for it in items if not it['ef']]
    jobs2 = [(it['fc']['crop'], front['dpi'], it['bc']['words'][it['kb']])
             for items, (front, back) in zip(all_items, pairs) for it in items if not it['ef']]
    if jobs2:
        with ProcessPoolExecutor(a.jobs, mp_context=multiprocessing.get_context('spawn')) as ex:
            for it, (k, sure) in zip(todo, ex.map(deep_front_ocr, jobs2)):
                if sure:
                    it['kf'], it['ef'] = k, 'ocr2'
    apply_flip_rule(all_items)

    for pi, ((front, back), items, (relation, hits, conflicts)) in enumerate(zip(pairs, all_items, meta), 1):
        items.sort(key=lambda it: (round(it['fc']['cx'] / front['dpi'] / 2.0), it['fc']['cy']))
        entry = dict(pair=pi, front_scan=front['name'], back_scan=back['name'], layout_relation=relation,
                     text_matches=hits, cards=[])
        tiles = []
        for ci, it in enumerate(items, 1):
            fimg = rotate_k(cv2.imread(it['fc']['crop']), it['kf'])
            bimg = rotate_k(cv2.imread(it['bc']['crop']), it['kb'])
            fn, bn = f'{pi:02d}_{ci}_front.jpg', f'{pi:02d}_{ci}_back.jpg'
            cv2.imwrite(os.path.join(a.output_folder, fn), fimg, [cv2.IMWRITE_JPEG_QUALITY, a.quality])
            cv2.imwrite(os.path.join(a.output_folder, bn), bimg, [cv2.IMWRITE_JPEG_QUALITY, a.quality])
            flags = []
            if it['fc']['cut_off'] or it['bc']['cut_off']:
                flags.append('card_touches_scan_border')
            if it['ef'] not in ('ocr', 'ocr2'):
                flags.append('front_orientation_' + it['ef'])
            if it['eb'] != 'ocr':
                flags.append('back_orientation_not_sure')
            if it['f'] in conflicts:
                flags.append('text_points_to_other_back')
            if hits == 0:
                flags.append('pairing_by_position_only')
            if it['fc'].get('booklet') or it['bc'].get('booklet'):
                flags.append('booklet')
            if min(it['fc']['score'], it['bc']['score']) < 6.5:
                flags.append('weak_edges')
            if it['fc'].get('low_fit') or it['bc'].get('low_fit'):
                flags.append('low_fit')
            if it['fc'].get('moved_by_retry') or it['bc'].get('moved_by_retry'):
                flags.append('box_moved_by_retry')
            words = it['bc']['words'][it['kb']]
            box = ('cx', 'cy', 'w', 'h', 'angle', 'score')
            entry['cards'].append(dict(
                card=ci, front=fn, back=bn, flags=flags,
                front_box={k: round(float(it['fc'][k]), 1) for k in box},
                back_box={k: round(float(it['bc'][k]), 1) for k in box},
                front_turns_ccw=it['kf'], back_turns_ccw=it['kb'],
                front_orientation_source=it['ef'], back_text=' '.join(words[:12])))
            tiles.append(_tile(fimg, bimg, f'{pi:02d}_{ci}', flags))
        cv2.imwrite(os.path.join(rev, f'{pi:02d}.jpg'), np.hstack(tiles), [cv2.IMWRITE_JPEG_QUALITY, 80])
        manifest['pairs'].append(entry)
        nflag = sum(1 for c in entry['cards'] if c['flags'])
        print(f"pair {pi:02d}: front={front['name']} back={back['name']} cards={len(items)} "
              f"relation={relation} flagged={nflag}", flush=True)
    json.dump(manifest, open(os.path.join(a.output_folder, 'manifest.json'), 'w'), indent=1)
    if lonely:
        print('UNPAIRED:', [s['name'] for s in lonely])


def _tile(fimg, bimg, label, flags, cell=380):
    t = np.full((2 * cell + 60, cell + 10, 3), 255, np.uint8)
    for j, im in enumerate((fimg, bimg)):
        s = cell / max(im.shape[:2])
        r = cv2.resize(im, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
        y0, x0 = 40 + j * (cell + 10) + (cell - r.shape[0]) // 2, 5 + (cell - r.shape[1]) // 2
        t[y0:y0 + r.shape[0], x0:x0 + r.shape[1]] = r
    cv2.putText(t, label, (8, 28), 0, 0.8, (0, 0, 0), 2)
    if flags:
        cv2.putText(t, '!' + ','.join(f[:14] for f in flags)[:34], (90, 26), 0, 0.5, (0, 0, 255), 1)
    return t


if __name__ == '__main__':
    main()
