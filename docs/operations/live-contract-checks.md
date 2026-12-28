# Live API contract checks

**Status:** Running. Both nightly sweeps (staging and production) run on a schedule from `main`; the five-minute subset runs on each server only where the monitoring install has the contract account set (see "Setting it up")  
**Owner:** Barrels Grenada engineering (operator: repository owner)  
**Last updated:** 2026-12-26

**Issue:** #2927

CI fuzzes every endpoint against a test database, the staging smoke
checks a fixed page list and production has uptime monitors, but none of them
checks the live API's signed-in replies against the contract. These checks do.
Every check is a GET, but they are not side-effect free: the sign-in opens a
session and the sign-out closes it, and the Events app sign-in has lasting
effects. The first sign-in to Events grants the contract account the
`events-member` role and an app connection (the scheduled subset does this on
production too). On staging, `GET /events/me/profile` and `/events/me/network`
create that account's public Events profile on first use. The checker does not
set it private (the route is a `PATCH`, a write); it is a staging test account,
so leave it.

| Part | Where | When | Scope |
| --- | --- | --- | --- |
| Nightly sweep | `.github/workflows/live-contract.yml` (GitHub-hosted runner) | 03:23 Grenada every night, and on dispatch | Staging: every GET that needs no parameters, anonymously and as each configured role |
| Nightly production sweep | `.github/workflows/live-contract.yml` › `production` | 03:23 Grenada every night, and on dispatch | Production: the short read-only allowlist `sweep.production`, anonymously and as the member account only, against the contract of the release production runs |
| Scheduled subset | `scripts/monitoring/probe.py` on each server (the probe runner) | Every 5 minutes | Staging and production: sign-in plus one read per main module |

Both use one checker, `scripts/monitoring/contract.py` (Python standard library
only, like the rest of the probe runner), and one configuration file,
`scripts/monitoring/contract-checks.json`. Tests: `scripts/monitoring/test_contract.py`
(run by CI with the other monitoring tests).

## What is checked

For each reply, against `apps/api/fastapi/openapi.json`:

- the status code is one the operation lists (`500` never is);
- a signed-in request is never refused with `401`;
- the content type is one the status lists;
- a JSON body matches the schema: types, required fields, enums, constants,
  `anyOf`/`oneOf`/`allOf`, arrays, nested objects and the `date-time`, `date`
  and `uuid` formats. Fields the schema does not list are allowed unless the
  schema says `additionalProperties: false`.

Problems name the endpoint, the JSON path and what was expected, never a value
from the reply. Neither the summary nor the probe journal holds a response body,
a token or a credential.

A **contract gap** is a `401` or `403` from a protected route whose contract does
not list that status. The route refuses as designed, so the run stays green and
the summary lists the gap under "contract gaps"; fix it by adding the status to
the route's `responses`.

The sweep only calls **reviewed** paths: `sweep.approved` in
`contract-checks.json` lists every GET someone has checked for
side effects and heavy work: parameterless ones, and 13 whose required values are
dates, a period or a catalogue key (`sweep.params`, fixed past dates, query values only, never
a real record id). A new GET stays out (listed as "not reviewed yet")
until it is added, and `test_contract.py` fails in CI when the repository
contract gains one that is neither approved nor in `sweep.skip`. Exports and
downloads (`/api/v1/cap/statistics/export.csv`, the profile photo) and routes
that call out and store the answer (`/api/v1/payments/org/connect`) are skipped.
The `admin` role only calls its own short allowlist, `sweep.roleScope.admin`.
Events routes take an Events app session, and Events refuses an account token with `401` on purpose (ADR-0016). `sweep.appSessions.events` lists them: the `member` role also signs in to the app (`POST /api/v1/auth/apps/events/login`, same account, no extra secret) and calls them with that token; roles not listed do not call them. Each path names the statuses it must answer: `200` for member routes and `403` for the organiser and moderator routes, because the contract member is neither (a `200` there means the member gained privileges). One route (`accountTokenRefused`, `/events/me/tickets`) is also called with the account token and must answer `401`, so the ADR-0016 refusal stays monitored. The scheduled subset's `events` journey uses the same session (`appSession` on the check). If #3106's `sweep.appSession` list and `expectStatusSignedIn` are on dev, remove them: this replaces them.

Contract paths are data from the commit under test, so only plain API paths
are ever called: a path must start with `/api/` and may hold only letters,
digits, `.`, `_`, `~`, `-`, `/` and `{}` (no `..` or `//`). Anything else is
refused before any request, reported as a failure, and the built URL is
checked again against the allowlisted origin before the token is attached.
Text from the contract appears in the summary and the issue only inside code
spans, with backticks replaced and `@` broken, so it cannot add markup or
mention anyone.

