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

## Evidence at filing (17 Dec, owner live report + code read)

- Owner, testing 0.5.23 on production: "eBay refused the app's sign-in (eBay
  sign-in failed: The requested scope is invalid, unknown, malformed, or exceeds
  the scope granted to the client). This is a server setting, not your account."
- That string is lib/ebayDraft.ts:256 wrapping lib/ebayAuth.ts:111: a token
  request answered eBay JSON invalid_scope.
- lib/ebayCatalog.ts:143: `conn.access([CATALOG_SCOPE])` -
  CATALOG_SCOPE = https://api.ebay.com/oauth/api_scope (ebayCatalog.ts:15).
- lib/ebayAuth.ts SCOPES (unchanged since ed9dcc5, 30 Nov): sell.inventory +
  commerce.identity.readonly. The consent of 13 Dec granted exactly those
  (ebay_tokens row created 2026-12-13 16:11 UTC).
- S12 (b237628, 16 Dec 14:43 CET) added the custom-scope access path; the last
  successful token write in ebay_tokens is 2026-12-16 12:19 UTC - BEFORE the
  deploy. So every catalog lookup after S12 minted with a scope outside the grant.
- eBay refresh rule: requested scope must equal or be a subset of the original
  grant. api_scope is not in the grant -> invalid_scope. The S12 probe that
  "accepted" api_scope ran against the HARNESS-side refresh token, whose grant
  IS api_scope - a different grant than the app's stored one.

## Owner ruling at filing (17 Dec)

Owner reported the bug live and the loop produced the diagnosis; fix approved in
conversation (he is testing now):
1. Add api_scope to SCOPES (consent + default refresh) so the grant covers all
   three scopes after the next reconnect.
2. Map invalid_scope to a plain reconnect message (the current "server setting,
   not your account" text is wrong for this failure class).
3. Owner reconnects eBay once after deploy; then catalog + drafts both work.
