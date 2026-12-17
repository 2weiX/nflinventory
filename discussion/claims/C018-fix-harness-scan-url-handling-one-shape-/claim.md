---
id: C018
title: Fix HARNESS_SCAN_URL handling: one shape, one normalizer, accept header
status: open
verdict: open
round: 0
confidence: unknown
falsifier: falsifier: all six call sites in lib/ and app/ build their request URL through one shared helper, callHarnessTool no longer appends /mcp, an accept header is sent on every harness call, and both a base-URL and a full-endpoint env value produce a correct request in the new tests - if any caller still builds its own URL or a test shows two different effective URLs for the same env value, the claim stays open
decides: []
opened: 2026-12-17
---

## Claim

Fix HARNESS_SCAN_URL handling: one shape, one normalizer, accept header

## Why it matters

TODO - which decision depends on this.

## Falsifier

falsifier: all six call sites in lib/ and app/ build their request URL through one shared helper, callHarnessTool no longer appends /mcp, an accept header is sent on every harness call, and both a base-URL and a full-endpoint env value produce a correct request in the new tests - if any caller still builds its own URL or a test shows two different effective URLs for the same env value, the claim stays open

## Owner ruling at filing (17 Dec 2026)

Owner instruction "do them all" after Fable's advisory
(fable-advice--2026-12-17.md in C017). Fable's recommendation is the spec.
For C018: keep the env var as the full endpoint; normalizer accepts both
shapes; callHarnessTool drops the /mcp append; accept header on every call.
For C019: Fable's three steps in value order - CI fails instead of skips when
the test DB is missing; rls_live_test.py fails on vacuous passes; rls.sql
gains the uncovered tables (incl. board_buys) and CI runs migrations on a
postgres service container.
