---
id: C013
title: Scan reliability: the 2026-12-13 22:50 run failed all 12 crops with the generic unreadable message on NEW scans; the cause is invisible
status: weakened
verdict: weakened
round: 3
confidence: medium
falsifier: falsifier: if a whole-batch CLI failure still reports the generic message without the per-crop CLI stderr, a retry policy, and a diagnostics log entry naming the cause, the fix is not built
decides: []
opened: 2026-12-13
---

## Claim

Scan reliability: the 2026-12-13 22:50 run failed all 12 crops with the generic unreadable message on NEW scans; the cause is invisible

## Why it matters

TODO - which decision depends on this.

## Falsifier

falsifier: if a whole-batch CLI failure still reports the generic message without the per-crop CLI stderr, a retry policy, and a diagnostics log entry naming the cause, the fix is not built
