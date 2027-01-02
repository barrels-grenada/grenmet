# Stores reference

**Status:** Active reference  
**Owner:** Barrels platform  
**Last updated:** 2026-12-23

How budget requests work, moved out of `apps/api/fastapi/src/stores/AGENTS.md` so agents load it only when they work on that area. The AGENTS.md file keeps the rules, the steps table, the deputy rules and the role table for administrators. Paths are under `apps/api/fastapi/`.

## Purchase orders (#1894)

The `purchase-orders` switch defaults off in every environment. Enabling it still
requires the organisation's `purchasing` entitlement, explicit role grants and
current employment in the department. See [access](auth-reference.md#purchase-orders)
and [routes](contracts.md#stores-purchase-orders). The owner supplies the first
department, its people and all limits. Nothing is seeded.

- The preparer selects an approved, undelivered, single-line requisition they
  can read in their department. Only one draft, waiting or approved order
  can use a requisition at a time. After rejection or withdrawal a new order
  starts approval from the beginning. `purchases._source` checks it again on edit and submission.
  The asset must be in service in that organisation. Work Orders checks through
  `organisations.product_hooks`. The supplier is text. Budget reference, year
  and equipment identify the cost without posting to stock or a budget ledger.
- A policy administrator saves ordered levels per organisation, department and
  currency. Each level has a name, an inclusive minimum, primary signers and
  optional backups. The first covers every total. Equal minima require separate
  decisions. The administrator cannot name themselves or supply the policy for
  an order they requested or prepared.
- Before submission, each level reached by the total needs a live signer or
  backup other than the requester and preparer. A refusal names the level
  in the draft and in the submission error. If a signer loses access later,
  the submitted order still waits for that step.
- Submission copies the complete terms and level list into a new
  `purchase_round` row. Each applicable level needs one approval, in order,
  based on the full payable line total including charges. All amounts are
  integer minor units in the order currency. No conversion or multiplication
  by quantity. Later settings affect future submissions only.
- Backups can act immediately. The order carries the current candidates for
  the inbox. Exclude the requester, preparer and previous signers. Check live
  grants, membership, account and employment again at decision time. If nobody
  qualifies, restore an eligible signer or have an independent policy administrator
  return the order with a reason. There is no automatic substitution or skipped step.
- A return allows editing. Resubmission starts at the first level with a new
  round and preserves earlier decisions. Rejection and withdrawal end the order.
  Final approval makes the order immutable and printable. Dispatch is manual.
- The order row lock serialises decisions. The last approval also locks the
  organisation and Grenada calendar year's counter with an atomic upsert.
  Decision, number, history and retry record commit together. Rollback and
  retries leave no gaps. Numbers restart each year. The fiscal year is separate.
  No background job or notifications.

**Retention.** Account erasure retains the organisation's orders,
frozen terms and levels, decision reasons, timestamps and account IDs as a
business record. Detail resolves all names in one lookup, using account IDs
from the order, levels and decisions. Names stay out of stored rounds and
decisions. Erased accounts display “Former staff member”.
Erasure removes eligibility. Supplier, budget reference, amounts, decisions'
reasons and the copied terms and levels are sensitive in shared history.
There is no scheduled purge of these records. Keep personal details out of
free text.

## Budget requests (#1894, `src/stores/budget.py`)

A supplied `X-Barrels-Organisation` on a budget request, deputy or Stores access
endpoint must match the employment context the API uses for that operation. A
mismatch returns 403. The header is optional. Draft creation holds the
employment row through the write and files the draft under that employment's
department.

In Ops, a page beyond the end of a budget list links to the last page of the
same list. A request's balance is the difference between the entered budget
amount and the amount asked for on that request.

- **Organisation and department** come from the asker's employment record, never from the client. A role counts at the organisation the person works in, while the grant is live: one held at another organisation opens nothing here. A draft is seen only by the asker, also after it is cancelled: `submitted_at` is empty until the request is sent and again after a return, and others read only what was sent; a request outside the caller's reach is 404. A change to a draft (`PATCH`) replaces its content, except that a body without `currency` keeps the stored one. `waiting_for_me=true` is part of the SQL query (before paging) and must agree with the `can_decide` flag of the detail.
- **Rules for every step**: nobody decides about their own request, and nobody decides twice in one round (a database unique constraint as well as a check). The row is locked while deciding; the second of two simultaneous deciders gets 409 and nothing is written twice. Every decision is an inserted row, never changed; a return starts a new `round` (decisions of earlier rounds stay in the detail).
- **When the person who asks holds a step** (decided 23 Dec 2026): that step is signed by nobody and is recorded as a `not_needed` row for the round (worked out once, at submit, with the scope used for deciding). The last step is never left out: the organisation's named deputy (`budget_deputy`, one row per organisation) signs it instead; without a deputy, or when the deputy is the asker, submit answers 409. A deputy must already hold a role with the read key (the seeded `stores-budget-deputy`), or naming them is refused (422), because they could not open the request. **A request keeps the deputy it reached the last step with**: that person is stored on it (`deputy_user_id`, set when it reaches the last step, cleared by a return), and the notice, the reading rule, `waiting_for_me` and the decision all use the stored person, not today's deputy row. With no deputy who can sign at that moment (none named, the asker, no longer employed, lost the role, or already signed an earlier step of the round) the column stays empty, the detail says `waiting_for_deputy`, the people who name the deputy are told, and the next person named takes it (a stored deputy who can still sign keeps it). Nobody names themselves. **A deputy the asker named does not count for the asker's own requests**: submit is refused (409) with a plain sentence, a request reaching the last step gets no stored deputy (`waiting_for_deputy`), and the hand-over never gives a request to its own asker's choice; another administrator naming the same person again is the way out (naming always records who named and when, hands over waiting requests and sends the notice). Naming a deputy, submitting a request and approving a step take the account locks, then the organisation's advisory lock, then the deputy row if it exists, then any request rows. `waiting_for_deputy` is also true when the stored person can no longer sign. The person named is told that they were, and how many requests wait for them (a number only). The rule lives only in the `BUDGET_STEPS` rows (`when_asker_holds`).
- **Checking the appointment.** When naming a deputy, send `replaces` to check the previous deputy's user ID or `state_key` to check the appointment itself, even if the same person was named again. Both are optional. Each omitted field skips its check. Null expects no appointment. A mismatch returns 409. The API checks the candidate's active employment and read grant under the deputy lock before updating the appointment or handing over requests.
- **Repairs after the outside review**: a decision body names `step` and `round`, compared under the lock (409 when moved on); the deputy reads only requests waiting for them or decided by them (`_readable` and its SQL twin `_visible`); change and submit need the asker's present department to equal the request's (cancel stays possible); submit re-checks the deputy; the change history uses `budget.read_visibility`; amounts, details, reasons and notes are `sensitive` in the audit trail; what a step may pass over is `transitions.budget_targets`, derived from `BUDGET_STEPS`. **Nobody left to sign** (one person holds two steps, or the accounts office is one person who asks): the organisation gives the role to one more person, and the request goes on (see the next point).
- **When nobody can take the next step** (`budget_signers.py`): `nobody_can_sign` is worked out on every read from the holders of the step's key who work here, can open budget requests, did not ask for it and signed no other step of the round (the accounts office may have signed one). Superusers are not counted: the step belongs to the people who were given the role. `nobody_since` marks one time that it happens; it is part of the key of the notices, so each time is told once. The asker is told that the request is still open. The job also tries to notify whoever can resolve it: the superusers for a missing role (they alone give the budget roles), the holders of `stores.budget_deputy.manage` for a missing deputy. Checked when a request moves, and every 15 minutes by the job `check_budget_signers`, because people leave and lose roles while a request waits. A snoozed notice can go out on a later check in the same episode, using the original dedupe key. When somebody gets the role, they are told that the request waits. The notice to the superusers has a text no organisation can change (`EventDef.fixed_text`), and goes out once per Grenada day for each organisation, role and department. One check that fails stops no other; the run then ends as failed.
- **The deputy administrator** reads whether the named deputy can sign and how many requests wait: with that deputy, with an earlier one who can still sign, and with nobody (numbers only), and is told when that changes (`budget_deputy.can_sign` holds what the last check found).
- **A new request is saved once for each key**: `client_key` with a hash of the content on the request itself, unique for each asker, with no expiry.
- **A decision stores what it was made on**: the requested amount and currency of the round and whether the deputy signed (`not_needed` rows too: the amount at submit, no deputy). A later round with another amount leaves earlier rows as they are. The requested amount is above zero; the currency is one of XCD, USD, EUR, GBP (enum in the contract, check in the database).
- **Cancel** until the first yes of the round (the table allows it from every waiting state because skipped steps can leave the request waiting at the director or general manager; the service refuses once a yes exists).
- **Draft versions.** Edits and submissions advance `revision`. Returning for changes advances `round`. The service checks both values under the request lock for edits, submissions and cancellations. A cancellation from a page opened before submission needs a fresh read.
- **Notices** (`notifications.py`): eligible holders of the next decision role are told (`stores-budget-manager`, `-director`, `-general-manager`), excluding the requester and earlier signers in this round; eligible organisation-wide Accounts recipients are told after approval; the named deputy alone when the last step is theirs; the asker is told of a rejection, a return, the last yes and the receipt. Request notices can include the number, department and asker. Dedupe per request, round and event. They link to the page of the request in Ops (`/<org>/budget/<id>`), so the person needs a membership of the organisation in Ops besides the role. A missing-deputy notice goes only to validated deputy administrators and gives the request number as its only template variable. Notices about a missing or changed deputy link to `/<org>/budget/deputy`; the notice to who gives the roles carries no link.
- Open (see the pull request): attachments such as a quotation, a link to purchase orders or stock, an amount below which a step is left out, a budget table to check the budgeted amount against, and who receives when the accounts office is the asker.
