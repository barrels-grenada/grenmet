# notifications domain — agent context

**Owner:** Barrels platform (ADR-0009 core). In-app inbox, email and browser alerts.

## How it works
- Browser alerts require device consent and a current sign-in. Recheck access before sending and count retries separately from email (see `docs/api/notifications-reference.md`).
- Modules register events in `events.py` (`register`, `register_sweep`) and call `service.notify(...)` **inside their own transaction**.
- Email is delivered later by the ARQ worker from `NotificationDelivery` rows (`send_notification_emails` every 30 s; daily `run_notification_sweeps`).
- Users choose the bell and the email separately for each event (`NotificationPreference.bell_enabled`, `email_enabled`; the event's `default_bell` and `default_email` apply until they choose). Approval events (`email_mutable: false`) cannot have email muted. **Urgent** events (`urgent=True`) always reach the bell, whatever was chosen, and the bell list shows the word Urgent. With the bell off but the email on, the row exists but is hidden (`in_bell` false) and never counted or listed.
- **Organisation email switch (#4246):** urgent events and `email_mutable: false` events email the people they are meant for even when the organisation saved `email_enabled=false` (about 20 events across domains, e.g. Events `TICKET_ISSUED` and `LISTING_CANCELLED`). Only `enabled=false` stops them. A person's own email choice still applies to urgent events.
- **Receivers** (#2362): every `EventDef` names `receivers` (`events.Audience`: the sender's rule, coarsely). `receivable_events` (also the event's default roles, roles an organisation chose for it that the person holds in that same organisation (#2382),  and any event the person has a preference row for) filters `list_preferences`, and `update_preferences` refuses other keys as unknown (400). A new event must name its receivers.
- **Grouped** events (`grouped=True`, with `group_key`) fold repeats into the recipient's unread notification of the same key (the count goes up, the newest text wins, no second email). With all channels off for a person there is no notification row, so `NotificationOccurrence` remembers the item that was counted, which keeps time-based sweeps idempotent.
- **GMS recipients** (`gms.py`): `gms_staff` uses the live-employment rule (ACTIVE and end date not passed), like the audience (#2382); the duty roster is HR's. `gms.set_duty_roster` is the hook, and `src/hr/roster/duty.py` installs it through HR's manifest `registrations` (#2873), so this module imports no product. With no roster installed (HR switched off) nobody is on shift, so every qualified holder hears. The organisation whose settings and grants choose recipients is `NOTIFICATIONS_GMS_ORGANISATION_ID` (default `gaa`).
- **GMS time-based sweeps** live in the modules that own their data (`gms_sweeps.py` there, listed in the manifest as `notification_sweeps`; #2873); `gms_sweeps.py` here holds only shared helpers and the runner and imports no product module. A failing module or step never blocks the next and the job still succeeds: watch the log (`GMS notification sweep failed`), not the job status. Each sweep, its times and its order: `docs/api/notifications-reference.md`.
- `notify(..., suppress_within=timedelta)` skips anyone already told about the same event and entity inside the window (use it for alerts that repeat; `dedupe_key` stays for exact once-only reminders). An unexpired `NotificationSnooze` (event, optionally one entity, per organisation) makes `notify` return 0 and log. Snoozes are managed under `/api/v1/notifications/snoozes` with `notifications.manage`. An **urgent** event cannot be snoozed (#4207): `create_snooze` answers 409 Conflict with `code` `urgent_event_not_snoozable`, `is_snoozed` ignores any stored snooze on one, and the settings list marks it `snoozable: false`. `until` is shortened to `MAX_SNOOZE` (7 days). An urgent event is also always enabled and always reaches its `default_roles` (saved roles only add to them; `_effective`), and cannot be turned off (409). An empty role list is refused only with default roles.
- **Suppression list** (`EmailSuppression`, unique per lower-cased address): the Resend webhook adds hard bounces (`bounce.type == Permanent`) and spam complaints; replays are no-ops. `service.suppress_email` / `is_suppressed`. Suppression blocks every list for the address but changes no list's subscription row; only the reader's own unsubscribe stops a list.
- **List headers (ADR-0052):** `dispatch._list_headers` builds `List-Unsubscribe` and `List-Unsubscribe-Post` for supported non-transactional templates with an `unsubscribeLink`. Aviation warning notifications carry no list-unsubscribe headers. `send_email(headers=)` passes them to Resend or SMTP. `enqueue_email_once(run_at=)` paces a batch.
- **Public-flow outbox** (`OutboundEmail`): `service.enqueue_email(...)` inside the caller's transaction; it also queues an `email.deliver` platform-outbox row (payload: the row id only), and `outbox_handlers.deliver_email` sends it via `dispatch.send_outbound_row`, so the platform outbox (`drain_outbox`) owns retry, backoff and dead-lettering (a dead mail ends `failed` with its content cleared). `OutboundEmail` is the delivery log: status sent/skipped/failed, `props` and `html` cleared once final. `enqueue_email_once` dedupes on `outbound_email.dedupe_key`. Rows queued before N4a (no `email.deliver` row) are still drained by `send_outbound_emails` -> `dispatch.process_outbound_emails`; remove that path once none remain (query in `docs/api/worker-reference.md`). The `email.send` topic (`outbox_handlers.enqueue_email`, used by bookings and webhooks) sends directly and logs an `OutboundEmail` row. `transactional=False` rows are skipped for suppressed addresses; transactional ones (contact notifications) ignore the list. Rendered templates are listed in `dispatch._OUTBOUND_JINJA` (React Email name to Jinja fallback; `subscription-confirm`, `organisation-invitation`; `card` is rendered outside it, with no Jinja file). Pre-rendered `html` rows need no template; eRegister observation emails use that (`src/eregister/sends.py`). Props (which hold signed links) are cleared after sending or giving up.
- **States of a mail:** `transitions.py` holds the one table; only `mark_sent`, `mark_skipped` and `mark_failed` step a row, and `state_of`, `is_waiting` or the SQL forms read it, never the words. Call `require_waiting` before the provider. A new way to lose a mail is counted in `lost_mail.py`.
- **Useless after, still wanted:** pass `useless_after=` for a code, a reminder or a digest (`usefulness.py`); a warning asks `cap.mail_check` instead. Mail about something that can end needs a `send_check` (or `register_mail_withdrawn`), asked right before each try.
- `aviationmet.warning_changed` is urgent and reaches only active members with a chosen role, by bell and email. Warning state is checked before the notice, and state and eligibility again before email and push, outside the database transaction (`docs/api/notifications-reference.md`).
- **Retries** (`retry.py`, about 12 hours for the outbox) must stay under a day: Resend keeps an idempotency key for 24 hours, and a later try would reach the person twice.
- **Send failures (#2727):** `email.classify_send_failure` is the one place that decides. Permanent is an allow-list and settles the mail; every other 4xx is a configuration fault and is retried at error level. Log the error class only. A `failed` row with no `next_retry_at` is final.
- States, retries, usefulness and failures in full: `docs/api/worker-reference.md`, "States of a mail".
- **Notices (#3454):** `notices.py`, key `notifications.notice.send` (org-scoped): `POST /notices` to a department and/or role (sender excluded, each person's channel choice applies, one audit entry holding the text, ten an hour per sender: 429 with `Retry-After` and `retry_after`). `GET /notices/options` (30 a minute per account) gives the targets and counts through the send's recipient query and `service.count_reachable`; keep them together. No separate stored notice or expiry. Browser alerts follow the recipient's choice.
- Routes: `/api/v1/notifications` (list, unread count, mark read, read-all, preferences).

## Invariants
- Never send email synchronously from a request.
- Only a recipient can read or mark their own notifications (another person's → 404).
- Recipient policy and portal URLs come from `config.py` / deploy env.

## Account deletion and the address (#1629)
`address_log.clear_address` runs inside `auth.service.delete_user`, in its transaction. It anonymises the person's `outbound_email` rows (address to the placeholder, props, html, subject, dedupe key, error text) and erases their `email.send` outbox payloads. Mail not yet final is marked skipped, so the drain never sends it. Bounce and complaint suppression keeps only its hash and is not changed. Deletion also unsubscribes every list (pending rows deleted, confirmed rows keep only the hash) and deletes open organisation and superuser invitations to the address (owner decision 29 Nov 2026). The retention job deletes final `outbound_email` rows 90 days after queueing.

The test's covered set is `outbound_email`, the `email.send` outbox payloads, `audit_entry.changes` and `notification`; none holds the address after deletion. Other stores that hold a raw address, as found in the #1629 review, need an owner decision and are not changed by the deletion:
- `email_suppression.email`: legacy plaintext column (bounce suppression, ADR-0052). Left alone; its removal is the backup-gated migration.
- `contact_message.email`, `contact_data_request.email`: enquiries and data requests, not linked to an account.
- `contacts.contact.email`, `bookings.customer` contact data, `bookings.notify_email` and `bookings.contact_email`: business records (ADR-0028).
- Accepted or revoked `organisation.invitation` rows, and the address the invitation's create audit row recorded.
- `billing.billing_email`: organisation billing address; the person may be the contact.
- Redis: `LoginLockout` keys hold the normalised address for up to one hour (`src/auth/lockout.py`).
- Mail addressed to a previous address (before an email change) is not matched: no address history is stored.

## Tests
`tests/notifications/test_notifications.py`; suppression: `tests/webhooks/test_suppression.py`; outbox: `tests/notifications/test_email_outbox.py`, `tests/subscriptions/test_subscriptions.py`.

## Related
`src/worker/AGENTS.md`, `packages/email-templates/AGENTS.md`, `docs/api/contracts.md`.

- `email_suppression` stores only `email_hash` for new rows (`email` is a nullable legacy column). `is_suppressed` and `suppress_email` hash the address and also match legacy plaintext rows. The plaintext-removal data migration is a separate, backup-gated step (docs/operations/release-runbook.md).

- Business mail (Bookings, Events) sends as "<Business> via Barrels"; Reply-To only for a verified member email (`notifications.sender_identity`); the From address never changes, and `send_email` cleans both values.
- Staff letters (#2269) send as "<First> from Barrels" (`email.staff_sender_identity`): a first name holding a reserved term ("Support", "Security", "GMS", "Barrels", look-alikes folded) gives the default sender, and the staff Reply-To is kept only on the domain of `EMAILS_FROM_EMAIL`, else dropped.

## Outside calls with a transaction open (#2842)

Three exceptions, with reasons: `docs/api/worker-reference.md` → Outside calls with a transaction open.
