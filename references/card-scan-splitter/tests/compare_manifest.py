#!/usr/bin/env python3
"""Compare a manifest.json from split_cards.py with the expected result.

Usage: python3 compare_manifest.py golden_manifest.json new_manifest.json [--scale S]

--scale S: the new run used images that are S times the size of the golden run
           (for example 0.5 for 300 dpi work copies of 600 dpi scans). Default 1.0.
Prints one line for each difference, then PASS or FAIL. Exit code 0 = PASS.

PASS needs: same scan pairs, same front/back decision, same number of cards in each pair,
each front matched to the same back, each box centre within 0.04 in (24 px at 600 dpi),
and at most 2 images with a different rotation.

Each rotation difference is printed with the orientation source of the new run and with
"FLAGGED for review" or "NOT flagged". A flagged difference is a card that the program itself
marked as not sure (the review page shows it); a difference that is NOT flagged is a silent
error. The gate counts the two kinds together.
"""
import json
import sys

TOL_PX_600 = 24.0
MAX_ROT_DIFF = 2


def stem(name):
    return name.rsplit('.', 1)[0]


def index(m):
    return {(stem(p['front_scan']), stem(p['back_scan'])): p for p in m['pairs']}


def nearest(card, cards, key, scale):
    best = None
    for c in cards:
        d = max(abs(c[key]['cx'] / scale - card[key]['cx']), abs(c[key]['cy'] / scale - card[key]['cy']))
        if best is None or d < best[0]:
            best = (d, c)
    return best


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    scale = float(sys.argv[sys.argv.index('--scale') + 1]) if '--scale' in sys.argv else 1.0
    gold, new = json.load(open(args[0])), json.load(open(args[1]))
    G, N = index(gold), index(new)
    errors, rot, rot_flagged = [], 0, 0
    for k, gp in G.items():
        if k not in N:
            swapped = (k[1], k[0]) in N
            errors.append(f'pair {k}: ' + ('front and back are exchanged' if swapped else 'missing'))
            continue
        np_ = N[k]
        if len(np_['cards']) != len(gp['cards']):
            errors.append(f'pair {k}: {len(np_["cards"])} cards, expected {len(gp["cards"])}')
            continue
        for gc in gp['cards']:
            d, nc = nearest(gc, np_['cards'], 'front_box', scale)
            if d > TOL_PX_600:
                errors.append(f'pair {k} card {gc["card"]}: front box is {d:.0f} px (600 dpi) from the expected position')
                continue
            db = max(abs(nc['back_box']['cx'] / scale - gc['back_box']['cx']),
                     abs(nc['back_box']['cy'] / scale - gc['back_box']['cy']))
            if db > TOL_PX_600:
                errors.append(f'pair {k} card {gc["card"]}: wrong back or back box moved ({db:.0f} px)')
            for side in ('front', 'back'):
                if nc[side + '_turns_ccw'] != gc[side + '_turns_ccw']:
                    rot += 1
                    word = 'orientation' if side == 'front' else 'back_orientation'
                    flagged = any(f.startswith(word) for f in nc.get('flags', []))
                    rot_flagged += flagged
                    src = nc.get('front_orientation_source', '?') if side == 'front' else '-'
                    print(f'rotation differs: pair {k} card {gc["card"]} {side}: new run {nc[side + "_turns_ccw"]}, '
                          f'expected {gc[side + "_turns_ccw"]} (source {src}; '
                          f'{"FLAGGED for review" if flagged else "NOT flagged"})')
    for k in N:
        if k not in G and (k[1], k[0]) not in G:
            errors.append(f'pair {k}: not in the expected result')
    for e in errors:
        print(e)
    if rot > MAX_ROT_DIFF:
        errors.append('rotation')
    print(f'{len(G)} expected pairs, {sum(len(p["cards"]) for p in G.values())} cards, '
          f'{len(errors)} errors, {rot} rotation differences '
          f'({rot_flagged} flagged for review, {rot - rot_flagged} not flagged)')
    print('FAIL' if errors else 'PASS')
    sys.exit(1 if errors else 0)


if __name__ == '__main__':
    main()
