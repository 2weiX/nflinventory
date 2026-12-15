

## House rules (violations fail the review)
- Stay in THIS worktree and branch. Do NOT push, do NOT merge, do NOT touch
  package.json's version field, docs/HANDOFF.md, secrets/.env*, or discussion/.
- The orchestrator bumps the version and writes the handoff at merge time.
- Money is integer cents in EUR; convert only at the edges. Pure logic in lib/ with
  node --test tests in lib/*.test.ts. No new UI framework or ORM. The repo is public:
  never put secrets in code or NEXT_PUBLIC_*.
- Follow the existing patterns (read the neighbouring code before writing).
- Gates before you finish: npm test && npm run typecheck && npm run build, all green.
- End your final answer with: STORY_STATUS=done|blocked, then files-changed and the
  test pass counts.

## The story (binding spec from its GitHub issue)
## S21 · eBay surface hardening 🔜 P1 (folded 2026-12-15 from #36, #44, #52)

*As Dennis, when I create, refresh, or publish an eBay draft, the integration behaves
predictably at every edge: the condition it sends is verified against eBay's live
taxonomy, a network retry never creates a second offer, a draft deleted in Seller Hub
does not haunt my inventory, my credentials never ride in eBay's logs, and when eBay
answers "erase failed" I hear about it loudly.*

The story gates the first REAL production draft: the checklist below is what stands
between the sandbox and a live listing mistake.

### What has to be true

- [ ] **Condition IDs verified against the live taxonomy** (from #36): the graded/ungraded
      mapping in `lib/ebayDraft.ts` was authored from memory. Pull category 261328's
      condition values via the taxonomy API in the sandbox and assert the mapping before
      the first real draft.
- [ ] **No duplicate offers on retry** (from #52): `ebayFetch` retries a 5xx on
      POST /offer - if the first POST created the offer but answered 5xx, the retry
      creates a second offer for the same SKU. Re-probe adoption after a retried POST.
- [ ] **PUT never overwrites a published listing** (from #44): check any offer state
      before the PUT inventory_item; the probe gets the same retry/backoff as the
      other calls.
- [ ] **Dead drafts do not haunt the inventory** (from #44): a Seller-Hub-deleted draft
      leaves a local 'draft' row forever - verify via GET /offer/{id}, drop on 404.
- [ ] **Refresh failures are honest** (from #44): separate transient failures from
      `invalid_grant`; warn before `refresh_expires_at` lapses (~18 months).
- [ ] **Credentials stay out of eBay's logs** (from #44): the Supabase JWT rides in the
      OAuth state URL today - carry a server-side nonce row instead; derive per-purpose
      keys with HKDF.
- [ ] **Erase is complete and loud** (from #52 + #44): account deletion leaves
      `lots.ebay_offer_id/ebay_item_id/ebay_sku` and `sales.ebay_*` behind - null the
      columns or record the owner's scope decision; and a 200-with-failed-nonempty erase
      answer means eBay will NOT retry - alert beyond the log line.
- [ ] **Rate-limit hygiene** (from #52): scanHandler's `hits` map never evicts user keys;
      the comps route has no rate limit, so any signed-in user can burn the shared
      20 req/min cap with `?refresh=1`.
- [ ] **Documented v1 limits** (from #44): marketplace/currency/category hard-codes are
      fine for v1 - document them; the draft route needs a fetch timeout.

### Acceptance

- [ ] The condition mapping passes against the live sandbox taxonomy (test committed).
- [ ] A retried POST /offer ends with exactly one offer for the SKU.
- [ ] A Seller-Hub-deleted draft disappears from the app's draft list on next refresh.
- [ ] The OAuth state parameter carries no JWT.
- [ ] Erase with failed non-empty raises an owner-visible alert.
- [ ] Rate limits: two rapid comps refreshes from one user do not starve the shared cap.

---
*Binding spec: this issue body is the story's binding text (board doctrine, 15 Dec 2026).
Folded from #36 (condition IDs), #44 (draft minors), #52 (eBay/networking audit tier;
item 1, the /api/sheet relay, was fixed separately as a security fix).*


## Additional item for this builder (orchestrator addition)
The brief's issue text says the /api/sheet open relay "was fixed separately" - it was
NOT. Fix it here too: `app/api/sheet/route.ts` requires the signed-in session like the
other routes and caps the fetched export size (reject beyond ~5 MB), with a test.
