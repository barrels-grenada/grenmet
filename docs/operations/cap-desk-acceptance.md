# CAP warning desk: forecaster acceptance (staging)

**Status:** Cycle run on staging, sheet not signed off. The owner ran the whole cycle once by hand on 22 December 2026 with an Exercise ([Run record](#run-record)). The rows below were not ticked, Run 2 (Actual) has not been recorded, and GMS has not signed off (#918). Written 2026-12-20 from the code on `dev`; the steps were last changed on 2026-12-22, after that run.  
**Owner:** GMS (sign-off); maintained by Barrels Grenada engineering  
**Last updated:** 2026-12-23  
**Applies to:** staging only (`https://cap.staging.barrels.gd`)

**Sprint 4 goal this sheet proves:** on staging, a GMS forecaster runs a whole
warning cycle on the warning desk: draft, approve, publish, cancel.

The warning desk is the only desk. The old GMS Admin CAP desk was retired
(#2277), so nothing here compares against it. Run the steps in order and tick
**Pass** or **Fail** in each row; write what you saw in **Notes**, and copy the
alert identifier into the notes of step 3 so the later steps can use it.

You run the cycle **twice**:

- **Run 1, Exercise.** Safe: the status is Exercise, so nothing is sent to
  subscribers or webhooks, and the alert is **not on the public CAP feeds** (see
  step 9). Two exceptions: a cancellation (or emergency publish) that goes out
  with a CAP format or signing problem still notifies duty staff
  (`notify_schema_mismatch` in `src/cap/notifications.py`), and the public
  warning list `/api/cap/warnings` includes the alert, labelled as an Exercise,
  so anyone can read it through `api.staging.barrels.gd`, as well as on the
  staging weather site. **Run 1 alone proves the Sprint 4 goal.**
- **Run 2, Actual.** Needed only to see the alert on the public feed and in the
  public CAP XML, because the public CAP feeds carry only `Actual` alerts with
  scope `Public` (`apps/api/fastapi/src/cap/public_queries.py`). It sends real
  messages: read the next section first, and give the alert an obviously fake
  headline such as `TEST ONLY staging acceptance`.

Finish Run 1 before starting Run 2.

## Who an Actual test alert reaches

**Do not start Run 2 until the owner has checked the list below and agreed.**
The same applies to **every Actual publish anywhere on this sheet**, including
the [Later](#later-not-part-of-the-goal-cycle) items: use Exercise there.
Publishing an `Actual`, `Public` alert on staging reaches:

| Channel | Who receives it |
| ------- | --------------- |
| Email | **Every confirmed `gms-alerts` subscriber on staging, on any domain** (suppressed addresses excepted). `NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS` limits staff notifications only; this path does not check it (`src/cap/publish/email_channel.py`; `send_outbound_row` and `_deliver_outbound` in `src/notifications/dispatch.py`). |
| Webhooks | Every webhook whose status is Active. |
| Browser push | Every browser subscribed to `gms-alerts`, when the push settings below are all present. |
| Newsletter | Every confirmed `gms-newsletter` subscriber (suppressed addresses excepted), if the daily digest is on (flag `newsletter-digest`, else `NEWSLETTER_DIGEST_ENABLED`) and the alert is published and not expired at 07:30 Grenada time (`src/cap/newsletter_source.py`). |
| Duty staff and the author | A notification within an hour of the warning's expiry, if it is still published (`src/cap/gms_sweeps.py`). |
| GMS staff | A bell notification and email to GMS staff except the person who published; this email does follow the domain limit. **Request review** also notifies approvers. |
| Anyone with the address | `api.staging.barrels.gd` is open without the Cloudflare Access sign-in (`docs/deployment.md`), so the public CAP endpoints under `/api/cap/` can be read by anyone. |

**Cancelling sends again** to email, push, webhooks and GMS staff, and so
does any Issue update you publish.

Check these first:

1. `https://admin.staging.barrels.gd/mailing-lists/gms-alerts` and
   `.../mailing-lists/gms-newsletter`: who is confirmed (needs
   `subscriptions.read`). They list email sign-ups, not browser push
   subscriptions.
2. `https://cap.staging.barrels.gd/desk/integrations`: which webhooks are Active
   (needs `cap.integrations.read`; of the CAP default roles only `cap-admin`
   holds it).
3. The staging settings, by name only (ask engineering; never copy a value
   here): email sends when `EMAILS_FROM_EMAIL` and either `RESEND_API_KEY` or
   `SMTP_HOST` are set; browser push when `WEBPUSH_VAPID_PUBLIC_KEY`,
   `WEBPUSH_VAPID_PRIVATE_KEY` and `WEBPUSH_CONTACT` are all set;
   `NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS` limits the staff email only; the
   newsletter digest is on as in the table above.

## Before you start

| #   | Check                                                                                                                                                                                                                                                                   | Done |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| P1  | Staging is behind Cloudflare Access (`docs/deployment.md` lists `cap.staging.barrels.gd` as "staging 401" to anonymous requests). Open `https://cap.staging.barrels.gd/desk` and pass the Access sign-in with your `@barrels.gd` email first.                              | [ ]  |
| P2  | The desk then sends you to single sign-on at auth.staging.barrels.gd (`/auth/start`). Sign in as a GMS staff account. If you see "Desk sign-in is switched off", the staging secret `CAP_SSO_CLIENT_SECRET` is not set: stop and tell engineering.                                  | [ ]  |
| P3  | Your account holds the keys below. Without `cap.alert.read` the desk says "No access to CAP warnings". A missing key hides its button (it is not greyed with a reason).                                                                                                    | [ ]  |
| P4  | The CAP approval policy exists in HR Setup (Submit stops with "Configure the CAP approval policy in HR Setup before submitting" otherwise; `service.submit_alert`). Staging normally has it from the baseline seed (`src/baseline/catalogue.py`); you only learn at step 6. | [ ]  |
| P5  | The Cloudflare caching check at the end of this page has been done once.                                                                                                                                                                                                   | [ ]  |

### Roles and keys

The cycle needs these permission keys. The default roles
(`apps/api/fastapi/src/auth/permissions.py`) split them like this, so a
forecaster usually needs more than one role:

| Step       | Key                                      | Default role that holds it                    |
| ---------- | ---------------------------------------- | --------------------------------------------- |
| Open desk  | `cap.alert.read`                         | every CAP role                                |
| Draft      | `cap.alert.create`, `cap.alert.edit`     | `cap-author`, `cap-duty-supervisor`, `cap-admin` |
| Request review | `cap.alert.submit`                   | same                                          |
| Approve    | `cap.alert.approve`                      | `cap-approver`, `cap-admin`, `gms-lead`       |
| Publish    | `cap.alert.publish`                      | `cap-publisher`, `cap-duty-supervisor`, `cap-admin` |
| Cancel     | `cap.alert.cancel`                       | `cap-publisher`, `cap-duty-supervisor`, `cap-admin` |

**One account runs the cycle.** The author may approve their own alert while
the CAP approval policy allows it (`allow_self_approval`, on by default for GMS;
ADR-0023 amendment of 2026-12-20). The warning is then **self-approved**:
publishing is not delayed, the desk shows "Self-approved — review pending", and a
second person marks it reviewed afterwards. The owner's staging account holds
`cap-author`, `cap-approver` and `cap-publisher`; `cap-admin` (every key above)
also works. `cap-duty-supervisor` cannot approve, and `cap-admin` cannot emergency
publish. A **second account** holding `cap-approver` only (it carries
`cap.alert.review`) is needed for step 7b. If the policy is switched off
in HR Setup, approving your own alert is refused (step 7c).

## Run the cycle

Status for the **Run 1** column is `Exercise`; for **Run 2** it is `Actual`.
Tick one box per run.

The page checks the warning by itself when it opens and after every change of
state ("Validation passed."). **Check again** shows only when the check failed,
could not run or is more than 10 minutes old. Each step is one button, one tick
and one button; a button that is off says why next to it.

| #   | Action                                                                                                                                                                                                                                                                                                                                                                                                                                     | Expected result                                                                                                                                                                                                                                                                                                                                                         | Run 1 | Run 2 | Notes |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----- | ----- |
| 1   | Open `https://cap.staging.barrels.gd/desk`. Sign in if asked. Look at the sidebar.                                                                                                                                                                                                                                                                                                                                                         | You land on **Warning board**. Sidebar group **Warnings** shows **Board** and **New warning** (needs `cap.alert.create`). Your name is at the bottom of the sidebar.                                                                                                                                                                                                     | [ ] P / [ ] F | [ ] P / [ ] F |       |
| 2 | Read the board. | Five columns always show, even empty: **Drafts**, **Awaiting approval**, **Approved**, **In effect**, **Ended**. Each says "No drafts." and so on when empty. Channel chips show only with `cap.integrations.read` (`cap-author`, `cap-approver` and `cap-publisher` do not hold it), and cover webhooks and failed delivery jobs only: they cannot show whether email or push is on. Before Run 2, use [Who an Actual test alert reaches](#who-an-actual-test-alert-reaches). | [ ] P / [ ] F | [ ] P / [ ] F | |
| 3 | **Draft.** Press **New warning**. In **Message** type a headline (Run 1: `EXERCISE staging acceptance`; Run 2: `TEST ONLY staging acceptance`), set **Status** (Run 1 `Exercise`, Run 2 `Actual`) and keep **Scope** `Public`. In **Hazard** pick an event from the list. In **Level and risk** first choose the **Product** `Warning` (the **Colour** choice then appears), then pick Yellow. In **Affected areas** pick at least one parish. In **Timing and sender** set **Expires** to a time later today. Write a **Description**. Press **Save draft**. | The page leaves the editor for the alert page. A red "Status: Exercise. This is not a live warning" box shows in the editor for Exercise. The alert shows state **DRAFT**, type **Alert**, a long identifier (copy it into Notes), your headline, **Severity Moderate** (from Yellow), **Expires** in Grenada time ("AST"), and the parish under **Areas**. It is under **Drafts** on the board. A missing headline, event, description, CAP category, product or colour is named and nothing is saved. A draft without **Expires** or an area does save; for an `Actual` alert the alert page then says **Validation failed** and names what is missing. **Note:** on staging a new warning starts as **Exercise** (Run 2 needs you to change it to **Actual**); on production it starts as Actual. Check the status before saving. | [ ] P / [ ] F | [ ] P / [ ] F | |
| 4 | On the alert page, look at **Review and publish**. Press nothing. | "Validation passed." shows by itself, with any warnings listed. **Approve and publish** and **Request review** are on. If the check fails, they are off with "Fix the problems above first" next to them. | [ ] P / [ ] F | [ ] P / [ ] F | |
| 5 | (Optional) Press **Edit draft**, change the headline, **Save draft**, return. | The new headline shows; state still DRAFT. The check has run again by itself. | [ ] P / [ ] F | [ ] P / [ ] F | |
| 6 | **One button.** Press **Approve and publish** and read the dialog; do not confirm yet. | The dialog says in large words, Run 1: "Practice: nobody is notified"; Run 2: "This goes to the public now". Under it: status, level and colour, areas, expiry and who will get it. Run 1: no tick, and the last button is **Publish practice warning**. Run 2: **Publish real warning** stays off until the sentence **This is real. The public gets: …** (level, areas, end) is ticked. **Go back** changes nothing. | [ ] P / [ ] F | [ ] P / [ ] F | |
| 7 | **The separate steps (optional).** Instead of step 8 you can press **Request review** (then **Send for review**), and after that **Approve only** (**Approve now**) and **Publish** (Run 1 **Publish practice warning**, Run 2 **Publish real warning**), each with one tick, except the last one in Run 1. | Messages "Review requested." (state **SUBMITTED**), "Approved." (**APPROVED**) and "Published.". From **SUBMITTED** the main button is **Approve and publish** and takes the two steps that are left. (A 409 about the CAP approval policy means P4 failed.) | [ ] P / [ ] F | [ ] P / [ ] F | |
| 7a | **The author cannot review their own.** On the author account, look at the self-approved alert (after step 8) before anyone has reviewed it. | No **Mark reviewed** button. If the request is forced, it is refused (403) "A review must come from someone other than the author". | [ ] P / [ ] F | [ ] P / [ ] F | |
| 7b | **Review by a colleague.** Do this **after** publishing (after step 8, before step 10). Sign in as the second account (`cap-approver` only). Open the alert, or press **Review pending** on the board. Press **Mark reviewed**, then sign back in as the author. | The button shows only for someone who is not the author. The badge changes to "Self-approved, then reviewed by a colleague on <time>", the board's **Review pending** count drops by one, and the audit history lists a `reviewed` event with Actor **Staff member**. Publishing does not wait for this review. | [ ] P / [ ] F | [ ] P / [ ] F | |
| 7c | **Policy off (optional; Run 1 only, with a new Exercise draft).** Only if you or a named colleague can turn it back on: that needs `hr.approval_policy.weaken` (no default role holds it) and a fresh confirmation of your sign-in. In HR Setup turn **Allow self-approval** off for the `cap` policy, then reload the draft as its author. | **Approve and publish** is gone; **Request review** is the only step, and the page says "You wrote or edited this warning, so a colleague must approve it." The API refuses it too (`CAP_SELF_APPROVAL_NOT_ALLOWED`, 403). A colleague holding `cap.alert.approve` can still approve it. Turn the policy back on afterwards. | [ ] P / [ ] F | n/a | |
| 8 | **Publish.** Press **Approve and publish**. **Before the last press**, Run 1: the dialog must say "Practice: nobody is notified"; Run 2: check that the owner has agreed to [Who an Actual test alert reaches](#who-an-actual-test-alert-reaches). Run 1: press **Publish practice warning**. Run 2: tick **This is real. …** and press **Publish real warning**. | Message "Published." State **PUBLISHED**; the alert is under **In effect**. The **CAP XML for this alert** link is there (it has been since the draft). No red "Published with a CAP format problem" box (if it shows, copy the text into Notes and mark Fail). **Delivery by channel** lists the channels. The audit history lists `submit`, `approve` and `publish`, each with Actor **Staff member** (it does not show names), and the page shows **Self-approved — review pending**. If a step fails, the page says which one and what state the warning is in; the main button then takes the steps that are left. Run 1: **Public feed** reads "On the website, marked as a drill"; Email, Browser push, Webhooks and Social image read "Not sent", and nothing is sent to subscribers or webhooks. | [ ] P / [ ] F | [ ] P / [ ] F | |
| 9 | **Verify the public CAP.** Type `https://cap.staging.barrels.gd/feeds/alerts/<identifier>.xml` with the identifier from step 3 (this is not the desk's XML link). Also open `https://cap.staging.barrels.gd/feeds/rss.xml` and `https://cap.staging.barrels.gd/` (active alerts page). | **Run 1 (Exercise): the typed XML address is "Not found" and the alert is on neither the RSS nor the home page. That is correct**, because the public CAP feeds carry Actual only; mark Pass when it is absent. The desk's **CAP XML for this alert** link still opens for signed-in staff, and `/api/cap/warnings` lists the alert, labelled as an Exercise, to anyone through `api.staging.barrels.gd`; the staging weather site can show it too. **Run 2 (Actual):** the XML opens and the alert is in the RSS and on the home page. Check the XML fields in the table below. | [ ] P / [ ] F | [ ] P / [ ] F | |
| 10  | **Cancel.** Back on the alert page, under **Change or withdraw** type a reason in **Cancellation reason** (for example `Exercise ended`). Press **Cancel alert**, then **Confirm cancellation** in "Cancel this alert?".                                                                                                                                                                                                                    | **Cancel alert** stays off until a reason is typed. Message, Run 1: "Cancelled. A CAP Cancel message was issued for this alert. It does not go to the public."; Run 2: "Cancelled. A public CAP Cancel message was issued for this alert." Once the page reloads, the original is state **CANCELLED** and sits under **Ended**. If the page shows a CAP format problem, duty staff are notified, in Run 1 too.                                                                                                                                                                              | [ ] P / [ ] F | [ ] P / [ ] F |       |
| 11 | **Verify the Cancel message.** On the cancelled alert, follow **Cancelled by**. Also look at the board's **In effect** column (the Cancel message is titled with its identifier, as it has no headline). Run 2: open the RSS and type `/feeds/alerts/<cancel identifier>.xml`. Reload the home page. | The Cancel message has type **Cancel**, the same **Status** and **Scope** as the original, your reason under **Public note**, and under **Replaces** the **original identifier**. It sits under **In effect** and stays there until someone presses **Mark expired** on it (optional, to clear the board). Run 2: the RSS lists it as "Cancelled: <original identifier>" (for 24 hours); the XML has `<msgType>Cancel</msgType>` and `<references>` = `sender,original identifier,original sent` (same instant as the original's `<sent>`). The home page no longer shows the original. Run 1: the typed Cancel XML address is "Not found", as in step 9. | [ ] P / [ ] F | [ ] P / [ ] F | |

### What to check in the public XML (step 9)

For the published alert in **Run 2**, open the XML and tick each line:

| Field               | Expected                                                                                          | Pass |
| ------------------- | ------------------------------------------------------------------------------------------------- | ---- |
| `<identifier>`      | The identifier shown on the alert page                                                            | [ ]  |
| `<sender>`          | The sender shown on the alert page                                                                | [ ]  |
| `<sent>`            | Publication time, with a UTC offset (compare with "sent" on the page, which is in Grenada time)   | [ ]  |
| `<status>`          | `Actual`                                                                                          | [ ]  |
| `<msgType>`         | `Alert`                                                                                           | [ ]  |
| `<scope>`           | `Public`                                                                                          | [ ]  |
| `<info><event>`     | The hazard you picked                                                                             | [ ]  |
| `<severity>`        | `Moderate` for Yellow (Orange gives Severe)                                                       | [ ]  |
| `<urgency>`, `<certainty>` | The values you chose in **Level and risk**                                                 | [ ]  |
| `<headline>`        | Your headline                                                                                     | [ ]  |
| `<expires>`         | The time you set (it must be present; CAP 1.2 needs it on every Actual Alert)                     | [ ]  |
| `<area><areaDesc>`  | The parish you picked                                                                             | [ ]  |
| `<signature>`       | Present only if XML signing is on for staging; note which it is                                   | [ ]  |

## Later (not part of the goal cycle)

These steps from the 23 Nov sheet are still real features of the desk. Run
them after the goal cycle passes; each is short. Their old-desk comparison
columns are dropped. The old steps 11, 13 to 16 and 18 to 24 are kept in this
shorter form; the old steps 1 to 10 and 17 are now the cycle above.

**Use Exercise for every item here.** Publishing an Actual alert, by any route,
reaches the people in [Who an Actual test alert reaches](#who-an-actual-test-alert-reaches).
Check **Status** on the alert page before every publish. Run 1's alert is
cancelled, so make a new Exercise alert where one is needed.

| Item                | Where on the desk                                                                                  | Expected                                                                                                                                                                                  | Pass |
| ------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Colleague review    | A second account: Exercise alert awaiting approval → **Mark reviewed** or **Request changes** (needs a note) | "Review recorded in the audit history." State does not change. The author never sees these buttons (`cap.alert.review`). A self-approved warning is reviewed through step 7b above.        | [ ]  |
| Edit after approval | **Edit draft** on an Approved Exercise alert                                                                | The editor warns it goes back to Draft; after saving it is DRAFT and needs approval again.                                                                                                 | [ ]  |
| Schema refusal      | **Publish** an alert that fails the CAP 1.2 schema (ask engineering for an Exercise case)                    | "Not published: the CAP XML does not follow the official CAP 1.2 schema", each problem on its own line.                                                                                   | [ ]  |
| Issue update        | Published Exercise alert (type Alert or Update) → **Issue update**                                                | New draft of type Update that replaces the original; approve and publish it; the original moves to **Ended**. The update keeps the original's status, so check it reads `Exercise`. Replacement on the public CAP hub cannot be seen with an Exercise alert. Pressing twice opens the same draft.                             | [ ]  |
| Mark expired        | On a published Exercise alert, **Mark expired** → **Confirm: mark expired**                                                       | The alert moves to **Ended**; no public message. An Exercise is never on the CAP hub's active list, so that removal cannot be seen with one.                                                                                                                                      | [ ]  |
| Emergency publish   | Needs `cap.alert.publish_emergency` (`cap-duty-supervisor`). On an Exercise draft, open **Emergency** → **Emergency publish** → write the reason → **Confirm emergency publish** | Publishes a DRAFT without approval (it does not wait for the check, so read the first line of the dialog); the audit history shows `emergency_publish` with the reason. A format problem shows "Published with a CAP format problem".                           | [ ]  |
| Raise to warning    | **GMS alerts** (`/desk/escalations`, needs `cap.alert.escalate`) → **Raise to warning**             | Opens a new draft whose status is `Draft`; set it to `Exercise` in **Edit draft** before any publish; raising twice shows "already raised".                                                                                                                                  | [ ]  |
| Import              | **Import** (`/desk/import`, `cap.alert.import`)                                                    | Import a document with `<status>Exercise</status>`: an import keeps the source's status, so a real warning would be `Actual` and can be `Public`. Shows **Imported**; the publish dialog has the tick "I have checked this imported alert" and stays off until it is ticked.                                                                                         | [ ]  |
| Session ended       | Log out in another tab, then press any action                                                      | "Your desk session has ended. Sign in again" with a link.                                                                                                                                 | [ ]  |
| Feeds, matrix, profiles | `/desk/feeds`, `/desk/matrix`, `/desk/profiles`                                                | Plain-`http` feed grace dates, impact-matrix colours, hazard-profile draft, approve and start-a-warning flows work as the pages describe. A warning started from a profile has status `Draft`; set `Exercise` before any publish. Detailed steps: the previous revision of this file (git history, 23 Nov). | [ ]  |

## Known gaps found while writing

Items 1, 5 and 6 are fixed and kept here as a record; 2, 3, 4 and 7 still
describe how things are. Checked against `dev` on 21 December 2026.

1. **Fixed (#4531): the desk reads the XML of any alert.** The public feeds and
   `latest_snapshot_for_identifier` (`apps/api/fastapi/src/cap/public_queries.py`)
   still show only Actual, Public alerts, on purpose. The desk link **CAP XML for
   this alert** (`apps/web/cap/src/app/desk/alerts/[id]/page.tsx`) now goes to
   `/desk/alerts/<id>/xml` (`apps/web/cap/src/lib/desk/cap/cap-xml-link.ts`),
   which calls the staff-only `GET /cap/alerts/{id}/xml` (`router.py`, needs
   `cap.alert.read`). It answers for Exercise, Test and non-Public alerts too.
   The public `/feeds/alerts/...` address for an Exercise alert still gives
   "Not found", which is correct.
2. **A new warning defaults to Actual and Public on production.** On staging it
   starts as Exercise (#4536; `defaultAlertStatus` in `apps/web/cap/src/lib/desk/alert-form.ts`,
   driven by the deployment's `NEXT_PUBLIC_SENTRY_ENVIRONMENT`); Actual stays
   selectable there. Scope is still Public everywhere.
3. **Self-approval follows the policy now.** The board no longer says a second
   forecaster signs, and `service.approve_alert` reads `ApprovalPolicy.allow_self_approval`
   for the `cap` key (default on for GMS): an author approving their own warning
   is allowed while it is on and refused with `CAP_SELF_APPROVAL_NOT_ALLOWED` when
   it is off. See steps 7, 7a to 7c.
4. **No single default role runs the whole cycle with emergency publish.** In
   `apps/api/fastapi/src/auth/permissions.py` the approve key is in `cap-approver`,
   `cap-admin` and `gms-lead` only; `cap-duty-supervisor` holds
   `cap.alert.publish_emergency` but not approve, and `cap-admin` holds approve
   but not emergency publish. Which role a GMS forecaster gets on staging is a
   person's console roles, set in the admin console (People → the person →
   Console roles → Grant `cap-author`, `cap-approver`, `cap-publisher`); confirm
   the tester's account holds the keys in the table above before running the sheet.
5. **Fixed (#4531): the cancelled original links to its Cancel message.**
   `SavedAlert` (`apps/web/cap/src/components/desk/desk-panels.tsx`) shows
   "Cancelled by" with a link to the Cancel message whenever
   `cancelled_by_identifier` is set, and "Replaces" on the Cancel message. The
   Cancel message is created already published (`CANCELLATION_STATE`,
   `apps/api/fastapi/src/cap/transitions.py`), so it appears under **In effect**;
   automatic expiry skips Cancel messages (`src/cap/expiry.py`), so it stays
   there until marked expired. Step 11 checks this on staging.
6. **Fixed: no text points at the old desk.** The sign-in-off page
   (`apps/web/cap/src/app/desk/signin/page.tsx`) and `DeskUnavailable`
   (`desk-panels.tsx`) now speak of the warning desk and the warning service. The
   remaining "GMS Admin" mentions (`apps/web/cap/AGENTS.md`, the matrix page
   comment) are accurate: hazard profiles and the matrix are still edited there.
7. **Staging access is two sign-ins** (Cloudflare Access, then auth.staging.barrels.gd
   single sign-on). `docs/deployment.md` puts `*.staging.barrels.gd`, the CAP hub
   included, behind Access, with `api.staging.barrels.gd` open by a bypass; this
   was not tested, and step 9 reads the feeds while signed in.

## Caching (check once)

From a terminal (Cloudflare Access service-token headers are needed on staging):

```bash
curl -sI https://cap.staging.barrels.gd/desk | grep -i cache-control   # private, no-store
curl -sI https://cap.staging.barrels.gd/about | grep -i cache-control  # public, ... s-maxage=60 ...
```

The desk and `/auth/*` must never show `s-maxage` or a Cloudflare
`cf-cache-status: HIT`. With the Cloudflare proxy on for `cap.*`,
`cf-cache-status` must be `DYNAMIC` or `BYPASS` for `/desk`, `/desk/signin` and
`/auth/start`. Rules and the apply script: `scripts/production/cloudflare-cache-rules.py`
and `docs/operations/cloudflare-proxy.md`.

## Run record

When you run this sheet, record the date, the staging commit (ask engineering),
the account used and the result here, and file each failure as an issue.

| Date | Tester | Account roles | Staging commit | Result |
| ---- | ------ | ------------- | -------------- | ------ |
| 2026-12-22 | Owner | Not recorded | `d444e564f` | Whole cycle passed with an Exercise: draft, request review, approve, publish, cancel. A second Exercise went out by Emergency publish and was cancelled. No email, push or webhook was sent for either ([record on #4566](https://github.com/barrels-grenada/grenmet/issues/4566#issuecomment-7955224036)). |

That run proves the Sprint 4 goal. It does not complete this sheet:

- **The steps changed afterwards.** It used the separate steps (now step 7). The
  one-button **Approve and publish** (steps 6 and 8, #4748) was merged later the
  same day, so that run did not cover it.
- **No colleague review.** The author approved their own warning, which the policy
  allows, and it was marked "Self-approved, review pending". No second account
  was used, so step 7b is open.
- **No result per row.** The checks on the public feed, the Cancel message and
  caching were not recorded.
- **Run 2 (Actual) is not recorded.** It needs the owner's agreement first
  ([Who an Actual test alert reaches](#who-an-actual-test-alert-reaches)).
- **No GMS sign-off.** #918 stays open until it is given.
