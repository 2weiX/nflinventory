---
id: C021
title: Catalog API refuses all tokens (eBay-side); lookup must fall back to keyword search
status: open
verdict: open
round: 0
confidence: unknown
falsifier: falsifier: with the SAME minted token on 17 Dec, Browse answers 200 and Taxonomy 200 while Catalog v1_beta product_summary/search answers 403 errorId 1100 ACCESS 'Insufficient permissions' (live probes, EBAY_US and EBAY_DE); minting commerce.catalog.readonly is refused by the keyset (invalid_scope). The same endpoint answered 204 with the same shape on 16 Dec (EBAY_SANDBOX.md). If the Catalog API answers 200/204 again without a portal change, the eBay-side-change reading dies - but the fallback requirement stands until catalog access is restored.
decides: []
opened: 2026-12-17
---

## Claim

Catalog API refuses all tokens (eBay-side); lookup must fall back to keyword search

## Why it matters

TODO - which decision depends on this.

## Falsifier

falsifier: with the SAME minted token on 17 Dec, Browse answers 200 and Taxonomy 200 while Catalog v1_beta product_summary/search answers 403 errorId 1100 ACCESS 'Insufficient permissions' (live probes, EBAY_US and EBAY_DE); minting commerce.catalog.readonly is refused by the keyset (invalid_scope). The same endpoint answered 204 with the same shape on 16 Dec (EBAY_SANDBOX.md). If the Catalog API answers 200/204 again without a portal change, the eBay-side-change reading dies - but the fallback requirement stands until catalog access is restored.

## Owner ruling at filing (17 Dec)

The lookup must DEGRADE, not die: a catalog 403 (or any catalog refusal) becomes
a note and the keyword fallback runs. The owner also checks the eBay portal
keyset's OAuth scopes for commerce.catalog.readonly - if it can be added there,
the catalog path returns after one reconnect.
