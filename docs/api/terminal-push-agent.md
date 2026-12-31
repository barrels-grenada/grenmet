# Automatic delivery of terminal punches (#1314)

**Status:** Design, not built  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-22

Airport HR staff should receive clock punches automatically without opening an inbound connection.
After an outage, staff should be able to process the backlog without counting any punch twice.

## What exists today

API routes start at `/api/v1`. API files are relative to `apps/api/fastapi/`.
The following routes share the prefix `/organisations`. See `src/organisations/push_agents_router.py`,
`push_agents.py`, `models.py`, `schemas.py`, `exceptions.py` and `audit.py` in that directory.

| Route | Behaviour |
| --- | --- |
| `POST /admin/push-agents/pairing-codes` | `organisations.push_agents.pair` and fresh step-up. Returns one `bpc_` code (`bpcs_` with a purpose) for an organisation and label. Default 60 minutes, range 5 to 2880. |
| `POST /public/push-agents/pairings` | Exchange `code` and optional `agent_version` once. The server locks the code. Unknown code 401, used 409, expired or cancelled 410, suspended organisation 403. With `purpose`, `organisation_id` or `binding_id`, a code for something else gets 412. No refusal uses the code up. Limit 10 attempts per minute per source address. |
| `POST /public/push-agents/heartbeats` | Send `Authorization: Bearer bdt_…` and optional version every 300 seconds. The server checks revocation again when it stamps `last_heartbeat_at`. |
| `GET /admin/push-agents` | `organisations.push_agents.read` lists devices, optionally by organisation. Only the token prefix is visible. |
| `POST /admin/push-agents/{device_id}/revoke` | `organisations.push_agents.revoke` and fresh step-up. Repeating it keeps the first revocation time. |

Pairing returns `bdt_<prefix>_<random>` once (8 hex digits, 32 random bytes encoded for URLs). It lasts 365 days.
The server keeps SHA-256 hashes of both secrets.
With `ORG_PUSH_AGENTS_ENABLED` off, code creation, exchange and heartbeat give 404.
Listing and revocation still work. See `tests/organisations/test_push_agents.py`.

`apps/web/admin/src/components/devices/devices-section.tsx` and `apps/web/admin/src/lib/push-agents.ts`
show label, prefix, version if known, last contact, expiry or revocation and a revoke action for authorised users.
After first contact, silence over 15 minutes means lost contact.

**Manual import.** `src/hr/attendance/terminal_router.py` accepts `POST /hr/attendance/terminal-imports`
with multipart fields `department_id`, `terminal` (1 to 60 characters) and `file`. In the same directory,
`terminal_parser.py` reads CSV with header `device_user_id,punched_at` or ATTLOG with a badge, date and time
separated by spaces or tabs. Badge IDs have 1 to 32 characters without whitespace.
Times are Grenada local (`YYYY-MM-DD HH:MM:SS`, also `T` in CSV) and stored as UTC.

`terminal_service.py` allows 1 MiB and 1000 data lines.
`import_export` checks the file and stored scans for repeats. It trims and lowercases the terminal label.
`models.py` enforces `uq_hr_terminal_punch_scan` on `(department_id, terminal, device_user_id, punched_at)`.
Concurrent inserts can give 409. Checks for nearby scans and attendance are separate from this exact match.

