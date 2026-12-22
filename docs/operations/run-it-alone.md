# Run it alone: the eight operations

**Status:** Active reference. A one-page index, not a replacement for the runbooks it links. Nothing here has been practised unaided yet (see "Practice record").  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-22  

One person runs this platform, sometimes from a phone at night. This page lists
the eight operations that person must be able to do alone before hurricane season
(1 June 2027). Each section says when to do it, the steps that exist today, what
"good" looks like, and where the detail lives. Anything the docs cannot answer is
under **Gap**: read it as the next piece of work, not as a step to guess.

**Phone key.** **[phone]** works from a browser or the GitHub app. **[computer]**
needs a terminal or a trusted machine. A step marked **[phone]** is possible by
design, but nobody has timed it on a phone yet.

**Rules that apply to all eight.**

- The repository is public. Never paste a secret, a key or a log with personal
  data into an issue, a pull request or a chat.
- Agents do not deploy to production, merge to `main` or approve a deployment.
  The owner does (`AGENTS.md`, Never).
- If something is wrong and you are unsure, the incident runbook has the first 15
  minutes: [incident runbook](incident-runbook.md).

The health checks used below (API answers, readiness) are in
[infrastructure, Health Checks](../infrastructure.md#health-checks).

---

## 1. Deploy to staging and to production

**When.** Staging: automatic, every weekday hour at :17 from 08:17 to 17:17
Grenada. Production: when the owner answers yes to the daily release summary
(about 07:30 and 13:30 Grenada) and publishes a release.
**How long.** Not measured. The staging smoke run and the production deploy each
take a while; the production deploy then waits for your click.

**Staging (automatic).**

1. Do nothing. `promote-staging.yml` opens and merges the `dev` to `staging` pull
   request; `pipeline-staging.yml` then deploys it
   (`release-runbook.md`, section 2). **[phone]**
2. Check the deploy: `gh run list --workflow=pipeline-staging.yml --limit 1`
   **[computer]**, or the Actions tab on GitHub **[phone]**.
3. Read the `Staging Smoke` comment or issue. Only a green run (smoke and
   journeys on that exact commit) lets the commit go to production
   (`release-runbook.md`, section 2).

**Production.**

1. Read the release summary comment on the sprint tracking issue and reply yes or
   no. The reply must come from the owner account and name the version and the
   staging sha (`release-runbook.md`, "Daily release approval"). **[phone]**
2. Merge the `staging` to `main` pull request with the exact command in its body:
   `gh pr merge <n> --merge --match-head-commit <approved sha>`
   (`release-runbook.md`, section 3). **[computer]** (the GitHub page's Merge
   button also works: **[phone]**, but it does not check the sha).
3. Draft the release: `gh workflow run draft-release.yml`, or **Actions →
   Draft Release → Run workflow** **[phone]**. Read the notes, add the checklist
   items in "Release notes checklist", then press **Publish release** on the
   Releases page **[phone]** (`release-runbook.md`, section 4).
4. Approve the deployment: open the `Production Pipeline` run, **Review
   deployments**, tick `production`, **Approve and deploy** **[phone]**
   (`release-runbook.md`, section 4).
5. If the deploy fails, read the red phase name in the run summary
   (`deployment.md`, "Reading a failed deploy"). A failure in the `smoke` phase
   rolls back by itself (see section 2).

**Good looks like.** Readiness answers `{"status":"ready"}`:

```bash
curl -fsS https://api.staging.barrels.gd/api/v1/utils/ready/
curl -fsS https://api.barrels.gd/api/v1/utils/ready/
```

Then open the app domains and sign in (`release-runbook.md`, section 5, "Verify
prod"). **[phone]**

**Detail.** [Release runbook](release-runbook.md), [deployment guide](../deployment.md)
(Parts 3 and 4, "Reading a failed deploy"), [staging promotion automation](staging-promotion-automation.md).

**Gap.**

- No documented time for any step, and no phone-only run of the production path.
- The self-hosted runner can be offline, and a job then queues silently. The fix
  (`svc.sh start`) is **[computer]** only, over SSH (`deployment.md`, "Runner is
  offline"), and no doc says how to reach the server from a phone.
- The `staging` to `main` merge needs the sha command. No doc gives a phone-safe
  way to do it.

---

## 2. Roll back production

**When.** A release is live and wrong: errors, a broken page, readiness not 200.
Do it before you debug. **How long.** Not measured; it is one redeploy.

1. Decide whether the database allows it. Read the release's migration list in
   its notes. A rollback never undoes migrations; it is safe only when the
   migrations were additive (`release-runbook.md`, "Rollback / redeploy",
   "Database"). A `CONTRACT =` migration in the release means stop and ask for
   help. **[phone]** (reading)
2. Find the last good release and its digests:
   `gh release list --limit 3`, then
   `gh run list --workflow=pipeline-prod.yml --limit 5`; the run summary lists
   the image digests. **[computer]** (the same pages exist on GitHub **[phone]**)
3. **Actions → Deploy → Run workflow**: `environment=production`,
   `image_tag=production-sha-<commit>` of the last good release, and
   `image_digests` copied from that run summary. Tick `manual_redeploy` only when
   no digest list exists (`release-runbook.md`, "Rollback by digest"). **[phone]**
4. Approve the deployment as in section 1, step 4. **[phone]**
5. Do not republish an old release to retry it (`deployment.md`, "Rollback to
   previous version").

Automatic rollback is on (`AUTO_ROLLBACK_ENABLED=true`). It acts only when the
`smoke` phase fails; any other failed phase opens an incident issue and waits for
you (`release-runbook.md`, "Automatic rollback").

**Good looks like.** The run is green, readiness answers `ready`, and the Verify
prod spot-checks pass. **[phone]**

**Detail.** [Release runbook, rollback](release-runbook.md#rollback--redeploy),
[incident runbook](incident-runbook.md).

**Gap.**

- Before rolling back below the admin console roles release, sessions must be
  revoked with a database command (`release-runbook.md`, the paragraph at the top
  of "Rollback / redeploy"). There is no documented way to run it from a phone.
- A rollback is refused when a release changed a database the older image does
  not know. The only recovery then is to roll forward or restore, and no doc
  gives a quick decision list for that moment.

---

## 3. Restore a backup (and test that you can decrypt it)

**When.** Data is wrong or lost and a rollback cannot fix it, or once a month to
prove the backups open. **How long.** The scheduled drill's restore step took
about 1.5 minutes and the whole run under 2 minutes in November 2026; the drill
fails if it takes over 2 hours (`restore-drill.md`, status line and "What it
checks"). A real recovery has no recorded time.

**Prove it works (monthly, [computer], on a machine that holds the key).**

1. The scheduled **Restore Drill** runs on the 1st (newest set) and the 15th
   (oldest set) at 05:30 UTC. If none ran this month, dispatch it: **Actions →
   Restore Drill → Run workflow**, environment `production`. **[phone]**
   (`restore-drill.md`, "Run it" and "Schedule").
2. The drill cannot decrypt, because the private key is offline. Do the manual
   test after the drill on the 1st: download the newest `.age` object of
   `app_prod`, then
   `age -d -i ~/path/to/age-key.txt -o app_prod.dump <object>.dump.age`, then
   `pg_restore --list app_prod.dump`. Delete the plaintext afterwards
   (`restore-drill.md`, "Encrypted backups", "Monthly manual decrypt test").
   **[computer]**
3. If decrypting fails, the backups are unreadable: stop and raise it at once.

**Real restore ([computer], isolated host only).**

1. Decrypt one dump as above.
2. `RESTORE_CONTAINER=grenmet-restore-1 scripts/production/restore-core.sh app_prod.dump`
   (`restore-drill.md`). It restores into a throwaway container, never into
   production.
3. Before any irreversible migration, the deploy blocks unless the newest nightly
   dump of each database is fresh (`release-runbook.md`, "Backup gate").

**Good looks like.** The drill run is green; the manual test lists the dump's
contents with no error; the restored database shows the expected tables.

**Real dates recorded in the docs.** Drill run 41789991594 passed on 2026-11-04
and run 42679143332 on 2026-11-09, which closed
[#926](https://github.com/barrels-grenada/grenmet/issues/926)
(`restore-drill.md`, status line). These were scheduled runs, not the owner's
manual decrypt test.

**Detail.** [Restore drill](restore-drill.md), [point-in-time recovery](pitr.md),
[ADR-0021](../adr/0021-timed-recovery-drill.md).

**Gap.**

- No runbook turns a restored copy into the live database: `restore-core.sh`
  stops at an isolated copy "for a person to inspect". Putting restored data back
  into production is not written down.
- The application check of the drill (`api_check`) has never run, so recovery
  time of the running application is unverified.
- Point-in-time recovery has a test procedure on staging only
  (`pitr.md`, "Restore to a timestamp (staging test procedure)"); no production
  procedure.
- The key is held offline by the owner. Nothing in the docs says where the two
  copies are or how to fetch one at night.

---

## 4. Rotate a secret

**When.** Every secret yearly, and at once after any suspected leak
([ADR-0035](../adr/0035-secrets-management.md), point 4).
**How long.** Not measured.

What the docs give today is a skeleton, not a runbook:

1. Treat a possibly exposed credential as burned. Rotate it in the provider
   first, then in the GitHub environment secret, then redeploy
   (`incident-runbook.md`, "First 15 minutes", minutes 2 to 5). **[phone]** for
   the GitHub part: **Settings → Environments → staging or production →
   Environment secrets** (`deployment.md`, section 1.2).
2. Redeploy with **Actions → Deploy → Run workflow**, the same environment and
   the current release image tag (`deployment.md`, Part 4, "To retry an existing
   release"). **[phone]**
3. Some secrets cannot rotate silently. Changing `EMAIL_HASH_PEPPER` makes stored
   hashes unmatchable (`docs/env.md`, [ADR-0035](../adr/0035-secrets-management.md)).
   Changing the CAP signing key has its own steps: [CAP signing key](cap-signing-key.md).
   A CAP webhook secret rotates in the desk (`cap-reference.md`, "Webhooks").

**Good looks like.** The deploy is green, readiness answers `ready`, the feature
that used the secret works, and the old value is dead at the provider.

**Detail.** [ADR-0035](../adr/0035-secrets-management.md),
[secrets to environments](secrets-to-environments.md) (which secret lives where),
[CAP signing key](cap-signing-key.md).

**Gap.** A dedicated rotation runbook is being written under issue
[#2484](https://github.com/barrels-grenada/grenmet/issues/2484). Until it lands,
no document lists each secret with its provider steps, its blast radius or its
verify command, and the inventory is kept outside the repository by design.

---

## 5. Add a permission key

**When.** A new action needs its own gate (for example a new button only some
staff may press). **How long.** A normal pull request: the work is in
`docs/playbooks/full-stack-feature.md`. **[computer]** throughout.

1. Pick a name `<entitlement>.<resource>.<action>`. Declare it in the owning
   module's `register.py` as a `PermissionDef` (key, description, and `risk` or
   `entitlement` where needed). A non-standard `risk` is two-step
   (`apps/api/fastapi/src/auth/AGENTS.md`, Permissions and Change checklist).
2. Use it in the route: `require_permission(current_user=…, permission_key=…)`
   (`AGENTS.md`, Always; `docs/playbooks/full-stack-feature.md`).
3. Decide which default roles hold it, in `src/auth/permissions.py`
   (`DEFAULT_ROLES` and the key lists it defines). Without a grant, only
   superusers hold the key.
4. Rewrite the frozen snapshot on purpose:
   `PERMISSION_CATALOGUE_UPDATE=1`, then run
   `apps/api/fastapi/tests/auth/test_permission_catalogue_snapshot.py` through
   `scripts/agents/api-env.sh` (the docstring of that test). The review sees
   exactly which keys changed. `test_permission_registry.py` fails if the key is
   used but not declared.
5. Regenerate the contract and client if a route changed: the `api-change` skill
   (`.claude/skills/api-change/SKILL.md`). Never hand-edit `openapi.json` or
   `packages/api-client/src/gen/`.
6. Open the pull request into `dev`. Every pull request needs a clean
   `security-reviewer` pass (`AGENTS.md`, Git).

**Good looks like.** The snapshot test passes, the route answers 403 without the
key and 200 with it, and a holder of a role that carries it can use it. Authorization matches on the key only (`permissions.py` docstring).

**Detail.** [Auth module notes](../../apps/api/fastapi/src/auth/AGENTS.md),
[full-stack feature playbook](../playbooks/full-stack-feature.md).

**Gap.**

- Adding a key to an **existing** role that already has holders has no documented
  step. The precedent for cancel and expire keys used a migration that copied
  every holder (`cap-reference.md`, lifecycle paragraph), but there is no
  how-to.
- There is no way to do this from a phone, and no emergency path ("give one
  person one key tonight") other than the staff admin screens, which are not
  described in one place.

---

## 6. Issue and cancel a warning

**When.** A forecaster must publish a weather warning, or withdraw one that is
wrong or no longer needed. Cancelling a wrong warning is the first thing to do
in a P1 (`incident-runbook.md`). **How long.** Not measured.

**Issue ([phone] works: the desk is a web page).**

1. Open `https://cap.barrels.gd/desk` and sign in with a GMS staff account that
   holds the keys in the table at the top of "Roles and keys"
   ([CAP desk acceptance](cap-desk-acceptance.md#roles-and-keys)).
2. **New warning**: headline, Status, hazard, Product and Colour, at least one
   parish, **Expires**, description. **Save draft**. On production a new warning
   starts as **Actual**. Check Status before you save.
3. On the alert page: **Validate**, tick the review box, **Request review**,
   validate again, **Approve**, validate again, **Publish**, then **Publish now**
   (steps 3 to 8 of the acceptance sheet). You may approve your own warning while
   the self-approval policy is on; a colleague reviews it afterwards.
4. Emergency only: **Emergency publish** needs `cap.alert.publish_emergency`
   (`cap-duty-supervisor`), a written reason and skips approval.

**Cancel.** On the published alert page, under **Change or withdraw**, type a
**Cancellation reason**, **Cancel alert**, **Confirm cancellation**
(acceptance sheet, step 10). It sends a public Cancel message. It needs
`cap.alert.cancel` (`cap-publisher`, `cap-duty-supervisor`, `cap-admin`). An
expired warning cannot be cancelled.

**Good looks like.** After publishing, the state is **PUBLISHED**, **In effect**
holds the card and, for an Actual public alert, the CAP XML opens at
`/feeds/alerts/<identifier>.xml`. After cancelling, the original is
**CANCELLED**, a Cancel message sits under **In effect**, and the RSS lists it as
"Cancelled" (acceptance sheet, steps 9 and 11). Practise with **Exercise** on
staging first; an Actual alert on staging still reaches real subscribers (read
"Who an Actual test alert reaches").

**Detail.** [CAP desk acceptance](cap-desk-acceptance.md), [CAP reference](../api/cap-reference.md),
[CAP signing key](cap-signing-key.md).

**Gap.**

- The acceptance sheet is marked **Not yet run**. The cycle has never been
  executed by anyone, on staging or production.
- No production desk checklist exists; the sheet covers staging only.
- If publishing fails with a CAP format or signing problem, the sheet says what
  the desk shows but not what to do next at night.
- Signing is off until the key and certificate are set; the docs do not say
  whether production has them (not stated, check with the owner).

---

## 7. Diagnose a red CI run

**When.** A pull request check or a push to `dev` is red.
**How long.** Not measured. Do not re-run blindly.

1. List the failing checks: `gh pr checks` on the pull request, or
   `gh run list --branch <branch> --limit 5`. **[computer]**. The same list is on
   the pull request's Checks tab. **[phone]**
2. Write down the top three causes and the fastest test for each, then read the
   failing log: `gh run view <id> --log-failed`. **[computer]**; the log is also
   on the run page. **[phone]**
3. Confirm the root cause before fixing. Make the smallest fix, then run the same
   command that the workflow runs (`.claude/skills/ci-triage/SKILL.md`, steps 1 to 6).
4. If the same check fails twice on the same error, stop and report the raw
   output (`AGENTS.md`, Always, failure budget).
5. If the cause is outside your task, file an issue from structured fields, never
   raw log text (`ci-triage`, step 7).
6. A red deploy is read from its phase name (`deployment.md`, "Reading a failed
   deploy"). A red `Staging Smoke` run can be re-run on the same commit with
   `gh run rerun <run-id> --failed` (`release` skill).

**Good looks like.** The check is green on the pull request head, and for a push
to `dev` the dev run is green (`gh run list --branch dev --limit 3`).

**Detail.** The [`ci-triage` skill](../../.claude/skills/ci-triage/SKILL.md),
the [`release` skill](../../.claude/skills/release/SKILL.md),
[deployment guide, troubleshooting](../deployment.md#troubleshooting).

**Gap.** The skill assumes the `gh` command line. No phone-only procedure exists
for reading a failed log and deciding to re-run or fix, and no list says which
failures are known flaky.

---

## 8. Add a station

**When.** A new observing station must be registered in eRegister, the register
that holds the observations and sends them to WIS2. **How long.** Not measured.

1. Get the station's WIGOS identifier from GMS. Never guess or invent one; it is
   set once and cannot change (`apps/api/fastapi/src/eregister/AGENTS.md`).
2. Sign in with an account that holds `eregister.stations.manage`
   (`src/eregister/register.py`). Add it with
   `POST /api/v1/eregister/stations`: `wigos_id`, `source_kind` (`manual` or
   `automatic`), `manual_hours_utc` (manual only, required, not empty) and
   `active` (`docs/api/contracts.md`, "Station registry"). **[computer]**
3. For station pressure, set the amounts with
   `PUT /api/v1/eregister/stations/<id>/settings`. Another station starts empty
   (`docs/api/eregister-reference.md`).
4. Leave sending off until observers are ready: sends are refused for a station
   that is not registered or inactive, and
   `PUT /api/v1/eregister/stations/<id>/sending` with `{"enabled": bool}`
   needs `eregister.stations.sending` (`contracts.md`).

**Good looks like.** `GET /api/v1/eregister/stations/<id>` returns the station
with the right kind, hours and `active: true`, and a change-history entry exists.
For the model case read the 78958 checks in
[the 78958 cutover](eregister-78958-cutover.md).

**Detail.** [eRegister 78958 cutover](eregister-78958-cutover.md),
[observation network inventory](observation-network-inventory.md),
[WIS2 publishing runbook](wis2-publishing-runbook.md),
[eRegister reference](../api/eregister-reference.md).

**Gap.**

- No screen: the docs and code show the add and edit routes but no page in the
  admin apps calls them. Today it is an API call with a signed-in session, which
  is not a phone task.
- No end-to-end "add a station" checklist. The SURFACE and wis2box side (station
  list in wis2box, WIGOS in the SURFACE station table) is described only for
  station 78958 and is partly superseded
  (`wis2-publishing-runbook.md`, top note).
- The observation network inventory is "Open questions", so station names, ids
  and owners are not recorded.
- Automatic and hybrid stations have no write path to the observation store yet
  (`eregister-reference.md`: the SURFACE and automatic CSV paths "do not exist
  yet").

---

## Practice record

Fill a row each time you do the operation unaided, with no help from an agent or
from a person. Leave a row empty until it is true. Nothing in the docs records a
manual, unaided run, so the dates are blank. The only dates the docs hold are
the scheduled restore drills in section 3, which are not the owner's unaided run.

| Operation | Date last done by the owner unaided | Result |
| --- | --- | --- |
| Deploy to staging and to production | | |
| Roll back production | | |
| Restore a backup, with the manual decrypt test | | |
| Rotate a secret | | |
| Add a permission key | | |
| Issue and cancel a warning | | |
| Diagnose a red CI run | | |
| Add a station | | |
