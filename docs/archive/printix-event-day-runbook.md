# Printix event-day runbook (26 Dec 2026)

> Archived 2026-12-11: the 26 Dec 2026 event is off (#2538, owner decision 7 Dec 2026); current source: [printix onboarding](../operations/printix-onboarding.md).

**Status:** Archived (11 Dec 2026). The 26 Dec 2026 event is off and the 15-27 Dec freeze is lifted (#2538, owner decision 7 Dec 2026). Kept for the Barrels Events ticket scanner.  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-06

For the printed-ticket event on 26 Dec 2026. It covers the week before, the paper
fallback, what to do when scanning stops, rollback, and the close-out. For the
step-by-step setup and the screen meanings, use the
[rehearsal and event checklist](printix-rehearsal-checklist.md). This runbook does not
repeat it.

Anything marked **to confirm** is not settled in the repository. Settle it before
15 Dec.

## The week before (19 to 25 Dec)

- [ ] **Open the scanner online on every gate phone.** Safari deletes a site's saved
      data and cached app after about 7 days without use. The saved ticket list is what
      lets a phone check tickets with no signal. Open `scan.barrels.gd` on each phone
      with signal, and wait until the line under Online/Offline says "Ticket list from
      <time>". Do it again in the last two days.
- [ ] **iPhone:** gate staff pair and scan in a Safari tab. An installed Home Screen app
      cannot be paired yet (#2705). Do not rely on the Home Screen app.
- [ ] **Charge every phone** to full. Charge a spare phone and a power bank too. The
      scanner keeps the screen awake, which uses battery.
- [ ] **Check the venue signal** with the real phones, standing at each gate. Watch the
      Online/Offline badge. Write down every gate that says Offline.
- [ ] **Pair every gate phone by Fri 25 Dec.** Make one gate code per phone,
      never one code shared by two phones, and scan the QR code straight away (it is shown
      once). Cancelling a shared code for a lost phone would also stop the other phone from
      sending its waiting admissions. Do not scan a real
      ticket to test: a successful scan marks that ticket admitted for good, and it
      cannot be undone. Test only on a throwaway event
      (not the real one). An admitted ticket cannot be voided, so there is no safe test
      ticket on the real event. The spare phone is paired too, so it can take over at once.
- [ ] **The 14 Dec rehearsal on production uses a throwaway event** (owner decision,
      6 Dec). Never import the real tickets into it, and never scan a real ticket.
- [ ] **Typed numbers are allowed at one problem gate only** (owner decision, 6 Dec). Make
      "Allow typed numbers" on for that gate's code alone. Every other gate code stays off.
- [ ] **Print the paper list** (next section) and check it against the ticket list on
      the event page.
- [ ] **Hold the freeze.** No scanner features ship from 15 to 27 Dec (see Rollback).

## The paper fallback

The paper list is the printed numbers of every valid ticket. Gate staff use it when a
phone cannot check a ticket.

**Make the list**

1. Use the CSV file the printer sent. It is the source: its `number` column is the
   printed number. Use the file that was imported, not a retyped copy.
2. Print only the `number` column, sorted, with a tick box beside each number. Do not
   print the `barcode` column. Barcodes are what the scanner reads and the paper list
   does not need them.
3. Check the count of rows against the "Tickets" count on the event page.
4. Keep the paper list private. It holds ticket numbers. One shared master sheet is held
   by one gate lead. Other copies are for lookup only. Keep one spare. Shred the copies
   after the event.
5. Before printing, mark every void ticket "void" (the event page lists voided tickets
   in Tickets). The printer's file may include tickets since voided. Tell staff to
   refuse any number marked "void".
6. If an organiser voids a ticket after printing, write "void" beside its number on
   every copy and tell the gate leads.

To confirm: whether the app can print or export the ticket list. Today the Tickets
section lists printed numbers and states, 50 to a page, and the only export is the
scan list after the event. Until confirmed, print from the printer's file.

**Use the list at the gate**

0. Paper is a last resort. Use it only for a gate whose phones cannot check (offline
   with no saved list, server down, or phone dead). The paper list is one shared sheet,
   held by one gate lead. Copies at other gates are read-only for looking up numbers.
1. Before admitting from paper, the gate calls the gate lead, who checks the shared
   sheet and ticks it. Admit only after that call. A ticket may already have been
   admitted by a phone or at another gate; the shared sheet is the only place that
   shows paper admissions. Refuse any number marked "void" or already ticked.
2. Write every manual admission on the sheet: printed number, time, gate and the
   initials of the person who admitted.

**Reconcile afterwards**

1. After the event is closed and every phone has sent its waiting admissions, save the
   scan list ("Save the scan list" in "After the event").
2. Compare the ticked paper numbers only with scan rows whose outcome is `admitted`.
   Review the other rows (`already_admitted`, `void`, `unknown`, `event_closed`)
   separately. Most are refusals. Rows from a phone that synced late (the "offline"
   column) are different: the guest was let in, so investigate them as possible entries.
3. A number on paper but with no `admitted` row is a manual admission only. Record it.
4. A number with both a paper tick and an `admitted` row is a double count. Keep the
   scan list entry and note it.
5. A number admitted twice on paper, or on paper and by phone, is a possible duplicate
   entry. List it for the organiser to review.
6. Put the totals in the issue you file after the event (see "After the event").

To confirm: who keeps the paper list and does the reconciliation, and whether the
manual entries are recorded in the event system or only kept as the sheet.

## When scanning stops

Start at the phone that has the problem.

1. **Does the screen say Offline, or "No signal"?**
   - Barcodes are still checked from the saved ticket list. Keep scanning. Admissions
     wait and are sent when the signal is back.
   - Typed numbers do not work offline. Scan the barcode, or use the paper list.
   - "Offline checking is not available for this event" or "No signal: cannot check
     tickets": use the paper list at that gate and move the phone to better signal.
   - Do not unpair a phone while admissions are waiting to send. Unpairing deletes them.
     If you must unpair, first write down the gate, the phone and its "waiting to send"
     count. The count is gone after unpairing.
2. **Does every phone say it cannot reach the server?** (Online badge, but checks fail
   with "Could not check this ticket", or the gate lead sees no live numbers.)
   - Keep scanning phones that show Offline and have a saved list.
   - Phones that cannot check at all: use the paper list.
   - Tell the owner. The owner decides whether to roll back (next section). Do not
     deploy anything yourself without the owner's go.
   - "This scanner is not connected to its server" means the build has no server
     address. Stop and call Barrels engineering before the gate opens.
   - Check the API is up: the production readiness endpoint is in the health table of
     [infrastructure](../infrastructure.md). To confirm: the exact production address
     for the check. Do not guess it.
3. **Is a phone dead, lost, or asleep?** (The event page shows "has not scanned for N
   minutes".)
   - Charge it or swap in the spare phone. Pair the spare with a new gate code. A new
     gate code is needed because the QR code is shown only once.
   - If the old phone is lost or stolen, cancel its gate code ("Cancel code") so nobody
     can use it (see the order below). Unpairing on the phone does not cancel the pairing on the server.
   - The old phone may hold admissions that were never sent. **Order matters.** A
     cancelled gate code cannot send: the server checks the cancellation first, so
     those admissions are lost from the server. If the phone can be recovered, get it
     to signal and let it send (nothing waiting) before you cancel its code. If the
     code was cancelled first, record the gate's estimated count at close-out (the paper sheet holds only manual
     admissions).
   - A lost or stolen phone that cannot be recovered: cancel the code at once. Its
     unsent admissions are on neither the server nor the paper sheet (the sheet holds
     manual admissions only), so record the gate's estimated count at close-out.
   - Meanwhile that gate uses the paper list, under the paper rules above.
4. **Grey "Pairing not recognised" or "Pairing no longer valid":** this screen shows only
   how many admissions were never sent, not the conflicts the phone holds. Write down that
   count and the gate. If the old gate code has expired, do not delete the app and do not
   hunt for conflicts: call the supervisor first. Unpairing deletes the queue and the
   conflicts. Then tap "Unpair this phone" and pair again with a new gate code.

## Event night: where to look

Open these before the gate opens and keep them on a laptop at the control desk.

| What | Where | How often it updates |
| --- | --- | --- |
| Scanner errors | Sentry project `grenmet-production`, Issues, search `app:printix`. Filter `area:` for one part (for example `offline-sync`) and `error_class:` for the kind. The scanner sends codes only, never a ticket number or the pairing secret. Phones with no signal queue their reports and send later, so a gap is not proof of calm. | Within seconds when the phone has signal; repeats of one error are grouped, and the API sends to Sentry at a capped hourly rate |
| Scan API health | Probe runner check `printix-scan-api` (a read-only call to the scanner summary route with a dummy 43-character pairing secret that no pairing can hold; the answer 401 means the app, the rate limiter and the database lookup all answered; anything else is down). It opens an incident, with an email, after two failed checks in a row. Better Stack shows it through the probe runner heartbeat, and the production API monitor (`/api/v1/utils/ready/`) covers the database. | Every 5 minutes |
| Scanner page | `https://scan.barrels.gd`, covered by the probe runner (`printix`). | Every 5 minutes |
| Door count | The organiser event screen in the Printix app (admitted, issued, not yet in) and the count bar on every scanning phone. | Organiser screen: every 10 seconds while the page is visible. Scanning phones: every 5 seconds, and again right after each scan |

If the count bar says it could not refresh, the numbers on screen are the last good
ones. Go to "When scanning stops" above.

A saved Sentry view and a dedicated Better Stack monitor on the scan route are owner
account steps; until they exist, use the search and checks in the table.

## Who to call

Names and numbers are kept privately by the owner, outside this public repository. Do
not write them in this file, an issue or a pull request. Get the list from the owner
before 15 Dec and keep a copy with each gate lead.

## Rollback

Use this only if a production change breaks the door. It needs the owner's go.

- **Freeze:** nothing but fixes ships from 15 to 27 Dec. The printed path stays the
  same as the 14 Dec rehearsal ([ADR-0064](../adr/0064-one-ticket-registry-for-all-tickets.md)).
  A fix needs its own issue and a rehearsal on staging first.
- **What to redeploy:** the Deploy workflow (`deploy.yml`) with the last good
  production release, and the image digests that release's promotion run used. Use the
  last release that was live before the break. Rollback never undoes database
  migrations.
- **Find the last good release and its run:**

```bash
gh release list --repo barrels-grenada/grenmet --limit 3
gh run list --repo barrels-grenada/grenmet --workflow=pipeline-prod.yml --limit 5
```

  The run summary lists the image digests it deployed.

- **Redeploy** (command shape; fill every value from the run summary. The workflow ref must be the
  last good `v*` release tag, and `image_tag` is `sha-` plus the full 40-character commit.
  The one source of truth is "Rollback by digest" in the
  [release runbook](../operations/release-runbook.md#rollback--redeploy); check it before you run this):

```bash
gh workflow run deploy.yml --repo barrels-grenada/grenmet \
  --ref v<x.y.z-of-last-good-release> \
  -f environment=production \
  -f image_tag=sha-<full-40-char-sha-of-last-good-release> \
  -f image_digests='<digest list from the promotion run summary>'
```

  Only if no digest list exists, add `-f manual_redeploy=true`.
- **Watch it, then verify production** with `gh run watch`, then the "Verify prod"
  steps in the [release runbook](../operations/release-runbook.md#rollback--redeploy).
- If an automatic rollback has run, the owner approves it in the `production`
  environment. See "Automatic rollback" in the release runbook.
- Before any rollback, read the release runbook's rollback section and the
  [incident runbook](../operations/incident-runbook.md#rollback). They list extra steps for some
  releases.

To confirm: the input names on `deploy.yml` match the command shape above (check the
workflow file before the event), and who holds the production approval on 26 Dec.

## After the event

- [ ] **Close the event** (an organiser) only after the last guest is in. Use "Yes, close
      the event". It cannot be undone.
- [ ] **Let every phone send, before the deadline.** A phone's waiting admissions are
      refused if they arrive after the earlier of two times: the gate code's "Works until"
      (by default 6 hours after the event closes, at most 24 hours), and 12 hours after the
      close (the earlier of the closing time and the organiser's close). Read each gate
      code's "Works until" on the event page. Wait until every phone shows nothing waiting
      to send. Then unpair them. If a code has already expired, its phone cannot send: the
      server refuses the whole request and records nothing, so the waiting admissions stay
      on the phone and never empty. Do not wait for them. Record that phone as an exception
      (next point).
- [ ] **A phone back after 12 hours with its code still valid** (a code can last up to 24
      hours). It can send, but the server refuses every scan as `event_closed`: no guest is
      admitted by it. Each of these refusals is logged as it is sent, but refusals are
      capped at 60 a minute (admissions never are; see the put-off point below), so a
      long queue takes several minutes. The phone shows them as conflicts. Do not wait
      for the queue to clear it. Treat the phone like an exception (next point). Read
      its `event_closed` rows in the scan list to see what it held.
- [ ] **Not every late scan is refused, and a repeat keeps its first answer.** A phone
      that sends the same waiting admission again gets the answer the server first stored
      for it, even if the event has closed since. Only a scan the server has not seen is
      checked against the deadline above.
- [ ] **A phone can still hold scans the server put off.** The server writes at most 60
      new rows a minute for refusals (`already_admitted`, `void`, `unknown`,
      `event_closed`) from one phone. Repeats answered from a stored row write nothing and
      do not count. Once that limit is reached, the server stops at that scan: it and every
      scan after it in the send, even a new admission, is put off, with no row. They stay
      queued and go on the next try, about a minute later. A phone still
      has some when it keeps showing "sending N admissions" with signal, or "N admissions
      waiting to send" without it, and N does not reach 0. Leave it online and wait; do
      not unpair it. Put-off scans are not in the scan list until they are sent.
- [ ] **A sync can reach the server and its answer be lost.** The phone then keeps those
      entries queued, though the server has them. If the code later expires, the waiting
      count includes admissions the server already holds. Before you record an estimate,
      count that gate's offline rows in the scan list (the "offline" column). The list
      shows the phone's own scan time for them, not when they were sent, and has no column
      for which send they came in, so the lost send cannot be told apart from the phone's
      earlier successful sends. Take off only rows you can place in the lost send, for
      example scans made after the last time the phone showed nothing waiting. If you
      cannot tell, take off fewer and keep the larger waiting count: an estimate that is
      too high is safer than one that is too low. Mark the result "estimated".
- [ ] **A dead phone is not a lost phone.** Charge it and let it send before the deadline.
      Only a phone that cannot be recovered (lost, broken, or past its code's "Works
      until") becomes an exception. Do not hold the close-out for it. Record the gate, the
      phone, and the missing admissions. Those admissions are on neither the server nor the
      paper sheet, which holds manual admissions only. The organiser records the gate's
      estimated count and marks it "estimated". Take it from the number the phone showed
      as waiting to send, or from the gate lead's tally. Do not use the big "in" number on
      the scanner: it is the server total for all gates, not this gate's missing
      admissions.
- [ ] **Check the late-sync conflicts.** A phone that was offline can let a guest in whose
      row later comes back `already_admitted` (another gate admitted the ticket first),
      `void`, `unknown` or `event_closed`. The person was let in at the gate. Treat these
      rows as possible entries and investigate them, not as plain refusals. The event page
      counts them as conflicts.
- [ ] **Save the scan list** with "Save the scan list". It saves
      `printix-scans-<event date>.csv`. Keep it private and store it with the owner's
      private files, not in the repository.
- [ ] **Reconcile** the scan list against the tickets and the paper sheet (see "The
      paper fallback").
- [ ] **Cancel every gate code** still active. Delete the app on any shared phone.
- [ ] **Shred** the paper copies once reconciled.
- [ ] **File issues** for everything that went wrong, before the online pilot: one issue
      per problem, with the gate, the time and the screen text. Put no ticket numbers,
      names or venue details in a public issue.
- [ ] Record what worked and what did not for the online pilot.
