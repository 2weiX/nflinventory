---
claim: C012-feature-b-lots-select-n-cards-list-as-on
round: 3
role: adjudicator
model: claude-sonnet-5-5
harness: claude-round.sh on Dennis's harness (nflinv)
date: 2026-12-14
verdict: open
---

# R3 verdict: feasible, not built, so the falsifier cannot yet be passed

Independence: r01 = z-ai/glm-5.3-flash, r02 = openai/gpt-6.1-sol, this round = claude-sonnet-5-5. No collision.
The challenger (r02) is a different model from the researcher, so its challenge counts as independent.

## What I checked myself

- grep of `supabase/ lib/ app/` for `lot_id`, `in_lot`, `lots` finds nothing. Migrations end at 0010. R1 §3.1 is confirmed:
  no lot state exists anywhere, so the feature is **not built**. The falsifier's closing words ("the feature is not built")
  are literally true today, but the claim asks whether the feature *can* be built, and nothing here shows it cannot.
- R1 §2.3 says the probe title "Lot of 3: Test Player A, Test Player B, Test Player C - Flagship 2026" is 66 characters.
  I counted **69** (`wc -c`). R1 is wrong by 3. R1's "~11 per player" is also wrong: each player costs about 15
  characters with the separator ("Test Player A, "). The conclusion survives. A 7-player title would be about
  10 + 6×15 + 13 + 16 = 129 characters, well over 80, so §3.2 holds with a larger margin than R1 stated.
- R2's cents example: 1,000 ÷ 3 gives 333 + 333 + 333 = 999, one cent lost. The correct split is 334/333/333 or similar,
  and the sum must equal the total. R2's arithmetic is right.
- R2's O6 point that `/100` formatting is not FX conversion matches R1's own description of the code (lib/ebayDraft.ts:121).
  R1's phrase "converted the same way the singles path does" was loose: the singles path does no conversion. R2 is right.

## Scoring the objections

| Item | Verdict |
|---|---|
| R1 L1 (UI seed) and L2 at draft level (item 204, unpublished offer 201 in 261329) | Upheld as evidence of draft acceptance only |
| R1 "proven live" for publishability | **Weakened.** R2 O1 is right: the probes were unpublished, and AGENTS.md forbids publishing, so publishability is untested and untestable here |
| R2 O2 exclusivity (a card in two lots, a pre-existing individual draft, races) | Upheld, strong. R1 missed the pre-existing draft path |
| R2 O3 remote-publish/local-save disagreement | Upheld. The repo already handles this failure boundary for single cards, so it is a real pattern |
| R2 O4 atomic sale cascade, import idempotency, exact cent split | Upheld, strong |
| R2 O5 same grader ≠ same grade | Upheld, moderate. R1 §3.7's "reduce over members" is too simple |
| R2 O6 currency | Upheld in part: denomination must be explicit. R1's "convert" wording was wrong |
| R1 §3.3 status-vs-column mismatch, §3.4 server-side refusal, §3.5 SKU prefix | Upheld, still unresolved design decisions |

Both sides were partly wrong: R1 on the title length figure, "proven live" and the "convert" wording; R2 only in treating
unpublished-draft acceptance as less evidence than it is for a draft-only deliverable, which R2 itself concedes.

## Unresolved, labelled

- **Publishability on production eBay.** R1 claims it for L2 and R2 says it is unverified. Nothing in the evidence settles this,
  and it cannot be settled before an owner-authorized publish. It stays open and is not blocking for draft-only delivery.
- **Whether the in_lot design is a status enum value or a `lot_id` column.** The owner's ruling and brief disagree (R1 §3.3).
  This is a decision for the story author, not something evidence can settle.

## Verdict: open

The claim is plausible and nothing refutes it. It is not settled because nothing is built, and the strongest conditions are
invariants no round can verify: atomic sale, exclusive membership, and the publish/reserve protocol. A story that builds it
should treat these as acceptance criteria:

1. One enforced active-lot-per-card invariant, with transactional acquisition and rejection of members that already hold an
   individual draft or listing.
2. A lot title builder that fits 80 characters (for example "Lot of N <set> cards - <lead players>"), with the full member
   list in the description.
3. A single transaction that marks the lot and all members sold, writes one sale row per member, and has allocations sum
   exactly to the lot price. Idempotent against a replayed manual sale or a later Feature-A import keyed by the lot SKU.
4. A reservation protocol that keeps members blocked while a publish outcome is unknown. The refusal must live in the app and
   the MCP draft paths.
5. Explicit currency, and per-member grades in the description, with a conservative condition for mixed lots.

Confidence: medium. The platform shape is accepted; the build and its invariants are untested.
