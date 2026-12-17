---
id: C022
title: eBay Inventory API rejects the draft chain: Accept-Language header (errorId 25709)
status: open
verdict: open
round: 0
confidence: unknown
falsifier: falsifier: the owner's live report of 17 Dec - the draft chain answered eBay 400 errorId 25709 'Invalid value for header Accept-Language.'; the app sends NO Accept-Language header on any eBay call (lib/ebayDraft.ts headers: authorization, content-type, content-language only), and public reports (eBay community Jun 2025, hendt/ebay-api #137) show the Inventory API demanding a valid Accept-Language: en-US - adding the header to every eBay call in the draft chain and a green test asserting its presence ends the claim. If the error persists with the header present, the claim stays open.
decides: []
opened: 2026-12-18
---

## Claim

eBay Inventory API rejects the draft chain: Accept-Language header (errorId 25709)

## Why it matters

TODO - which decision depends on this.

## Falsifier

falsifier: the owner's live report of 17 Dec - the draft chain answered eBay 400 errorId 25709 'Invalid value for header Accept-Language.'; the app sends NO Accept-Language header on any eBay call (lib/ebayDraft.ts headers: authorization, content-type, content-language only), and public reports (eBay community Jun 2025, hendt/ebay-api #137) show the Inventory API demanding a valid Accept-Language: en-US - adding the header to every eBay call in the draft chain and a green test asserting its presence ends the claim. If the error persists with the header present, the claim stays open.

## Owner ruling at filing (18 Dec, board item #83)

Fix shape: add `accept-language: en-US` next to `content-language` on every eBay
call in the draft chain. Harmless if eBay does not require it; the reported fix
in every public account of errorId 25709.