Import commits new `hr.terminal_punch` rows as `PENDING`, then immediately decides each in time order.
It can record arrivals and departures through `save_attendance` without a separate approval (ADR-0040).
`GET /hr/attendance/terminal-punches` shows only `UNMAPPED`, `NO_SHIFT` and `REFUSED`.
`POST /hr/attendance/terminal-punches/reprocess` also takes `PENDING`, oldest first, up to 1000.
See [Terminal punch import](contracts.md#terminal-punch-import), #3424 in the same file,
`tests/hr/test_terminal_*.py` and `tests/hr/test_attendance_action_keys.py`.

## Decisions

1. Reuse the device token for one organisation, one location and one purpose (ADR-0080). No general `bk_` key.
2. Start with made-up CSV and ATTLOG exports only.
3. A device only stages punches. It never holds employee permissions or writes attendance. An authorised person processes them.
4. Replay receipts under ADR-0026. Use the same scan key for manual imports and device uploads.

## Proposed design

HR uses the permissions below to register one stable, random `location_id` per department and
normalised terminal label. Only the display name can change. Replacement devices use the same location.
For pairing and manual imports, staff must choose a registered location from a list.
This replaces the typed `terminal` field of the manual import (a contract and screen change in slice 1).
Labels already stored become the first locations, so that earlier scans are still recognised.
The server supplies its stored terminal label. Staff never type the ID or label.
Shared terminals are unsupported until GAA agrees how to split punches between departments.

When issuing a code, check that the department belongs to the organisation (`src/staff/models.py`).
Use a registered HR hook following `src/organisations/product_hooks.py` (ADR-0077).
Bind the location and purpose `terminal_upload` to the code.
Copy both to the device on exchange and show them in the pairing response and administrator list.
Changing scope requires fresh pairing. Devices without a binding can only send heartbeats.
After each pairing, the agent asks the operator to compare the token prefix and location with the
administrator list and confirm on the computer. Until then the paired agent sends only heartbeats.

Check every upload before replay. Share the heartbeat limits in `CurrentDevice` (ADR-0029 pattern).

1. Return 404 while disabled. Limit each source to 120 calls per minute before token lookup (429).
2. Return 401 for missing, malformed, unknown, expired or revoked tokens, user sessions and API keys.
3. Return 403 for a suspended organisation. Limit each device to 6 calls per minute (429).
4. Return 403 for a missing binding, wrong purpose or disabled HR (`src/organisations/service.py`, `is_app_enabled`).
5. Return the same 404 for unknown locations and locations outside the binding or organisation (ADR-0080).

Only heartbeat and upload accept this token. Staff reads, mappings, import, reprocessing and
`PUT /hr/attendance` return 401 for it (`src/dependencies.py`, `src/exceptions.py`).

### Upload and receipt

Use outbound HTTPS only. Verify the certificate and refuse redirects. Send the bearer token with
`POST /hr/public/terminal-uploads/{location_id}` and a fresh random UUID as `Idempotency-Key` per batch.
Read only approved punch exports. Send UTF-8 `text/plain` with just the two CSV fields or three ATTLOG columns.
Never read or send biometric data. Derive organisation and department from the binding. Accept no employee ID.
Before forming a batch, the agent checks each line against the upload rules below.
It sets bad lines aside, sends the valid lines only and reports the count with its heartbeat.

After the access checks, end the transaction and release the connection before reading the body.
Set one deadline for the whole read and answer 408 with `Retry-After` when it passes. Limit the stream as in `src/monitoring/service.py` to 1 MiB (413 above it).
The new route accepts 1 to 1000 data lines. Require 1 to 32 printable characters without whitespace
per badge ID and valid local times in years 2000 through 2099. Check the year before conversion to UTC.
Reject the whole batch with 400 for invalid content, extra columns or a bad line count.
Return only line numbers for row errors. The agent never retries a 400 automatically.

Use `src/idempotency.py` (`RequiredIdempotencyKey`, `run_idempotent`). A missing or blank key gives 400.
Over 255 characters gives 422. Scope by operation and device ID within the organisation. Hash the location ID
and digest of the exact body bytes. For 24 hours identical retries get the original status and receipt.
Changed content gives 409. Concurrent retries wait.

In a new transaction, lock the device and recheck access, including revocation, before replay or claim.
Claim the key, insert the punches and save the batch audit entry and receipt. Commit or roll back together.

Return 201 after commit with only `import_id`, `received_at` (server UTC), `new_punches`, `duplicates` and `too_old`.
The three counts must cover every data line before the agent accepts the receipt.
After 24 hours or a new pairing, the server issues a new receipt and still checks each scan key.

### Staging and processing

Stage in `hr.terminal_punch` with `id`, the four scan fields, `import_id`, `created_at` (receipt time) and
`outcome=PENDING`. Add nullable `device_id` and `location_id` for origin. Leave employee and shift unset.
Stop before `_decide`. Count repeated scans as duplicates even within a batch, except when reopening a scan.

Extend the HR list to show pending batches. Require explicit selection by `import_id` for device batches,
including on reprocess. Show punch and receipt times separately (ADR-0032). In each batch, flag punches
more than five minutes ahead of receipt or over 24 hours late. Keep the original times.
These flags prompt HR to check the clock and source. They do not reject a punch.

Listing, processing and dismissal require `roster.manage` and `attendance.terminals.manage` in the department
(`terminal_service.py`). Lock rows oldest first. Look up badges only in that department's `hr.terminal_user`.
Hold unknown badges as `UNMAPPED` until HR maps them via `POST /hr/attendance/terminal-users` and retries.
Flag every punch older than the current badge mapping's `created_at`.
Before processing a backlog, HR must verify who held each badge at punch time.
Check that employment and shift belong to the department for arrivals and departures.

Keep `timesheet.submit.proxy` and `can_act_on_user` for each employee. Denied writes stay `REFUSED`.
Use `save_attendance` as the employee with `timesheet.submit.self`, roster and revision checks (ADR-0040).
Commit attendance and the punch outcome together per punch.

HR can dismiss a false batch or a single false punch before it counts. Record who dismissed it, when and why.
`DISMISSED` is final. Ignore dismissed punches in hold and repeat checks. Reprocessing always skips them.
Only a trusted source reopens it: a manual import by authorised staff, or an upload from a device that is
not revoked and was paired after the dismissal. Set the row to `PENDING` with the new batch, source and
receipt time. Keep the dismissal history and count it once in `new_punches`. A trusted source also takes
over a scan that is still pending from a revoked device. After a dismissal the screen tells HR to import
the terminal's own export for that period, so that a real punch is never lost with a false batch.

### Offline operation and revocation

Keep the token in the operating system credential store or a file only the service account can read.
Restrict the queue to that account. Never put codes or tokens in logs or command lines.
With the last confirmed settings, save each batch's sequence, binding, bytes, key and export position
to disk in one transaction (ADR-0060 queue pattern). On restart log only the pending count.
When delivery is active, send one batch at a time, oldest first. Retry with the original bytes and key.
Save the receipt before removing the batch. Back off on lost replies and server errors.

Send heartbeats every five minutes while connected. Include the number of batches waiting,
the lines set aside and a pause reason from a fixed list.
Show staff the last accepted upload, queue count and paused state separately from last contact.
Warn staff before the token expires so they can pair again with the same binding. Revoke the old device
once its replacement is confirmed.

Retry slowly when push agents are switched off (404), the organisation is suspended (403), the read took too long (408) or there
are too many calls (429). The upload route marks these temporary refusals with `Retry-After`.
Honour that delay automatically. The header on the 404 shows that the route exists, which the public
source shows anyway. Other refusals except 401 pause uploads until an operator acts.

After revocation the next token check gives 401 even on replay.
On 401 save the stopped state for uploads and heartbeats. Keep the queue until fresh pairing with the same binding.
Keep staged rows for HR, mark their source revoked and require explicit review before processing them.
If the computer is retired or will never pair again, HR accounts for unsent punches.
The local administrator then deletes the queue and any lines set aside.

## Personal data and audit

GAA and GMS own and control their data. Barrels Grenada processes it for them (ADR-0033 amendment).
The only personal fields from a punch are the badge ID and time. Keep no server copy of the file.
Before using real data, GAA must set a fixed [retention period](../privacy/hr.md) for punches.
Delete punch rows and scan keys when the punch time falls outside that period.
An older scan is never stored again: a device upload is accepted and counts it as `too_old`, a manual
import reports it as a line error. One old scan never refuses the rest of a batch. A daily job deletes in
bulk without row history, because history rows would keep the badge and the time.
GAA also decides how long to keep audit history.

Keep pairing and revocation audit entries. Heartbeats are unaudited. Leave manual import history unchanged.
Insert staged rows in bulk without row history. Write one audit entry per batch with receipt time,
organisation, location, device and batch IDs, counts and outcome. A later decision records the punch
and batch IDs, actor, time, old and new outcomes and any reason code. Keep raw rows, badge IDs,
punch times and secrets out of these entries and logs.

## Threats

| Threat | Response |
| --- | --- |
| Stolen credential | Revoke immediately. HR reviews pending batches and dismisses false punches. |
| Replay | Check access first. Enforce receipt replay, the scan key and the retention cutoff. |
| Wrong location | Match the stored binding before any insert. Return 404. |
| Oversized or malformed file | Stop at the byte limit or reject the whole batch. Keep the local copy. |
| Wrong clock | Show both times. HR checks suspect punches against the roster. |
| Badges from another organisation | Never search outside the department. A shared badge number alone cannot prove identity. |
| Wrong computer or wrong person uses the code | If details differ or the code was already used, revoke the unexpected device, review its batches and pair again with a new code. |

## Acceptance cases

| Slice | Case | Expected result |
| --- | --- | --- |
| 1 | `test_replayed_batch_records_once` | Concurrent retries share one receipt. Changed bytes under the same key give 409. After 24 hours a retained scan counts as a duplicate. Processing twice records one arrival. |
| 1 | `test_wrong_location_is_refused` | Another location inside or outside the organisation gives 404. No receipt, punch or attendance is created. |
| 1 | `test_revocation_stops_uploads` | After revocation, replay and heartbeat both give 401. Staged rows remain for HR. |
| 1 | `test_device_cannot_write_attendance_directly` | Upload leaves a mapped punch pending. The token gets 401 for manual import, reprocessing and `PUT /hr/attendance`. Attendance stays empty. |
| 1 | `test_dismissed_batch_does_not_hold_later_punches` | Dismiss a batch. Reprocessing skips it. A manual arrival for the same badge two minutes later counts. A manual import reopens the dismissed scan once; an upload from the same device does not. |
| 1 | `test_scans_older_than_the_period_are_not_stored` | The daily job deletes old punches. A batch with one old scan is accepted, counts it as `too_old` and stores the others. |
| 1 | `test_device_without_binding_cannot_upload` | Heartbeat succeeds. Upload gives 403 and stages nothing. |
| 1 | `test_processing_requires_staff_keys` | Missing either department key gives 403. Missing proxy rights leaves the punch `REFUSED`. Neither writes attendance. |
| 1 | `test_upload_size_and_line_limits` | One byte over 1 MiB gives 413. A batch of 1001 lines gives 400. Neither stages any rows. |
| 1 | `test_departure_in_another_department_is_refused` | A departure leaves an open shift in another department unchanged. The punch gets `NO_SHIFT`. |
| 2 | `test_offline_restart_preserves_pending_batch` | Restart offline with two batches. On reconnect, lose the first reply. Retry with identical bytes and key. Save the receipt before removing the first batch and sending the second. |
| 2 | `test_agent_stays_stopped_after_revocation` | After a 401, restart with a queued batch. The queue survives. No upload or heartbeat leaves the agent. |

## Later slices

1. Amend ADR-0040 decision 1 to require staff processing for device batches. Manual imports keep their own flow.
   Build the server and staff screens with synthetic exports in both formats, an additive migration and the generated client.
2. Build the outbound agent. Demonstrate recovery and revocation end to end.

Before a site trial, GAA must approve the trial, confirm the export format and check that each terminal serves one department.
Exclude biometrics, payroll and satellite or station adapters. The upstream application has no licence. Use ideas only (ADR-0056 item 8).
