# Notifications reference

**Status:** Active reference  
**Owner:** Barrels platform  
**Last updated:** 2027-01-02

How parts of `src/notifications` work. The rules a change must keep are in `apps/api/fastapi/src/notifications/AGENTS.md`.

## GMS time-based sweeps

The worker job `run_gms_notification_sweeps` runs every 5 minutes. Each sweep lives in the module that owns its data (`src/{cap,eregister,wxproducts,wxwatch}/gms_sweeps.py`) and is listed in that module's manifest as `notification_sweeps` (#2873). `src/notifications/gms_sweeps.py` holds the shared helpers and the runner (`run`, `run_steps`).

- **Failures:** a failing module or step is logged (`GMS notification sweep failed`, `extra.sweep`) and the next one still runs, so the job succeeds. A missing database is the exception: it fails the job after the other modules ran.
- **Order:** modules run in `DOMAINS` order, wxwatch last. eRegister runs `send_failed` (WIS2 and observation email alerts) before it opens its own database.
- **Failed warning deliveries** are CAP's `delivery_failed` (main database only, same `send_failed:cap_job:<id>` dedupe key).
- **Forecast overdue:** 15 minutes late, up to six hours. It reads `wxproducts.validation.DAILY_ISSUE_HOURS`: the three land forecasts plus the 05:00 Marine Forecast. The marine one is kept out of `ISSUE_HOURS`, which land-forecast selection, expiry and file names read.
- **Missing hourly observation:** from 15 minutes past, manual hours only, via the station schedule.
- **Others:** warning expiring, failed sends, queries and new NHC products.
- **Recipients** come from department-scoped role grants; `duty_forecasters` batches its permission lookups.

## Notification email retries

Notification email retries last about 12 hours by default. Urgent events get 52 attempts at most 15 minutes apart, ordinary events 11 attempts at most four hours apart. No retry goes out a day after creation or later.

## Aerodrome warning notices

`aviationmet.warning_changed` goes to active members who hold a role chosen for it in Barrels HR (Setup, Notifications). Bell and email are required for them, with the normal environment email rules, and the email carries no list-unsubscribe headers.

The worker checks the warning's state before it creates a notice, and the state and the recipient's eligibility again before email and browser delivery. A five-minute delivery lease marks the message as being sent, so the database transaction is released meanwhile.

Clearing the role list stops both channels. An urgent event with default roles still requires a nonempty list. A cancellation goes to everyone currently eligible, even if it overtook the issue notice. Earlier references come from each recipient's bell history across the amendment chain. If a replacement ends, the end notice goes only to eligible people told about an earlier warning who missed the replacement email. The delayed amendment and the expiry event share one deduplication key. Cancellation and end notices are useful for one day.

## Staff browser alerts

The device switch is voluntary. When the push keys are configured, staff can enable alerts in Profile → Notifications. Urgent alerts follow the device switch. Other events also need the person's `push_enabled` choice. The public CAP list stays separate.

Turning on replaces any old browser subscription before subscribing with the current key. Turning off removes the account's registration and unsubscribes the browser. The last account to enable an endpoint owns it. A person can keep ten devices. Adding an eleventh replaces the oldest signed-out device, or returns 409 when all ten are signed in.

Signing out stops delivery and preserves the choice. On load, the signed-in shell silently calls `POST /api/v1/push/me/subscriptions/status` only with permission already granted and a subscription present. The endpoint and account must both match to bind the saved choice to the new browser sign-in. The call cannot create consent or transfer it between people.

Queueing, sending and device replacement use the same session rule. At least one unrevoked sign-in for this account and browser must be live or locked and unlockable. A closed page and an idle staff lock still receive alerts. An idle ordinary session and an expired session do not. The worker checks account activity, membership for organisation events and the event choice before delivery.

Each device has its own delivery row and lease. The worker releases the transaction before sending a neutral title and inbox link. A gone endpoint is removed. Each drain counts consecutive retryable failures separately for email and push. After three, it leaves that channel for the next run and continues the other in arrival order.
