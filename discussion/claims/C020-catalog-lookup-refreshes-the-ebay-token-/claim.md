---
id: C020
title: Catalog lookup refreshes the eBay token with a scope outside the stored grant
status: open
verdict: open
round: 0
confidence: unknown
falsifier: falsifier: lib/ebayCatalog.ts:143 mints the user token with CATALOG_SCOPE (https://api.ebay.com/oauth/api_scope) only, but the stored grant (consent of 13 Dec, lib/ebayAuth.ts SCOPES) holds sell.inventory + commerce.identity.readonly and NOT api_scope - eBay's refresh rule requires the requested scope to be within the original grant, so the refresh answers invalid_scope ('exceeds the scope granted to the client'), which is the owner's live report of 17 Dec. If a token mint with CATALOG_SCOPE succeeds against the stored grant, this claim dies.
decides: []
opened: 2026-12-17
---

## Claim

Catalog lookup refreshes the eBay token with a scope outside the stored grant

## Why it matters

TODO - which decision depends on this.

## Falsifier

falsifier: lib/ebayCatalog.ts:143 mints the user token with CATALOG_SCOPE (https://api.ebay.com/oauth/api_scope) only, but the stored grant (consent of 13 Dec, lib/ebayAuth.ts SCOPES) holds sell.inventory + commerce.identity.readonly and NOT api_scope - eBay's refresh rule requires the requested scope to be within the original grant, so the refresh answers invalid_scope ('exceeds the scope granted to the client'), which is the owner's live report of 17 Dec. If a token mint with CATALOG_SCOPE succeeds against the stored grant, this claim dies.
