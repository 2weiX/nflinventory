---
claim: C013-scan-reliability-the-2026-12-13-22-50-ru
round: 1
role: researcher
model: z-ai/glm-5.3-flash
harness: hermes (Ultron on Dennis's Linux harness)
date: 2026-12-14
---

# R1 research: the 2026-12-13 22:50 wholesale crop failure and whether the fix is built

Method: three evidence layers, all gathered 2026-12-14 07:50-08:50 CET (UTC+1), read-only.
1. The harness machine: `~/harness/nfl-mcp` at commit 53a99ff, the pre-fix file
   (`git show 53a99ff^:nfl-mcp/scan_sheet.py`), the systemd user unit `nfl-mcp.service`,
   its journald records, and the Claude CLI transcript store `~/.claude/projects/`.
2. The repo at main 50c7430 and the build-wave worktree
   `~/worktrees/ovn-scan-reliability` (branch `ovn/scan-reliability` at b3591e0).
3. Two first-hand test re-runs by me (the researcher): the harness pytest suite and
   the app test suite on a `git archive` copy of the worktree branch.

Every figure carries date, population, sample size and source. Interest flags up
front: docs/overnight-2026-12-14.md is the claim's sponsor (the owner's own order
and the only record of the incident itself). The wave's docs/HANDOFF.md entry
(worktree, 2026-12-14 07:45) is the builder's self-report; where I rely on it I
re-ran the test myself. No source here has a commercial interest in the answer.
Per the discussion-loop rules I did not touch the Supabase database (see gap G1).

## 1. What the claim needs to be true

The claim states two things: (a) at 2026-12-13 22:50 CET every crop of a 2-photo
scan failed with the generic unreadable message on new scans, and (b) the cause
was invisible. The falsifier adds a third: the fix is not built as long as a
whole-batch CLI failure still reports the generic message without the per-crop
CLI stderr, a retry policy, and a diagnostics log entry naming the cause.

## 2. The 22:50 incident: what is and is not on record

| # | Fact | Population / sample | Source |
|---|---|---|---|
| 2.1 | The only record of the incident itself is the owner brief: "At 22:50 on 2026-12-13 every crop of a 2-photo scan failed with 'the model did not return a readable answer for that card'". Population = that one scan; sample = 12 crops, 2 photos. No harness-side or CLI-side record of this run exists (see 2.3-2.5, G2). | one scan, 12 crops | docs/overnight-2026-12-14.md lines 77-80, read 2026-12-14 |
| 2.2 | The generic message string matches the app's fallback, not a harness message: scanHandler.ts:185 fills `error: "the model did not return a readable answer for that card"` when the harness returns a crop with neither `candidate` nor `error`. The harness pre-fix fallback said "for that band" (line 463/465 old) or "for that card" (line 736 old). So 12 uniform app-side generic messages are consistent with crops that carried no error field at all. | app tree at main 50c7430; old scan_sheet at 53a99ff^ | lib/scanHandler.ts:184-186; git show 53a99ff^:nfl-mcp/scan_sheet.py:462-465,736, read 2026-12-14 |
| 2.3 | The nfl-mcp service (the scan endpoint, 127.0.0.1:8744) logs nothing per request: its journald record holds exactly 3 lines (stop/start/listening) from its 2026-12-13 19:49:04 CET start through 2026-12-14 08:50 CET. The failing run left no trace in the service log. | service journal, one unit, 13 h window | `journalctl --user -u nfl-mcp.service` and `systemctl --user show nfl-mcp.service -p ActiveEnterTimestamp`, run 2026-12-14 08:2x CET |
| 2.4 | No Claude CLI transcript exists from the failing hour: across all 379 project directories in `~/.claude/projects/` there is zero transcript file with mtime between 2026-12-13 22:30 and 2026-12-14 01:00 CET. The scan CLI runs with cwd `/tmp/nflscan-*` and default config (`_cli_env()` sets no CLAUDE_CONFIG_DIR, scan_sheet.py:395-398), so its transcripts would land in `-tmp-nflscan-*`; the newest of those are Dec 14 05:20 and Dec 13 05:20 CET. Cleanup does not explain it (dirs from Dec 8-12 survive). | ~/.claude/projects, 379 dirs, zero hits in the window | `find ~/.claude/projects -type f -newermt "2026-12-13 22:30" ! -newermt "2026-12-14 01:00"` (only 2 files, both probes, see 2.6), run 2026-12-14 08:3x CET |
| 2.5 | The scan results are not persisted by the app either: the sheet handler "still has no db handle beyond auth.getUser" (scanHandler.ts), so the 12 failure rows lived only in the page state. Combined with 2.3-2.4: the run's cause was, as the claim says, invisible, and is now unrecoverable from any log I can reach. | app code at main 50c7430 | docs/HANDOFF.md line 42 (same statement in the repo), lib/scanHandler.ts, read 2026-12-14 |
| 2.6 | The health corroboration in the brief is real and I found its primary record: two CLI transcripts at 2026-12-13 21:53:45Z and 21:53:53Z (= 22:53:45/22:53:53 CET) from the night audit's scratch tmpdirs, each completing with a readable candidate (Prizm Patrick Mahomes back). The brief says "verified healthy at 23:05"; the transcripts put successful reads at ~22:53 CET, the same verification session. | 2 CLI sessions, 1 successful read each | ~/.claude/projects/-home-dennis--hermes-cache-scratch-nflscan-{6m50w4ki,zwad33km}/*.jsonl, parsed 2026-12-14 08:3x CET |
| 2.7 | One probe attempt in that session failed first, at 22:53:41 CET, with a ScanToolError raised at old scan_sheet.py:771 - which is the input validation `raise ScanToolError("image_b64 is required")`, i.e. a bug in the probe script, not the incident's cause. It does not name the 22:50 cause. | one journald entry | `journalctl --since "2026-12-13 22:53:40" --until "2026-12-13 22:53:42" -o cat`, run 2026-12-14 08:3x CET |

