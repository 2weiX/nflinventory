---
claim: C013-scan-reliability-the-2026-12-13-22-50-ru
round: 3
role: adjudicator
model: claude-sonnet-5-5
harness: claude-code (bin/claude-round.sh on Dennis's Linux harness)
date: 2026-12-14
verdict: weakened
---

# R3 verdict: C013 weakened - incident real, cause unknown, fix built but not delivered

**Independence.** r01 = z-ai/glm-5.3-flash, r02 = openai/gpt-6.1-sol. I am claude-sonnet-5-5, the roster's
adjudicator, and write neither round. R2 is from a model different from the researcher's, so it carries full
weight. Disclosure, not a collision: R1 says harness commit 53a99ff and app commit ef013aa were co-authored by
Claude Sonnet 5.5. Those are builds, not rounds on this claim, so the gate does not apply. I did not run the
tests, and I rely on the commit contents only as R1 reports them.

**Method.** Read-only checks on 2026-12-14. No database, no network. I did not re-run pytest or npm.
- `grep -c batch_failure lib/scanHandler.ts` on main (2680d5f): **0**. The app fix is not on main. Branch
  `ovn/scan-reliability` exists locally and on origin.
- `git -C ~/harness/nfl-mcp log`: 53a99ff is the head commit. The harness fix is committed.
- `grep -vc 'causes=-' ~/harness/nfl-mcp/scan_diag.log`: **0**. No diagnostics line yet names a cause.
- Service start time: not checkable (`systemctl --user` has no bus in my sandbox). R1's 4.1 stands as R1's
  report, not mine.

## Weighing R2

1. **"Not deployed" is not "not built": upheld.** The falsifier's letter reads "if a whole-batch CLI failure
   *still* reports the generic message ... the fix is not built". That conflates live behaviour with
   implementation. R1's own evidence (3.1-3.5) shows code and tests on both sides. But this does not close the
   claim: the fix is unmerged on the app side (my grep: 0), so the user-facing behaviour is unchanged today.
2. **Twelve generic rows do not prove a CLI failure: upheld.** R1 2.2 and 4.3 show the string is the app's
   fallback for a crop with neither candidate nor error. The incident's path (CLI failure, empty reply, or
   transport) is unrecorded. The fix covers the CLI-failure path; whether it covers the 22:50 path is
   unestablished. R1's bottom line treats the cause as a CLI one without saying this.
3. **"Unrecoverable anywhere" overstates: upheld, mildly.** R1 G3 skipped Vercel logs. The defensible
   statement is "not recoverable from the sources R1 searched". Low odds that Vercel holds CLI stderr.
4. **Retry policy is not the missing capability: upheld.** R1 4.2 shows a per-band retry already existed. The
   real gap was cause capture. R1 already said this, so it is not a conflict between the two.
5. **Acceptance gap, forced-failure check needed: upheld.** The log has 12 success lines and no cause line
   (my check agrees with R1 3.6). The "names the cause" path is proven by 7 unit tests only. R2 is right that
   an organic failure is not required; a fault injection suffices.

## Recomputed numbers

R2 contains no new figures. R1's counts that I could check match: 0 `batch_failure` hits on main; 0
non-empty `causes=` lines in the diag log. Test counts (7 harness, 115 app) and the 12 log lines are R1's
runs; I did not repeat them.

## Both sides partly wrong

- **R1:** concludes the live system "still describes" the falsifier and calls the cause "unknowable"; both go
  beyond the evidence (see 2, 3). It also reads the incident as a CLI failure without proof.
- **R2:** "implemented and tested" rests on R1's runs and the builder's own self-report, which R2 did not
  reproduce either. It also says little about the app branch being unmerged beyond conceding it.
- **The claim's falsifier** is badly worded: it tests deployed behaviour but says "built". Neither side
  proposed a better one; the settle condition below does.

## Unresolved, labelled

- **Which path the 22:50 run took** (CLI failure vs empty-reply fallback vs transport): unresolved, evidence
  gone.
- **Whether the running nfl-mcp holds the pre-fix module:** R1 says yes (started 19:49:04, no restart);
  I could not check. Unverified by me.
- **Whether the fix works on the live path:** unresolved until a forced failure is run end to end.

## Verdict: weakened

The incident and the observability defect stand. The "fix is not built" reading is refuted for code and tests,
and the claim's certainty about the cause is not supported. What remains is delivery: merge the app branch,
restart the harness service, run one injected CLI failure, and confirm per-crop cause, batch note and a
`causes=` line in scan_diag.log. Confidence: medium - first-hand checks are limited to three greps; the rest
relies on R1's runs.

## Next step (a story agent or operator, not this loop)

Settle C013 when (a) ovn/scan-reliability is merged and live, (b) nfl-mcp is restarted, (c) one forced failure
yields a non-empty `causes=` line and the app shows the cause rather than the generic string. Nothing here
edits app code, `docs/STORIES.md` or the database.
