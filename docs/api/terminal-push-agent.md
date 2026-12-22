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
| `POST /admin/push-agents/pairing-codes` | `organisations.push_agents.pair` and fresh step-up. Returns one `bpc_` code for an organisation and label. Default 60 minutes, range 5 to 2880. |
| `POST /public/push-agents/pairings` | Exchange `code` and optional `agent_version` once. The server locks the code. Unknown code 401, used 409, expired 410, suspended organisation 403. Limit 10 attempts per minute per source address. |
| `POST /public/push-agents/heartbeats` | Send `Authorization: Bearer bdt_…` and optional version every 300 seconds. The server checks revocation again when it stamps `last_heartbeat_at`. |
| `GET /admin/push-agents` | `organisations.push_agents.read` lists devices, optionally by organisation. Only the token prefix is visible. |
| `POST /admin/push-agents/{device_id}/revoke` | `organisations.push_agents.revoke` and fresh step-up. Repeating it keeps the first revocation time. |

Pairing returns `bdt_<prefix>_<random>` once (8 hex digits, 32 random bytes encoded for URLs). It lasts 365 days.
The server keeps SHA-256 hashes of both secrets. The device has no location or upload purpose.
With `ORG_PUSH_AGENTS_ENABLED` off, code creation, exchange and heartbeat give 404.
Listing and revocation still work. See `tests/organisations/test_push_agents.py`.

`apps/web/admin/src/components/devices/devices-section.tsx` and `apps/web/admin/src/lib/push-agents.ts`
show label, prefix, version if known, last contact, expiry or revocation and a revoke action for authorised users.
After first contact, silence over 15 minutes means lost contact. A heartbeat says nothing about delivery.

**Manual import.** `src/hr/attendance/terminal_router.py` accepts `POST /hr/attendance/terminal-imports`
with multipart fields `department_id`, `terminal` (1 to 60 characters) and `file`. In the same directory,
`terminal_parser.py` reads CSV with header `device_user_id,punched_at` or ATTLOG with a badge, date and time
separated by spaces or tabs. It ignores trailing ATTLOG fields. Badge IDs have 1 to 32 characters without
whitespace. Times are Grenada local (`YYYY-MM-DD HH:MM:SS`, also `T` in CSV) and stored as UTC.

`terminal_service.py` allows 1 MiB (413 above it) and 1000 data lines including errors.
Invalid UTF-8, empty input or too many lines give 400. Good lines survive individual errors.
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
4. Replay one upload under ADR-0026. Recognise each punch permanently across uploads.

## Proposed design

HR uses the terminal management permissions below to register a fixed `location_id` for each department
and normalised terminal label. Keep that label for manual imports and replacement devices. Only the display
label can change. When issuing a code, check that the department belongs to the organisation (`src/staff/models.py`).
Use a registered HR hook following `src/organisations/product_hooks.py` (ADR-0077).
Bind the location and purpose `terminal_upload` to the code.
Copy both to the device on exchange and show them in the pairing response and administrator list.
Changing scope requires fresh pairing. Devices without a binding can only send heartbeats.

Check every upload before replay. Share the heartbeat limits in `CurrentDevice` (ADR-0029 pattern).

1. Return 404 while disabled. Limit each source to 120 calls per minute before token lookup (429).
2. Return 401 for missing, malformed, unknown, expired or revoked tokens, user sessions and API keys.
3. Return 403 for a suspended organisation. Limit each device to 6 calls per minute (429).
4. Refuse absent or wrong purpose or disabled HR with 403 (`src/organisations/service.py`, `is_app_enabled`).
5. Return the same 404 for unknown locations and locations outside the binding or organisation (ADR-0080).

Only heartbeat and upload accept this token. Staff reads, mappings, import, reprocessing and
`PUT /hr/attendance` return 401 for it (`src/dependencies.py`, `src/exceptions.py`).

### Upload and receipt

Use outbound HTTPS only. Verify the certificate and refuse redirects. Send the bearer token with
`POST /hr/public/terminal-uploads/{location_id}` and a fresh random UUID as `Idempotency-Key` per batch.
Read only approved punch exports. Send UTF-8 `text/plain` with just the two CSV fields or three ATTLOG columns.
Never read or send biometric data. Derive organisation and department from the binding. Accept no employee ID.
Bound the stream as in `src/monitoring/service.py` using the manual limits and codes. Reject extra columns,
malformed rows or empty batches in full with 400. Return only line numbers for row errors.

Use `src/idempotency.py` (`RequiredIdempotencyKey`, `run_idempotent`). A missing or blank key gives 400.
Over 255 characters gives 422. Scope by operation and device ID within the organisation. Hash the location ID
and digest of the exact body bytes. For 24 hours identical retries get the original status and receipt.
Changed content gives 409. Concurrent retries wait. Lock and recheck the device for revocation before
claiming the key. Commit or roll back the claim, new punches and receipt together.

Return 201 after commit with only `import_id`, `received_at` (server UTC), `new_punches` and `duplicates`.
The two counts must cover every data line before the agent accepts the receipt.
After 24 hours or a new pairing the same punches get a new receipt with zero new punches.

### Staging and processing

Stage in `hr.terminal_punch` with `id`, the four scan fields, `import_id`, `created_at` (receipt time) and
`outcome=PENDING`. Add nullable `device_id` and `location_id` for origin. Leave employee and shift unset.
Count scan key conflicts as duplicates even within a batch. Preserve earlier outcomes. Stop before `_decide`.