## 3. Verified support: the fix is built on both sides, tested, not deployed

| # | Fact | Population / sample | Source |
|---|---|---|---|
| 3.1 | Harness side, committed: 53a99ff, 2026-12-14 07:35:27 +0100, "scan_sheet: CLI failure causes, one logged retry, batch failure, scan_diag.log (C013)", co-authored by Claude Sonnet 5.5. It changes scan_sheet.py (+96/-13 net per diffstat) and adds test_scan_reliability.py (+120). | ~/harness/nfl-mcp git history | `git -C ~/harness/nfl-mcp show 53a99ff --stat`, read 2026-12-14 |
| 3.2 | The new harness code implements all four brief bullets: per-crop `cause` (first 200 chars, `_tail`, CAUSE_MAX=200) plus `cli_failure` flag; one retry on CliFailure only with 2.0 s backoff, printed to stderr ("retrying once: <cause>"); a content refusal is parsed and NOT retried (scan_sheet.py:490-495); whole-batch failure gets `batch_failure {crops, cause, retries}` and a note naming the shared cause and retry count; one `write_diag` line per scan to `~/harness/nfl-mcp/scan_diag.log` with time, photo hash, mode, crops, failures, retries, causes (scan_sheet.py:344-371, 474-516, 782-812, 922-945). | the fix commit | ~/harness/nfl-mcp/scan_sheet.py at 53a99ff, read 2026-12-14 |
| 3.3 | I re-ran the harness tests myself: `pytest test_scan_reliability.py` - 7 passed, 0.03 s, 2026-12-14 (runner: ~/collectingcards/.venv python). Cases covered: CLI failure retries once then names the cause (OAuth-expired stderr truncated to 200), retry recovers, content refusal not retried, error envelope is a CLI failure, batch summary, diag line survives a full disk, split mode reports batch_failure and writes diag. | the 7-case suite, 1 run | my run 2026-12-14 08:4x CET |
| 3.4 | App side, committed on the wave branch: ef013aa, 2026-12-14 07:35:27 +0100, "scan: a whole-batch reader failure names the shared cause and retry count (C013)", on branch `ovn/scan-reliability` in ~/worktrees/ovn-scan-reliability: lib/scanHandler.ts +13/-1 (batch_failure note replaces N identical per-card lines) and one new test in lib/scanHandler.test.ts (+29). NOT merged: main (50c7430) has zero occurrences of `batch_failure` in lib/scanHandler.ts (grep -c = 0, checked 2026-12-14). | the wave branch vs main | `git show ef013aa --stat`; `grep -c batch_failure lib/scanHandler.ts` on main, 2026-12-14 |
| 3.5 | I re-ran the app suite myself on a `git archive HEAD` copy of the wave branch with main's node_modules linked: 115/115 passed, 0 failed, 2026-12-14. (The builder's HANDOFF entry claims the same number; my run is independent.) | lib/*.test.ts full suite, 1 run | my run 2026-12-14 08:4x CET, scratch copy of ovn/scan-reliability |
| 3.6 | The diagnostics log exists and the new code path has written to it: scan_diag.log, 12 lines, created 2026-12-14 06:34 UTC (07:34 CET), all `failures=0 retries=0 causes=-`. These are the fix-build dry-runs, not a live failure record: no line with a non-empty `causes=` exists yet, so the "names the cause" path is proven by tests (3.3) but has never fired on real data. | the log, 12 lines | ~/harness/nfl-mcp/scan_diag.log, read 2026-12-14 08:1x CET |

## 4. Findings that reshape the claim

| # | Finding | Population / sample | Source |
|---|---|---|---|
| 4.1 | **The fix is not live anywhere, on either side.** The running nfl-mcp service (PID 3585299) started 2026-12-13 19:49:04 CET and has not been restarted since; nfl_mcp.py:34 does `import scan_sheet as scanner` at module load, so the running process still holds the pre-fix module. The app-side commit sits on an unmerged branch. So today, a whole-batch CLI failure WOULD still report the old behavior - by the falsifier's letter, the live system does not yet satisfy it. | service unit + both trees | `systemctl --user show nfl-mcp.service -p ActiveEnterTimestamp` (-p ExecMainPID), nfl_mcp.py:34, main grep, all 2026-12-14 |
| 4.2 | The pre-fix code already retried once per band (old `_cli_scan_band`, `for attempt in range(2)`, old line 435) and already captured stderr into a RuntimeError - but then threw the cause away unless the message contained "claude" (old lines 459-463): any other failure became the generic "the model did not return a readable answer for that band". The brief's "retry once" bullet was thus already half-present; the real 22:50 gap was cause capture, not retries per se. | pre-fix file, git show | 53a99ff^:nfl-mcp/scan_sheet.py:435-465, read 2026-12-14 |
| 4.3 | The app's generic message and the harness's generic message are different strings ("for that card" vs "for that band"). A whole-batch failure in split mode pre-fix returned bands with `error` set to the generic band message (old line 860), which the app would have shown per crop. The uniform app fallback string in the brief (2.1/2.2) fits the auto/crop path where a reading could come back with neither candidate nor error. Either way the 12 identical messages are explained; which path actually ran at 22:50 is not recorded (G2). | pre-fix file | 53a99ff^:nfl-mcp/scan_sheet.py:736,860; lib/scanHandler.ts:184-186, read 2026-12-14 |
| 4.4 | Successful synthetic reads at 22:53 CET (2.6) bound the failure window tightly: 12 crop failures at 22:50, healthy reads 3 minutes later, from a different process environment (the audit's scratch tmpdir vs the service's /tmp cwd and env). This is consistent with the brief's "transient" wording but does not identify the cause - the evidence to distinguish "service environment" from "transient CLI/API failure" no longer exists (G2). | 2 sessions + 1 scan | 2.6 and 2.1 |
| 4.5 | The wave HANDOFF (2026-12-14 07:45, builder self-report) already states the deployment gap and the next step: "restart the nfl-mcp service, then run one scan with a forced reader failure ... then open the PR and ship". My independent evidence (4.1) matches it; nothing in the brief's four bullets remains unbuilt in code. | one HANDOFF entry | ~/worktrees/ovn-scan-reliability/docs/HANDOFF.md top entry, read 2026-12-14 |

## 5. Explicit gaps (searched, not found, stopped)

- G1 The app's persisted state for the 22:50 run: scan results are not persisted
  (2.5), and the Supabase rule bars discussion agents from the live database, so
  there is nothing to query even if a row existed. Not looked at further.
- G2 The root cause of the 22:50 failure is unrecoverable. No service log entry,
  no CLI transcript, no diagnostics log (the log did not exist until 2026-12-14
  07:34 CET), no persisted rows. The /tmp crop dirs are gone (tmp cleaner). Any
  statement of the actual cause (OAuth expiry, rate limit, API outage) would be
  invention; the honest answer is: unknown, and unknowable retroactively. The
  fix's value is that the NEXT such failure names itself in three places
  (per-crop error, batch note, scan_diag.log).
- G3 Vercel-side function logs for the 22:50 request were not fetched: the scan
  request entered through the deployed app, but checking Vercel logs needs an
  authed `vercel` session and would only show the app-to-harness HTTP failure,
  not the CLI cause. Skipped as out of proportion; flagged, not silently dropped.

## 6. Bottom line for the falsifier

The claim's factual core stands, and I can strengthen it: the 22:50 cause is not
merely invisible in the app - it is unrecoverable anywhere on this machine
(2.3-2.5, G2). The remedy is built and tested on both sides (3.1-3.5, my own
test runs), implements exactly the four bullets the falsifier demands, and is
not yet live: the service runs pre-fix code and the app-side commit is unmerged
(4.1). The falsifier's condition ("still reports the generic message without
...") therefore still describes the LIVE system today, while being false for
the code in the two trees. The remaining distance to settled is operational,
not architectural: restart nfl-mcp.service, merge ovn/scan-reliability, and
produce one real diagnostics line with a non-empty `causes=` (3.6 shows the
failure-naming path has never fired outside tests).