The sweep also leaves out, and lists in the summary, GETs that need a path or
required query parameter, stream events, or take another credential (an
organisation API key, a scanner pairing). To bring a parameterised route in, add
known staging values under `sweep.params` in `contract-checks.json`, for example
`"/api/v1/hr/staff/{staff_id}": {"path": {"staff_id": "<a staging test id>"}}`.
`sweep.skip` lists routes left out on purpose, with the reason.

## Production sweep

Production is only ever read. The `production` job calls the paths listed in
`sweep.production` in `contract-checks.json` (reviewed GETs: the member's own
account, bookings and organisation lists, public weather and alerts, readiness)
and nothing else; a path outside the list is reported as "not on the production
list". It signs in as the member account only: no staff or admin role, and no
app sessions, because the Events app sign-in grants a role and an app
connection. `test_contract.py` fails if a listed path is not a reviewed GET, is
an app-session route, an admin route or an export. The only writes are the
sign-in and sign-out of the contract account's own session. The job fails (not
skips) if the member secrets are missing, and a failure opens or updates one
issue labelled `live-contract-production`, but only after two failed nights in a row (a night is a completed scheduled run on `main`; manual dispatches and branch runs are not counted; one blip stays a red run with a note in the summary; `scripts/ci/contract-alert.mjs`, tests beside it). A failure while the issue is open adds a comment; the next clean run closes it.
The tracking issue is found by that label and by author (the workflow's bot),
so a label added by someone else never makes the job comment on or close another
issue.

The contract is the one of the tag in the ref of the last successful
`production` environment deployment (`scripts/monitoring/contract_ref.py`, read
through the deployments API with `deployments: read`; the deploy job runs in
that environment, so each release records one). With no such deployment it falls
back to the newest `vX.Y.Z` tag. Only plain `vX.Y.Z` names are accepted.

Member-only is enforced when the run starts: a `sweep.production.roles` that is
anything but `["member"]` is refused, so staff or admin accounts present in the
environment are never signed in. Besides the sign-in and sign-out POSTs, the
checker may call the token refresh POST (`/api/v1/auth/sessions/access-token`) for the same
session when a run outlasts the access token; it sends only that session's own
token. A path listed in `sweep.production` that is missing from the contract is
shown as a warning line in the summary (the run stays green); remove or fix the
entry.

The job reads its secrets from the `production-contract` environment (locked to
`main`), as `PRODUCTION_CONTRACT_MEMBER_EMAIL` and
`PRODUCTION_CONTRACT_MEMBER_PASSWORD`, not from `production`, which is limited
to release tags and waits for a reviewer. Setup:
[secrets to environments](secrets-to-environments.md).

## Accounts and settings

Each account is a dedicated test account used for nothing else. Create it like
any other account, give it only the roles its name says, and keep two-factor
authentication off (the checker cannot answer a code).

At setup and after each Terms or Privacy Notice update, the fixture owner checks
sign-in through each app the checker uses. For Events, sign in with the designated
member account in each environment that checks Events and complete any required
agreement there. This includes the staging sweep and the five-minute checks on
both staging and production wherever they are enabled.

Account sign-in is exempt from the app-login agreement gate. When Events returns
`403 terms_acceptance_required`, handle the agreement before rerunning the
sweep. For another 403 response, record its reason before choosing a fix.
[Agreement gate #4047](https://github.com/barrels-grenada/grenmet/issues/4047) · [Events sweep #4517](https://github.com/barrels-grenada/grenmet/issues/4517)

The checker's sign-ins show in the
account's session list as client type `contract-check` with the user agent
`Barrels-Contract-Check/1`, and each run signs out again. The checker never
opens a web page, so the account produces no web analytics (GA4, PostHog); the
API's aggregate request counters do include its requests. Its sign-ins send no
new-device email: the API names a device from a browser and system in the user
agent, and the checker's user agent has neither.

The checker reads `CONTRACT_<ROLE>_EMAIL` and `CONTRACT_<ROLE>_PASSWORD`
(optional `CONTRACT_<ROLE>_ORGANISATION`, sent as `X-Barrels-Organisation`). A
role without both is reported as "not configured" and skipped, never failed. It
sends them only to `https://api.staging.barrels.gd` or `https://api.barrels.gd`
and never follows a redirect.

| Name | Kind and place | Used by |
| --- | --- | --- |
| `STAGING_CONTRACT_MEMBER_EMAIL`, `STAGING_CONTRACT_MEMBER_PASSWORD` | Repository secrets | Nightly sweep, role `member`: a personal account with no staff role |
| `STAGING_CONTRACT_STAFF_EMAIL`, `STAGING_CONTRACT_STAFF_PASSWORD` | Repository secrets | Nightly sweep, role `staff`: approved staff with read-only roles in a staging test organisation |
| `STAGING_CONTRACT_STAFF_ORGANISATION` | Repository variable (optional) | The staff account's organisation ID, when it belongs to more than one |
| `STAGING_CONTRACT_ADMIN_EMAIL`, `STAGING_CONTRACT_ADMIN_PASSWORD` | Repository secrets (optional) | Nightly sweep, role `admin`: a staging-only superuser that calls only `sweep.roleScope.admin`. Never create one on production |
| `PRODUCTION_CONTRACT_MEMBER_EMAIL`, `PRODUCTION_CONTRACT_MEMBER_PASSWORD` | `production-contract` environment secrets (locked to `main`) | Nightly production sweep, the member account |
| `CONTRACT_MEMBER_EMAIL`, `CONTRACT_MEMBER_PASSWORD` | `staging` and `production` environment secrets | The scheduled subset. `deploy.yml` passes them to `scripts/monitoring/install.sh`, which writes them to `/etc/grenmet/monitoring.conf` (mode 0600) |

Production uses a member account only: no staff role, no organisation, so a
leaked credential reads nothing but its own empty account.

## Alerting

The nightly sweep fails its run and opens (or comments on) one issue titled
"Live contract checks failed" with the label `live-contract`; the summary names
each failing endpoint and role. The next clean run closes the issue. The
production sweep is quieter: its issue (label `live-contract-production`) opens
only after two failed nights in a row.

The subset becomes one probe target per check, named `api-contract-<id>` (for
example `api-contract-me`), so it follows the probe runner's existing rule: an
incident opens after two failed runs in a row, or when half of the last hour
failed, and closes after about 20 quiet minutes. One failed run never alerts.
After a failed sign-in, or a request that got no answer, the remaining checks of
that run are recorded as not run instead of each waiting for a timeout. With
`PROBE_INCIDENTS_ENABLED=true` each target opens its own Better Stack incident,
whose title names the endpoint; without it, a failing target withholds the probe
runner heartbeat, which alerts after its 10-minute grace. A maintenance window
for `api` also covers every `api-contract-*` target.

**Status page (#2198):** link the "Sign-in and accounts" component to the probe
runner heartbeat (or, with incidents on, show the `api-contract-*` incidents).
The admin console can read the same targets from the probe journal later.

## Reliability targets

Written down in `contract-checks.json` under `targets` and reported next to
each result. Availability is the share of five-minute samples that were up over
a calendar month; the latency budget flags a slow request in the summary but
never fails it. Initial values, 7 Dec 2026, to review after a month of samples.

| Check | Journey | Availability | Latency budget |
| --- | --- | --- | --- |
| `sign-in` | Sign in | 99.5% | 1500 ms |
| `me` | Load my account | 99.5% | 800 ms |
| `notifications` | Notification bell | 99% | 800 ms |
| `organisations` | Switch organisation | 99% | 800 ms |
| `bookings` | My bookings | 99.5% | 1000 ms |
| `events` | My tickets | 99.5% | 1000 ms |
| `weather` | Issued forecasts | 99.5% | 1000 ms |
| `cap` | Active weather alerts | 99.9% | 800 ms |

## Running it by hand

From the repository root, with the account in the environment of your shell
(never in a file in the repository):

```bash
python3 scripts/monitoring/contract.py --environment staging --mode subset
python3 scripts/monitoring/contract.py --environment staging --mode sweep --out /tmp/contract.md
```

Exit code 1 means at least one check failed. Dispatch **Live API Contract** from
the default branch to run the sweep in GitHub.

## Setting it up

The nightly sweeps are on: scheduled runs fire from `main` only and have run nightly since mid-December. These steps are what a new environment needs.

1. Create the staging accounts above (member, staff; admin optional) and add
   their repository secrets. Add the staff account with **Users → Add staff**
   ([staff onboarding](staff-onboarding.md#add-staff-in-one-step)): one form
   covers the account, department, approval and roles.
   That account signs in with an emailed code and has no password, but the checker
   needs one (`CONTRACT_STAFF_PASSWORD`; without it the staff role is skipped, not
   failed). Sign in once with the emailed code, then use **Users → Manage → Help
   this person sign in** ([help somebody
   sign in](staff-onboarding.md#help-somebody-sign-in-who-cannot-receive-email-codes)):
   the account holder chooses the password on the page behind the code. Store it as the
   `STAGING_CONTRACT_STAFF_PASSWORD` repository secret.
2. Create the member accounts on staging and production and add
   `CONTRACT_MEMBER_EMAIL` and `CONTRACT_MEMBER_PASSWORD` to the `staging` and
   `production` environments.
3. Deploy with `MONITORING_DEPLOY_ENABLED=true`, or rerun the monitoring
   install by hand with the same two values added (see
   [analytics and monitoring](analytics-monitoring.md#heartbeats-and-installation)).
4. Create the `production-contract` environment and its two secrets (see
   [secrets to environments](secrets-to-environments.md)), using the production
   member account's values.
5. The nightly schedule runs once the workflow is on the default branch; dispatch **Live API Contract** once to check it by hand.