Extend the HR list to show pending batches. Require explicit selection by `import_id` for device batches,
including on reprocess. Show punch and receipt times separately (ADR-0032). Flag future and late punches.
Staff check the clock and source. Never change a punch to server time or discard it for age.

Listing and processing still require `roster.manage` and `attendance.terminals.manage` in the department
(`terminal_service.py`). Lock rows oldest first. Look up badges only in that department's `hr.terminal_user`.
Hold unknown badges as `UNMAPPED` until HR maps them via `POST /hr/attendance/terminal-users` and retries.
Check for each punch that the employment and the shift belong to that department, for a departure too.

Keep `timesheet.submit.proxy` and `can_act_on_user` for each employee. Denied writes stay `REFUSED`.
Use `save_attendance` as the employee with `timesheet.submit.self`, roster and revision checks (ADR-0040).
Today `service.py` commits attendance before the punch outcome. Commit both together per punch
so a crash cannot leave a recorded punch ready for another decision.

### Offline operation and revocation

Keep the token in the operating system credential store or a file only the service account can read.
Restrict the queue to that account. Never put codes or tokens in logs or command lines.
With the last confirmed settings, save each batch's sequence, binding, bytes, key and export position
to disk in one transaction (ADR-0060 queue pattern). On restart log only the pending count.
Unless stopped, resume the oldest unsent or unconfirmed batch with its original bytes and key.
Send one at a time. Save the receipt before removing the batch. Back off on lost replies and server errors.
Honour `Retry-After` on 429. Pause on other refusals for operator review.

Send heartbeats every five minutes while connected. After revocation the next token check gives 401 even on replay.
On 401 save the stopped state for uploads and heartbeats. Keep the queue until fresh pairing with the same binding.
Keep staged rows for HR, mark their source revoked and require explicit review before processing them.

## Personal data and audit

GAA and GMS own and control their data. Barrels Grenada processes it for them (ADR-0033 amendment).
The only personal fields from a punch are the badge ID and time. Keep no server copy of the file.
Propose keeping staged rows until resolved with no timeout, then retaining the row and scan key permanently.
[HR retention](../privacy/hr.md) sets no approved period for punches or audit history.

Keep pairing and revocation audit entries. Heartbeats are unaudited. Record upload and processing
time, action, organisation, location, device, batch and actor IDs where known, counts and outcome.
Exclude rows, badges, punch times and secrets from these events and logs. Marking badges sensitive
as in `src/hr/audit.py` still stores them (`src/audit/registry.py`). Use explicit exclusions for staging.

## Threats

| Threat | Response |
| --- | --- |
| Stolen credential | Protect local storage, limit calls, revoke immediately and inspect pending batches. |
| Replay | Check access first, replay the receipt and enforce the permanent scan key. |
| Wrong location | Match the stored binding before any insert. Return 404. |
| Oversized or malformed file | Stop at the byte limit or reject the whole batch. Keep the local copy. |
| Wrong clock | Show both times. HR checks suspect punches against the roster. |
| Badges from another organisation | Never search outside the department. A shared badge number alone cannot prove identity. |
| Administrator pairs the wrong computer | Compare the prefix and location on both screens before enabling delivery. Revoke and pair again on mismatch. |

## Acceptance cases

| Case | Given | When | Then |
| --- | --- | --- | --- |
| `test_offline_restart_preserves_pending_batch` | Two batches on disk and no receipt | Restart offline, reconnect and lose the first reply | Retry the first batch with unchanged bytes and key. Remove it only after saving its receipt, then send the second. |
| `test_replayed_batch_records_once` | One mapped arrival on a published shift | Retry concurrently, change the body under the same key, then resend the original weeks later. HR processes the first batch twice. | Identical retries share a receipt. Changed content gets 409. The late retry reports one duplicate. One punch and one attendance write remain. |
| `test_wrong_location_is_refused` | A device bound to one location | Upload to another in the same organisation, then one outside it | Both return 404. Neither creates a receipt, punch or attendance. |
| `test_revocation_stops_uploads` | A staged batch and another queued | Revoke, retry the first request and attempt a heartbeat with the old token | Both return 401. The agent stays stopped after restart. The queue and staged rows survive. |
| `test_device_cannot_write_attendance_directly` | A valid device and mapped badge | Upload, then use the token for manual import, reprocessing and `PUT /hr/attendance` | Upload leaves one pending punch. All three staff calls return 401. Attendance stays empty. |

## Later slices

1. Build ingestion and human processing with made-up exports in both formats, an additive migration and the generated client.
2. Build the outbound agent. Demonstrate recovery and revocation end to end.

Before a site trial, GAA must confirm the real export format and allow access to the equipment.
Exclude biometrics, payroll and satellite or station adapters. The upstream application has no licence. Use ideas only (ADR-0056 item 8).

## Questions for architecture and security review

1. What identifies a location? Use one stable ID for each department and normalised terminal pair.
2. How should HR spot clock errors? Flag any future time and delays over 24 hours without rejecting old punches.
3. Can a badge change hands? Require HR to verify its holder at punch time before processing a backlog.
4. How long may we keep scans? Ask GAA to confirm permanent scan retention before using real data.
