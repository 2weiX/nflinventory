# Break valuation: the model spec

One unified price model for team and player spots in breaks. Everything
computes fresh from the live tables on every query; nothing derived is
stored. This document is the blueprint for the app's break pricing feature
and the contract for the data it reads.

## 1. The valuation identity

    spot value = sum over cards of (card price) x (probability the card
                 appears in the covered boxes)

Two matrices, joined by the product id:

- **Value matrix**: product x card variant -> market price
- **Pull matrix**: product x card variant x break format -> appearance
  probability

A team spot sums the value of every variant of that team's players. A
player spot sums one player. That is the whole theory; the rest is detail.

## 2. The value matrix

The unit is the **variant**, not the card. One base card has ~10
parallels plus numbered versions of several of them: 50 to 100 variants
per player, 25,000+ variants per product.

The compression that makes this estimable:

    price(product, player, variant) = anchor_curve(product, family, serial)
                                      x star_ratio(player vs anchor)

- **anchor_curve**: one shared curve per product and family, taken from
  the product's best-priced reference player (the anchor line). The
  shape carries curvature: flat through the base region, steeper through
  the low serials, steepest at /1 (owner sketch, 2026-12-06: Mendoza and
  Purdy ladders, same shape, different heights). A least-squares fit
  with a smooth shape function; not a single log-linear slope.
- **star_ratio**: the player's vertical scale against the anchor player.
  Ratios are rank-stable across products: if Purdy runs at one fifth of
  Mendoza in Flagship, the same ratio transfers to Midnight and prices
  Purdy's whole Midnight ladder from Mendoza's Midnight curve (owner
  rule, 2026-12-06: multiply the Mendoza line by the Flagship factor).
  Each ratio carries a band: narrow where both players are priced in
  that product, wider when the ratio comes from other products, widest
  when it chains through an intermediate player.

This transitive closure prices every variant of every player connected
to any priced card: a price anywhere anchors that player's product
curve, the curve plus a ratio prices the player's whole ladder, and
ratios chain across players and products. Every imputed price carries
its confidence band, so the chain never misleads silently.

The estimation unit is the **player, never the team**. Team spots are
sums over per-player values, computed after the per-player work. A
team average would flatten the spread inside the team, and the
variance column lives in that spread.

Unpriced variants carry a confidence tag. Spot prices show a range
(p25/p75), never a bare number, so imputed values cannot mislead
silently.

## 3. The pull matrix

Two rules only:

1. **Unnumbered tier**: probability = tier odds per pack / tier set size
   x packs covered. Tier set sizes are counted live from the variant
   table, so a checklist update self-corrects.
2. **Numbered tier**: probability = serial / production run x packs
   covered. Production runs come from the odds sheets where published,
   otherwise estimated from a 1/1 anchor rate (see 5), otherwise the
   output says "estimated run".

The assumption behind rule 2 prints in every output: a case is a fair
sample of the production run. This is the model's biggest risk and it
is never silent.

## 4. The output table

Query by product and box format ("midnight hobby box", "chrome 2026
value box"). One row per team:

    team | autos | rookies | rc_autos | 1/1s_left | eur_per_hit |
    fair_cards | room_pays | variance | n | last_sold

- **autos / rookies / rc_autos**: expected counts, odds per box x boxes,
  restricted to the team's cards
- **1/1s_left**: total 1/1s of the team in the product, minus 1/1s that
  carry a price (a price on a 1/1 means it surfaced). Assumption,
  printed: a 1/1 sold privately with no recorded price counts as
  unclaimed
- **eur_per_hit**: median sold spot price / expected hit count. Room
  behavior, no model in it
- **fair_cards**: pure card math (value matrix x pull matrix)
- **room_pays**: median of all recorded sold spots for that product,
  format and team. Raw history, no magic. The gap between fair_cards
  and room_pays is the entertainment premium, visible per team
- **variance**: the spread of sold spot prices (p75/p25 or MAD) when n
  >= 10; below that, the model band from the pull probabilities, marked
  as model-derived. High variance = a lottery spot (few hits, value in
  rare cards); low variance = steady value
- **n**: the sold-spot count behind room_pays, plus the date of the
  newest sale

Header per query: product, format, boxes implied, sealed-anchor premium,
data freshness date.

## 5. Odds semantics (the pull matrix input)

Full contract: collectingcards `docs/odds-basis.md`. Short form:

- Every rate is **packs per hit for one specific card**. Thousands
  separators appear inside rates ("1:3,361" = 1:3361).
- **Rate basis differs per product.** Verified per pack: Chrome 2026,
  Chrome 2025, Flagship 2026, Midnight 2026 (1 pack per box, so pack =
  box), Inception 2026 (same), Heritage 2026. Ten other products are
  `rate_basis=unknown` and must not be guessed; the tool prices them
  from sold history only and says so.
- The pack-to-box bridge is the box_format table (packs per box, cards
  per pack): Chrome hobby 20x4, Midnight 1x7, Inception 1x7, Heritage
  hobby 20x8, Flagship hobby 20x12.
- Production anchors: Chrome 2026 = 2,776,560 hobby packs (SuperFractor
  rate); Heritage 2026 = 2,054,880 packs (five 1/1 cuts at 1:410,976).

## 6. Freshness and auto-update

All spot values compute on query from the live price table. When one
card reprices overnight, every spot containing it reprices on the next
query by construction. No caches, no invalidation. The tool stamps its
data date: the newest price row it used, so staleness is visible, never
hidden. Products whose newest data is older than 48 hours are flagged.

## 7. Consistency anchor

The sum of all team spot prices in a case must reconcile with the
sealed case price times the break premium. If spots sum far above the
sealed price, card values are stale or the break market is euphoric;
either is a finding. The implied premium per product is published in
the query header.

## 8. Data sources

| Input | Where |
|---|---|
| Variants (family, serial, flags) | cc.variant (359k rows) |
| Card prices | cc.card_price (nightly SCP ingest, 30-day retention) |
| Pack odds | cc.odds_tier (9,432 rows, 16 products) |
| Box structures | cc.box_format |
| Sold spots | cc.spot / cc.spot_event + breakdata summaries |
| Sealed prices | cc.box_price / cc.box_listing |
