# push domain — agent context

**Owner:** Barrels platform. Browser Web Push (VAPID, `pywebpush`) for public CAP alerts and signed-in staff.

## Tables
`push_subscription` (unique `list_key` + `endpoint`; `p256dh`, `auth`, `created_at`, `last_success_at`, `failure_count`). The public list has no account links. `staff_push_subscription` holds each opted-in endpoint, its keys and the account and browser IDs.

## Flow
- `GET /api/v1/push/vapid-public-key` returns `enabled` and the key. `POST /api/v1/push/subscriptions` (10/min per IP) upserts a browser; `DELETE` removes it by endpoint. Both answer 503 / no-op safely when keys are unset.
- The endpoint must be https on a known push service (`constants.ALLOWED_ENDPOINT_SUFFIXES`): the worker POSTs to it, so never widen this to arbitrary hosts (SSRF). `service.send` checks it again before every send (a row off the list is removed, never sent) and never follows a redirect (`NoRedirectSession`, #2389). `endpoint_is_allowed` also refuses backslashes, whitespace, credentials or any `@` in the authority, ports other than 443 and non-plain hosts, and needs urllib3's host to equal urlsplit's: they disagree on `https://evil\@fcm.googleapis.com`.
- On CAP publish the worker job `publish.push` (`src/cap/publish/push_channel.py`) sends `{title, body, url, tag}` to each `gms-alerts` browser in the order of their ids, those that already failed in this job last. No transaction is open during a send (#2842); after each one the outcome and `job.result["delivered"]` are committed together, so a retry sends only to browsers not in that list. A run starts a send only while `SEND_BUDGET_SECONDS` of the batch are left; it saves the browser it had reached (`job.result["next_hook"]`) and who had a turn without getting the message (`job.result["tried"]`), and the next run goes on there. Such a run uses no attempt while it still reaches browsers for the first time. A 404/410 deletes the subscription; every other failure fails the job so the dispatcher retries.
- `failure_count` is the number of messages in a row that failed for a reason of the browser's own, at most one per job; at `WEBPUSH_MAX_FAILURES` the subscription is dropped. It counts a refusal and unusable keys (`SendOutcome.counts`), and no connection, a DNS failure or a broken-off answer (`unreached`) only for a browser that never had a message. A timeout, 401, 403, 408, 429 or 5xx never counts: an outage must not sign people off. The outcome changes a row only while it still has the keys that were used: a browser that renewed its subscription meanwhile keeps it, and the retry sends to the new keys.
- Settings: `WEBPUSH_VAPID_PUBLIC_KEY`, `WEBPUSH_VAPID_PRIVATE_KEY` (secret), `WEBPUSH_CONTACT`. Generate a pair with `python -m src.push.cli generate-vapid` (prints only; never write `.env`).

## Invariants
- Keep staff consent separate from CAP. Only the same account and endpoint can resume alerts after sign-in. A locked staff session still qualifies (see `docs/api/notifications-reference.md`).
- Public push is a copy of CAP. Never send from a request; background work stays in the ARQ worker.
- Never log the private key or endpoints.

## Tests
`tests/push/test_push.py`, `tests/cap/test_cap_channels.py`, `tests/cap/test_warning_send_order.py`.
