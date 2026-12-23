# Airport access passes

**Status:** Active API reference for #1888 (ADR-0067)  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-23

Use an account session and `X-Barrels-Organisation` under `/api/v1/passes/org`.
The organisation must have `passes` enabled. There are no API key scopes or
default grants. An owner with two-step sign-in can grant and revoke roles for
others through the [team routes](organisations-reference.md). Owners, admins
and superusers need a named grant to use any operation below.

## Routes and roles

Paths below are relative. Permission keys start with `passes.`. All roles
can use `GET /levels` (`levels.read`). Paged responses contain `data`, `count`,
`page` and `size`. Counts apply the same filters as the page.

| Role | Method and path | Key suffix |
| --- | --- | --- |
| `passes-applicant` | POST /applications | applications.submit |
| Applicant | POST /applications/{pass_id}/resubmit | applications.resubmit |
| Applicant | GET /personal-data | applications.export |
| `passes-security-manager` | PUT /levels | levels.save |
| Manager | POST /applications/{pass_id}/approve | applications.approve |
| Manager | POST /applications/{pass_id}/return | applications.return |
| Manager | POST /applications/{pass_id}/reject | applications.refuse |
| Manager | POST /applications/{pass_id}/revoke | cards.revoke |
| `passes-security-desk` | POST /applications/{pass_id}/issue | cards.issue |
| Desk | POST /applications/{pass_id}/lost | cards.lost |
| Desk | POST /cards/{pass_id}/return | cards.return |
| Desk | POST /check | cards.check |
| Desk | POST /visitors | visitors.issue |
| Desk | POST /visitors/{visitor_id}/return | visitors.return |
| Desk | GET /visitors (`overdue=true` for those past their time) | visitors.read |
| Desk and manager | POST /search and GET /applications/{pass_id} | applications.read |

## Application and review

The initial level codes are `restricted` (whole restricted area),
`ramp-terminal` (ramp and terminal), `ramp-operator` (vehicle operator on
the ramp), `terminal` (terminal building) and `landside`. PUT a code, label
and enabled flag to add or override an organisation choice. The application
keeps the label selected at submission. Disabling a level blocks new selections.

Submit `applicant_name`, `company`, `phone`, `level_code`, `action`,
`conditions_version` and `agreed: true`. The API records the signed-in account
and acceptance time. Actions are `new`, `renewal`, `replacement`,
`change_details` and `other` (requires `note`). Renewal and replacement
require `previous_id` belonging to the same account and organisation.

| From | Allowed next states |
| --- | --- |
| submitted | approved, refused, changes_requested |
| changes_requested | submitted, with a corrected application and fresh agreement |
| approved | issued, or refused with `withdraw_approval: true` |
| issued | returned, lost, revoked, replaced, expired |

All other states are final. A return for correction, refusal, loss or
revocation requires a nonblank `reason`. Self-approval is forbidden (403).
Row locks serialise decisions. Issue
takes the applicant's account lock first, as account deletion does. An incompatible move or duplicate issue
returns 409. A foreign record ID and an unknown ID both return 404.

Issue supplies `number`, `valid_from` and `valid_to`. The API records the
issuer and time. Numbers are case-insensitive and unique within the
organisation. Each pass can have one issued successor. Renewal leaves the
prior card on its original dates. Replacement immediately ends an issued
card in the same transaction. A lost predecessor remains lost.

## Desk and privacy

- POST a JSON body with `number` to check. The only fields returned are
  `valid`, `level`, `valid_from` and `valid_to`. Foreign and unknown numbers
  give the same false result with null details. Both dates are inclusive in
  Grenada. The check enforces midnight independently of worker progress.
- Search accepts `status`, `q` (literal name, company or number),
  `expiring_days` and `waiting`. Waiting selects other applicants' submissions
  for managers, approved applications for the desk and corrections for the
  applicant. Use `?waiting=true` on the applicant's paged JSON export.
- Visitor passes record `visitor`, `company`, `host`, `escort` and `hours`
  (1–24 from issue). The list holds every visitor pass that is out until it
  is returned, and `overdue=true` keeps only those past their time.
- The hourly worker records each 30-day and 7-day reminder with its
  notification. It catches up a missed threshold while the pass is still
  issued and unexpired. When both were missed, or a pass is issued for
  seven days or less, one reminder is sent. The holder must still have
  applicant access.
- Loss and revocation enqueue `opslog.entry_post` with a generic message,
  time and opaque record reference. Audit excludes personal and free-text
  values. Account deletion revokes issued passes, clears applicant details
  and unlinks applications. The number remains reserved against reuse.
  Visitor, host and escort are free text without an account link. Account
  deletion and export never guess identity by name.
