---
id: C019
title: RLS tests fail loudly and cover the new tables
status: open
verdict: open
round: 0
confidence: unknown
falsifier: falsifier: in CI, a missing RLS_TEST_DB_URL fails instead of skipping; rls_live_test.py refuses to pass when it proved nothing (non-permission errors are failures, B's identity and card count are asserted); rls.sql covers lot_cards, boards, board_spots, board_requests, board_buys, ebay_alerts, ebay_oauth_states isolation behaviour; CI applies migrations to a postgres service container and runs the RLS tests - if CI still passes with zero SQL executed, the claim stays open
decides: []
opened: 2026-12-17
---

## Claim

RLS tests fail loudly and cover the new tables

## Why it matters

TODO - which decision depends on this.

## Falsifier

falsifier: in CI, a missing RLS_TEST_DB_URL fails instead of skipping; rls_live_test.py refuses to pass when it proved nothing (non-permission errors are failures, B's identity and card count are asserted); rls.sql covers lot_cards, boards, board_spots, board_requests, board_buys, ebay_alerts, ebay_oauth_states isolation behaviour; CI applies migrations to a postgres service container and runs the RLS tests - if CI still passes with zero SQL executed, the claim stays open

## Owner ruling at filing (17 Dec 2026)

Owner instruction "do them all" after Fable's advisory
(fable-advice--2026-12-17.md in C017). Fable's recommendation is the spec.
For C018: keep the env var as the full endpoint; normalizer accepts both
shapes; callHarnessTool drops the /mcp append; accept header on every call.
For C019: Fable's three steps in value order - CI fails instead of skips when
the test DB is missing; rls_live_test.py fails on vacuous passes; rls.sql
gains the uncovered tables (incl. board_buys) and CI runs migrations on a
postgres service container.
