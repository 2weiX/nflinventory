#!/usr/bin/env python3
"""Split ONE pair of scans (one sheet of fronts, one sheet of backs) and print one JSON result.

This is the entry point for a service (harness). It runs the same code as split_cards.py.

Usage:
  python3 split_pair.py <scan_a> <scan_b> --out <folder> [--dpi N] [--preview 1200] [--jobs 2]

The two scans can be given in any order: the program decides which one is the back.
--dpi   pixels per inch of the files AS GIVEN (after any resize): one value for the two files,
        or two values (first for scan_a, second for scan_b) when the files were resized by
        different factors. If absent, the file metadata is used. A resized copy has no usable
        metadata: then --dpi is REQUIRED (scanner DPI x resize factor of that file).
        With no --dpi and no metadata the result is status dpi_unknown: the program does not
        guess. (A guess from standard values gave wrong crops on resized copies in the tests.)
        Only if a known DPI finds NO card, the program tries the standard values 150 to 1200
        that give a plausible flatbed size, and flags each card dpi_estimated.

Output: JSON on stdout (also written to <folder>/result.json). Exit code 0 for every status;
exit code 2 only for a crash (bad file, missing library).

status:
  ok               cards are paired; see cards[]
  no_cards         a sheet has no card (wrong DPI, empty scan, not a flatbed scan)
  dpi_unknown      a file has no DPI in its header and --dpi was not given
  count_mismatch   the two sheets do not have the same number of cards
  layout_mismatch  same number, but the cards lie at different positions

Files in <folder>: <n>_front.jpg, <n>_back.jpg (full resolution, deskewed, upright),
<n>_front_preview.jpg, <n>_back_preview.jpg (long edge = --preview), contact_sheet.jpg.
"""
import argparse
import json
import os
import sys
import time
os.environ.setdefault('OMP_THREAD_LIMIT', '1')   # Tesseract: 1 thread for each process (many threads are slower)
import multiprocessing
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import geometry as G      # noqa: E402
import split_cards as S   # noqa: E402

DPI_CANDIDATES = (600.0, 300.0, 400.0, 200.0, 150.0, 1200.0, 100.0)
BED_IN = (9.5, 15.0)     # largest flatbed area (short side, long side), inches
BOX = ('cx', 'cy', 'w', 'h', 'angle')


def meta_dpi(path):
    """DPI from the file. 72 and 96 are screen defaults that many programs write: not trusted."""
    try:
        d = float(Image.open(path).info.get('dpi')[0])
    except Exception:
        return None
    return d if 90 <= d <= 2400 and round(d) not in (72, 96) else None


def coverage(sheet):
    h, w = sheet['shape']
    return sum(c['w'] * c['h'] for c in sheet['cards']) / float(h * w)


def locate(paths, dpis, tmp, jobs):
    with ProcessPoolExecutor(jobs, mp_context=multiprocessing.get_context('spawn')) as ex:
        return list(ex.map(S.process_scan, [(p, d, tmp) for p, d in zip(paths, dpis)]))


def plausible(shape, dpi):
    """True if an image of this size at this DPI can be a flatbed scan with a card on it."""
    short, long_ = sorted((shape[0] / dpi, shape[1] / dpi))
    return 2.6 <= short <= BED_IN[0] and 3.6 <= long_ <= BED_IN[1]


def estimate_dpi(path):
    """Last resort for ONE file: the standard DPI at which the found cards cover most of the scan.
    Only values that give a plausible flatbed size are tried (a low DPI on a large image is not
    plausible, and the search on it takes minutes). Returns None if no value finds a card."""
    scan = S.read_scan(path)
    best = (0.0, None)
    for cand in DPI_CANDIDATES:
        if not plausible(scan.shape, cand):
            continue
        cards = G.detect_cards(scan, cand)
        cov = sum(c['w'] * c['h'] for c in cards) / float(scan.shape[0] * scan.shape[1])
        if cov > best[0]:
            best = (cov, cand)
    return best[1]


def save(path, img, quality=92):
    cv2.imwrite(path, img, [cv2.IMWRITE_JPEG_QUALITY, quality])


def preview(img, edge):
    s = edge / float(max(img.shape[:2]))
    return img if s >= 1 else cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)


