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

    price(product, team, player, serial) =
        team_anchor_curve(reference product, team)
        x product_factor(product vs reference)
        x player_ratio(player vs team anchor)
        x serial_shape(family, serial)

**No single-player anchor.** Players run hot and cold: injuries, form,
hype. One player's curve would carry that drift into every other price.
And a full multi-factor solve risks circularity. The structure instead:

1. **The spine.** Flagship and Chrome are the reference products
   (deepest price history). Every other product relates to the spine,
   never to itself. A tree, no cycles.
2. **The team anchor.** For each team, the best-priced player of that
   team (most datapoints) in the spine products. Owner rule, 2026-12-06:
   when pricing Midnight, take the anchor from Flagship and Chrome, two
   sets where possible. Two references damp per-product drift.
3. **The product factor.** Midnight vs the spine: the median ratio of
   matched player prices (same player, same serial, both products),
   over all players priced in both. Team-agnostic, computed from
   hundreds of pairs, not from one hero card.
4. **The player ratio.** The player's scale against the team anchor,
   taken from the spine data where the player is priced there. Hot and
   cold streaks cancel here: the ratio compares the same period in both
   products, so form moves both sides together and drops out of the
   ratio.

Team anchoring fits the market: the room pays team-shaped demand, and
the relative pricing inside a team (star vs role player) is more stable
across products than absolute levels.

The transitive closure still holds: a price anywhere feeds the spine,
the spine prices team anchors, team anchors plus player ratios price
every player of the team. Every imputed price carries a band: narrow
with a native fit, wider over the reference products, widest when the
chain runs through several steps.

Teams without a priced anchor player in any reference product fall back
to the team's own sparse data or the feature model, and say so.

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
