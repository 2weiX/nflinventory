---
id: C011
title: Feature-A eBay sales import: GetMyeBaySelling SoldList via the IAF token populates the inventory with sold cards
status: settled
verdict: weakened
round: 3
confidence: medium
falsifier: falsifier: if the SoldList cannot be matched to cards (SKU nfl-<cardid> or title) such that every sold item creates-or-updates a card row marked sold with the sale price and date, and unknown listings create NEW rows per the owner ruling 2026-12-13, the feature is not built
decides: []
opened: 2026-12-13
---

## Claim

Feature-A eBay sales import: GetMyeBaySelling SoldList via the IAF token populates the inventory with sold cards

## Why it matters

TODO - which decision depends on this.

## Falsifier

falsifier: if the SoldList cannot be matched to cards (SKU nfl-<cardid> or title) such that every sold item creates-or-updates a card row marked sold with the sale price and date, and unknown listings create NEW rows per the owner ruling 2026-12-13, the feature is not built