def side_info(card):
    d = {'box': {k: round(float(card[k]), 1) for k in BOX}, 'score': round(float(card['score']), 1),
         'fit': round(float(card.get('fit', 0)), 1), 'cut_off': bool(card['cut_off'])}
    return d


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('scan_a')
    ap.add_argument('scan_b')
    ap.add_argument('--out', required=True)
    ap.add_argument('--dpi', type=float, nargs='+', default=None)
    ap.add_argument('--preview', type=int, default=1200)
    ap.add_argument('--jobs', type=int, default=2)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    tmp = os.path.join(a.out, '_tmp')
    os.makedirs(tmp, exist_ok=True)
    paths = [a.scan_a, a.scan_b]
    res = dict(status='ok', message='', files=[os.path.basename(p) for p in paths])

    def finish():
        json.dump(res, open(os.path.join(a.out, 'result.json'), 'w'), indent=1)
        print(json.dumps(res))
        return 0

    t0 = time.time()
    given = (a.dpi * 2)[:2] if a.dpi else [None, None]
    dpis, srcs = [], []
    for p, g in zip(paths, given):
        m = meta_dpi(p)
        if g:
            d, src = g, 'argument'
        elif m:
            d, src = m, 'metadata'
        else:
            d, src = None, 'unknown'
        dpis.append(d)
        srcs.append(src)
    res.update(dpi=dpis, dpi_source=srcs)
    if None in dpis:
        res.update(status='dpi_unknown', message='A file has no DPI in its header and --dpi was not given. '
                   'Give --dpi: scanner DPI x resize factor, one value for each file.')
        return finish()
    sheets = locate(paths, dpis, tmp, a.jobs)
    for i, sh in enumerate(sheets):                    # no card: the given DPI was possibly wrong
        if not sh['cards']:
            est = estimate_dpi(paths[i])
            if est and est != dpis[i]:
                dpis[i], srcs[i] = est, 'estimated'
                sheets[i] = locate([paths[i]], [est], tmp, 1)[0]
    t1 = time.time()
    res.update(dpi=dpis, dpi_source=srcs,
               cards_found=[len(s['cards']) for s in sheets], coverage=[round(coverage(s), 2) for s in sheets])
    if min(len(s['cards']) for s in sheets) == 0:
        res.update(status='no_cards', message='No card of 2.5 x 3.5 in was found on one or two sheets. '
                   'Make sure the files are flatbed scans and that the DPI of each file is correct.')
        return finish()
    A, B = sheets
    if len(A['cards']) != len(B['cards']):
        res.update(status='count_mismatch', message=f"{res['files'][0]} has {len(A['cards'])} cards and "
                   f"{res['files'][1]} has {len(B['cards'])}. The two sheets must show the same cards.")
        return finish()
    lay = S.match_positions(S.layout(A), S.layout(B))
    if min(v[0] for v in lay.values()) >= 0.75:
        res.update(status='layout_mismatch', message='The cards lie at different positions on the two sheets. '
                   'Turn each card in its position between the two scans.')
        return finish()

    front, back = (A, B) if S.text_amount(A) <= S.text_amount(B) else (B, A)
    relation, cpairs, hits, conflicts = S.match_cards(front, back)
    items = []
    for f, b in cpairs:
        fc, bc = front['cards'][f], back['cards'][b]
        kf, kb, ef, eb = S.orient_pair(fc, bc)
        bh, bw = cv2.imread(bc['crop']).shape[:2]
        if kb % 2:
            bh, bw = bw, bh
        items.append(dict(f=f, b=b, kf=kf, kb=kb, ef=ef, eb=eb, fc=fc, bc=bc,
                          bshape='portrait' if bh >= bw else 'landscape'))
    todo = [it for it in items if not it['ef']]
    if todo:
        jobs2 = [(it['fc']['crop'], front['dpi'], it['bc']['words'][it['kb']]) for it in todo]
        with ProcessPoolExecutor(a.jobs, mp_context=multiprocessing.get_context('spawn')) as ex:
            for it, (k, sure) in zip(todo, ex.map(S.deep_front_ocr, jobs2)):
                if sure:
                    it['kf'], it['ef'] = k, 'ocr2'
    S.apply_flip_rule([items])
    items.sort(key=lambda it: (round(it['fc']['cx'] / front['dpi'] / 2.0), it['fc']['cy']))

    res.update(front_file=front['name'], back_file=back['name'], layout_relation=relation,
               text_matches=hits, pair_confirmed_by_text=hits > 0, cards=[])
    if 'estimated' in srcs:
        res['message'] = ('No card was found at the given DPI. The DPI was estimated: make sure the crops are correct. ')
    if hits == 0:
        res['message'] += ('No word is on a front and on its back. The pairs are by position only: '
                          'ask a reader if each front and back show the same player before you merge them.')
    tiles = []
    for n, it in enumerate(items, 1):
        fimg = S.rotate_k(cv2.imread(it['fc']['crop']), it['kf'])
        bimg = S.rotate_k(cv2.imread(it['bc']['crop']), it['kb'])
        names = {}
        for side, img in (('front', fimg), ('back', bimg)):
            names[side] = f'{n}_{side}.jpg'
            save(os.path.join(a.out, names[side]), img)
            names[side + '_preview'] = f'{n}_{side}_preview.jpg'
            save(os.path.join(a.out, names[side + '_preview']), preview(img, a.preview), 88)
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
        if 'estimated' in srcs:
            flags.append('dpi_estimated')
        if it['fc'].get('booklet') or it['bc'].get('booklet'):
            flags.append('booklet')
        if min(it['fc']['score'], it['bc']['score']) < 6.5:
            flags.append('weak_edges')
        if it['fc'].get('low_fit') or it['bc'].get('low_fit'):
            flags.append('low_fit')
        if it['fc'].get('moved_by_retry') or it['bc'].get('moved_by_retry'):
            flags.append('box_moved_by_retry')
        fr, bk = side_info(it['fc']), side_info(it['bc'])
        fr.update(turns_ccw=it['kf'], orientation_source=it['ef'], file=names['front'], preview=names['front_preview'],
                  size=[fimg.shape[1], fimg.shape[0]])
        bk.update(turns_ccw=it['kb'], orientation_source=it['eb'] or 'not_sure', file=names['back'],
                  preview=names['back_preview'], size=[bimg.shape[1], bimg.shape[0]],
                  text=' '.join(it['bc']['words'][it['kb']][:40]))
        res['cards'].append(dict(card=n, flags=flags, front=fr, back=bk))
        tiles.append(S._tile(fimg, bimg, str(n), flags))
    save(os.path.join(a.out, 'contact_sheet.jpg'), np.hstack(tiles), 80)
    res['contact_sheet'] = 'contact_sheet.jpg'
    res['flagged_cards'] = sum(1 for c in res['cards'] if c['flags'])
    res['seconds'] = dict(locate_and_ocr=round(t1 - t0, 1), pair_turn_write=round(time.time() - t1, 1))
    return finish()


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as e:                       # one JSON line also for a crash
        print(json.dumps(dict(status='error', message=f'{type(e).__name__}: {e}')))
        sys.exit(2)
