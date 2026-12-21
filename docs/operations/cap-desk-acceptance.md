# CAP warning desk: forecaster acceptance (staging)

**Status:** Not yet run. Written 2026-12-20 from the code on `dev`, updated the same day for the owner's two decisions (Exercise default on staging, self-approval with a follow-up review); no step below has been performed by anyone.  
**Owner:** GMS (sign-off); maintained by Barrels Grenada engineering  
**Last updated:** 2026-12-20  
**Applies to:** staging only (`https://cap.staging.barrels.gd`)

**Sprint 4 goal this sheet proves:** on staging, a GMS forecaster runs a whole
warning cycle on the warning desk: draft, approve, publish, cancel.

The warning desk is the only desk. The old GMS Admin CAP desk was retired
(#2277), so nothing here compares against it. Run the steps in order and tick
**Pass** or **Fail** in each row; write what you saw in **Notes**, and copy the
alert identifier into the notes of step 3 so the later steps can use it.

You run the cycle **twice**:

- **Run 1, Exercise.** Safe: the status is Exercise, so nothing is sent to
  email, push or webhooks and the alert is **not on the public feeds** (see
  step 9).
- **Run 2, Actual.** Needed to see the alert on the public feed and in the
  public CAP XML, because the public feeds carry only `Actual` alerts with
  scope `Public` (`apps/api/fastapi/src/cap/public_queries.py`). An Actual,
  Public alert also fans out to every channel switched on for staging. Do Run 2
  only after the owner has looked at the channel chips on the board (step 2)
  and agreed, and give the alert an obviously fake headline such as
  `TEST ONLY staging acceptance`.

## Before you start

| #   | Check                                                                                                                                                                                                                                                                   | Done |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| P1  | Staging is behind Cloudflare Access (`docs/deployment.md` lists `cap.staging.barrels.gd` as "staging 401" to anonymous requests). Open `https://cap.staging.barrels.gd/desk` and pass the Access sign-in with your `@barrels.gd` email first.                              | [ ]  |
| P2  | The desk then sends you to single sign-on at auth.barrels.gd (`/auth/start`). Sign in as a GMS staff account. If you see "Desk sign-in is switched off", the staging secret `CAP_SSO_CLIENT_SECRET` is not set: stop and tell engineering.                                  | [ ]  |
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
`cap.alert.review`) is needed for steps 7a and 7b. If the policy is switched off
in HR Setup, approving your own alert is refused (step 7c).

## Run the cycle

Status for the **Run 1** column is `Exercise`; for **Run 2** it is `Actual`.
Tick one box per run.

| #   | Action                                                                                                                                                                                                                                                                                                                                                                                                                                     | Expected result                                                                                                                                                                                                                                                                                                                                                         | Run 1 | Run 2 | Notes |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----- | ----- |
| 1   | Open `https://cap.staging.barrels.gd/desk`. Sign in if asked. Look at the sidebar.                                                                                                                                                                                                                                                                                                                                                         | You land on **Warning board**. Sidebar group **Warnings** shows **Board** and **New warning** (needs `cap.alert.create`). Your name is at the bottom of the sidebar.                                                                                                                                                                                                     | [ ] P / [ ] F | [ ] P / [ ] F |       |
| 2   | Read the board.                                                                                                                                                                                                                                                                                                                                                                                                                            | Five columns always show, even empty: **Drafts**, **Awaiting approval**, **Approved**, **In effect**, **Ended**. Each says "No drafts." and so on when empty. If you hold `cap.integrations.read`, channel chips show which channels are on. Before Run 2, write which channels are on in Notes and get the owner's OK.                                              | [ ] P / [ ] F | [ ] P / [ ] F |       |
| 3   | **Draft.** Press **New warning**. In **Message** type a headline (Run 1: `EXERCISE staging acceptance`), set **Status** (Run 1 `Exercise`, Run 2 `Actual`) and keep **Scope** `Public`. In **Hazard** pick an event. In **Level and risk** pick Yellow. In **Affected areas** pick at least one parish. In **Timing and sender** set **Expires** to a time later today (required). Write a **Description**. Press **Save draft**.   | The page leaves the editor for the alert page. A red "Status: Exercise. This is not a live warning" box shows in the editor for Exercise. The alert shows state **DRAFT**, type **Alert**, a long identifier (copy it into Notes), your headline, **Severity Moderate** (from Yellow), **Expires** in Grenada time ("AST"), and the parish under **Areas**. It is under **Drafts** on the board. A missing required field says what is missing and nothing is saved. **Note:** on staging a new warning starts as **Exercise** (Run 2 needs you to change it to **Actual**); on production it starts as Actual. Check the status before saving. | [ ] P / [ ] F | [ ] P / [ ] F |       |
| 4   | On the alert page, in **Review and publish**, press **Validate**.                                                                                                                                                                                                                                                                                                                                                                          | "Validation passed." with any warnings listed. The checkbox "I have reviewed this saved alert and its validation results." is now tickable. Tick it. Until then **Request review** and **Approve** stay off.                                                                                                                                                              | [ ] P / [ ] F | [ ] P / [ ] F |       |
| 5   | (Optional) Press **Edit draft**, change the headline, **Save draft**, return.                                                                                                                                                                                                                                                                                                                                                              | The new headline shows; state still DRAFT. Saving clears validation, so repeat step 4 before going on.                                                                                                                                                                                                                                                                    | [ ] P / [ ] F | [ ] P / [ ] F |       |
| 6   | Press **Request review**.                                                                                                                                                                                                                                                                                                                                                                                                                  | Message "Review requested." State **SUBMITTED**; the alert moves to **Awaiting approval**. (A 409 about the CAP approval policy means P4 failed.) Validation resets after every action: press **Validate** and tick the checkbox again, as in step 4.                                                                                                                                                  | [ ] P / [ ] F | [ ] P / [ ] F |       |
| 7   | **Approve.** Validate and tick the checkbox again if asked, then press **Approve**.                                                                                                                                                                                                                                                                                                                                                         | Message "Approved." State **APPROVED**; the alert is under **Approved**. The audit history on the page lists the submit and approve events with your name. You may approve your own alert: the alert page then shows **Self-approved — review pending**, and the board marks the card the same way.                                                                                                                                                                                | [ ] P / [ ] F | [ ] P / [ ] F |       |
| 7a  | **Review by a colleague.** Sign in as the second account (`cap-approver` only). Open the alert, or press **Review pending** on the board. Press **Mark reviewed**. | The button shows only for someone who is not the author. The badge changes to "Self-approved, then reviewed by a colleague on <time>", the board's **Review pending** count drops by one, and the audit history lists a `reviewed` event with that account's name. Publishing needed none of this: do 7a after step 8 as well to see it work on a published alert. | [ ] P / [ ] F | [ ] P / [ ] F | |
| 7b  | **The author cannot review their own.** Back on the author account, open the same alert before it is reviewed. | No **Mark reviewed** button. If the request is forced, it is refused (403) "A review must come from someone other than the author". | [ ] P / [ ] F | [ ] P / [ ] F | |
| 7c  | **Policy off (optional, engineering or the HR Setup owner).** In HR Setup turn **Allow self-approval** off for the `cap` policy, submit a new draft and press **Approve** as its author. | Refused with 403, code `CAP_SELF_APPROVAL_NOT_ALLOWED`, "The CAP approval policy does not allow you to approve your own warning". A colleague holding `cap.alert.approve` can still approve it. Turn the policy back on afterwards. | [ ] P / [ ] F | [ ] P / [ ] F | |
| 8   | **Publish.** Validate, tick the checkbox, press **Publish**, then in the dialog "Publish this alert?" press **Publish now**.                                                                                                                                                                                                                                                                                                                | Message "Published." State **PUBLISHED**; the alert is under **In effect**. A link **CAP XML for this alert** appears. No red "Published with a CAP format problem" box (if it shows, copy the text into Notes and mark Fail). The delivery panel lists the channels. Run 1: no email, push or webhook goes out.                                                         | [ ] P / [ ] F | [ ] P / [ ] F |       |
| 9   | **Verify the public CAP.** Open `https://cap.staging.barrels.gd/feeds/alerts/<identifier>.xml` (the link in step 8, or paste the identifier from step 3). Also open `https://cap.staging.barrels.gd/feeds/rss.xml` and `https://cap.staging.barrels.gd/` (active alerts page).                                                                                                                                                              | **Run 1 (Exercise): the XML link is "Not found" and the alert is on neither the RSS nor the home page. That is correct**, because public feeds carry Actual only; mark Pass when it is absent. **Run 2 (Actual):** the XML opens and the alert is in the RSS and on the home page. Check the XML fields in the table below.                                              | [ ] P / [ ] F | [ ] P / [ ] F |       |
| 10  | **Cancel.** Back on the alert page, under **Change or withdraw** type a reason in **Cancellation reason** (for example `Exercise ended`). Press **Cancel alert**, then **Confirm cancellation** in "Cancel this alert?".                                                                                                                                                                                                                    | **Cancel alert** stays off until a reason is typed. Message "Cancelled. A public CAP Cancel message was issued for this alert." The original is state **CANCELLED** and sits under **Ended**.                                                                                                                                                                              | [ ] P / [ ] F | [ ] P / [ ] F |       |
| 11  | **Verify the Cancel message.** Find the Cancel message: the board **In effect** column or the RSS feed (Run 2) should list a new alert of type **Cancel** whose headline is empty or yours; open it. Run 2: open its XML at `/feeds/alerts/<cancel identifier>.xml`. Reload the home page and RSS.                                                                                                                                         | The Cancel message has type **Cancel**, the same **Status** and **Scope** as the original, your reason as its note, and under **Replaces** (its reference) the **original identifier**. Run 2 XML: `<msgType>Cancel</msgType>` and `<references>` = `sender,original identifier,original sent` (same instant as the original's `<sent>`). The home page no longer shows the original. Run 1: the Cancel XML is "Not found" like step 9. | [ ] P / [ ] F | [ ] P / [ ] F |       |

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

| Item                | Where on the desk                                                                                  | Expected                                                                                                                                                                                  | Pass |
| ------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Colleague review    | A second account: alert awaiting approval → **Mark reviewed** or **Request changes** (needs a note) | "Review recorded in the audit history." State does not change. The author never sees these buttons (`cap.alert.review`). A self-approved warning is reviewed through steps 7a to 7c above.        | [ ]  |
| Edit after approval | **Edit draft** on an Approved alert                                                                | The editor warns it goes back to Draft; after saving it is DRAFT and needs approval again.                                                                                                 | [ ]  |
| Schema refusal      | **Publish** an alert that fails the CAP 1.2 schema (ask engineering for a case)                    | "Not published: the CAP XML does not follow the official CAP 1.2 schema", each problem on its own line.                                                                                   | [ ]  |
| Issue update        | Published Actual or Update alert → **Issue update**                                                | New draft of type Update that replaces the original; approve and publish it; the original is replaced on the public site. Pressing twice opens the same draft.                             | [ ]  |
| Mark expired        | **Mark expired** → **Confirm: mark expired**                                                       | The alert leaves the active list; no public message.                                                                                                                                      | [ ]  |
| Emergency publish   | Needs `cap.alert.publish_emergency` (`cap-duty-supervisor`). Write a note → **Emergency publish** → **Confirm emergency publish** | Publishes a DRAFT without approval; the audit history shows `emergency_publish` with the reason. A format problem shows "Published with a CAP format problem".                           | [ ]  |
| Raise to warning    | **GMS alerts** (`/desk/escalations`, needs `cap.alert.escalate`) → **Raise to warning**             | Opens a new draft; raising twice shows "already raised".                                                                                                                                  | [ ]  |
| Import              | **Import** (`/desk/import`, `cap.alert.import`)                                                    | Shows **Imported**; Publish stays off until you tick the "I have checked this imported alert" box.                                                                                         | [ ]  |
| Session ended       | Log out in another tab, then press any action                                                      | "Your desk session has ended. Sign in again" with a link.                                                                                                                                 | [ ]  |
| Feeds, matrix, profiles | `/desk/feeds`, `/desk/matrix`, `/desk/profiles`                                                | Plain-`http` feed grace dates, impact-matrix colours, hazard-profile draft, approve and start-a-warning flows work as the pages describe. Detailed steps: the previous revision of this file (git history, 23 Nov). | [ ]  |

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
   The public XML link for an Exercise alert still gives "Not found", which is
   correct.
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
   `cancelled_by_identifier` is set, and "Replaces" on the Cancel message. Still
   not confirmed here: whether the Cancel message appears under **In effect** on
   the board (it is stored as a published message, `service.cancel_alert`); step
   11 is the check.
6. **Fixed: no text points at the old desk.** The sign-in-off page
   (`apps/web/cap/src/app/desk/signin/page.tsx`) and `DeskUnavailable`
   (`desk-panels.tsx`) now speak of the warning desk and the warning service. The
   remaining "GMS Admin" mentions (`apps/web/cap/AGENTS.md`, the matrix page
   comment) are accurate: hazard profiles and the matrix are still edited there.
7. **Staging access is two sign-ins** (Cloudflare Access, then auth.barrels.gd
   single sign-on). Whether staging's public routes (`/feeds/...`) are also
   behind Access for anonymous readers was not checked; step 9 reads them while
   signed in.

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

## Not yet run

Nobody has run this sheet. When you do, record the date, the staging commit
(ask engineering), the account used and the
result here, and file each failure as an issue.

| Date | Tester | Account roles | Staging commit | Result |
| ---- | ------ | ------------- | -------------- | ------ |
|      |        |               |                |        |
