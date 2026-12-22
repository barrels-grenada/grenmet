# wxRegister hourly entry: observer quick guide (78958 parallel run)

**Status:** Active guide for the parallel run (3 to 17 January 2027, Grenada time)
**Owner:** GMS (operational content); maintained by Barrels Grenada
**Last updated:** 2026-12-22
**Issue:** #4226 (plan: `eregister-78958-cutover.md`, #3041)

**When you start.** The eRegister counts days in UTC, so the run starts on Sunday evening:

| | Grenada time | UTC |
| --- | --- | --- |
| First hour of the run | **20:00, Sunday 3 January 2027** | 00:00, Monday 4 January |
| Last hour of the run | 19:00, Sunday 17 January 2027 | 23:00, Sunday 17 January |

One page for the observer on duty. **What you do today goes on unchanged:** the paper register,
the Excel sheet, the email through EDIS, and any other form or website where you enter the hour
today. For the run you also record every hour of station
78958 here, in the new eRegister in GMS Admin. That is the only addition.

**Do not stop after the last hour.** Keep all of it going, every hour, also when the new eRegister
starts to send.

**The SYNOP email through EDIS stops only when your GMS lead says: "Stop the email from hour X."**
From that hour you do not send it. Until you have had that word, send it every hour. If you are not
sure, call your GMS lead, and send the hour if you cannot reach them. METAR, SPECI and TAF stay on
EDIS.

**Another form or website where you enter the hour today** (for example the one of CMO) also goes on
until your GMS lead gives you the word for it, with the hour. They will tell you when to stop that
one: it is not the same hour as for the email.

The Excel sheet may stop only after that email, and the paper register last of all, each when your
GMS lead says so. This guide names no person and no contact: your GMS lead gives you those.

## Before your first hour

- Sign in with your own Barrels account (no shared logins; every entry is
  recorded against you). Your GMS lead has given you the observer role.
- Open GMS Admin, then **wxRegister** in the sidebar. It opens the hourly entry
  (`/wxproducts/hourly`) directly. The page shows the station and the observation hour in
  UTC.
- Check the hour shown at the top is the hour you are observing. Times are UTC.

## Entering an hour

1. Key the coded groups into the boxes as they are on the paper register. Each
   column has the paper name, WMO code and column number. Grey cells are fixed
   digits or are worked out for you (for example visibility code, dew point and
   humidity): do not key them.
2. Keying a value in the upper cell of a column (for example gust, over wind
   speed) is part of the same column; fill it only when the paper register would.
3. Fill the time marks and the METAR/SPECI box only when you have them for that
   hour. A wind or temperature in the METAR that is not possible is an error, like one in the
   coded groups. An hour saved earlier with such a METAR is refused when it is approved or
   sent, until you correct it.
4. The page checks as you go. A red **Error · fix before saving** list blocks the
   save: fix each line, then continue. Yellow notes are advice: read them, and
   confirm only if the value really is what you observed.

## Save and approve

- **Save draft** keeps what you typed without approving it. A draft is not
  published and is not counted as the hour being recorded.
- **Save and approve** checks, saves and approves in one step. If there are
  notes it asks you to confirm them first. When it says **Approved** the hour is
  recorded.
- Only approved hours count. Approve every hour before you go off shift.
- A reviewer may read your day later; that never holds up your hour.
- **Save and approve also queues the WIS2 and email sends** for that hour, for
  every observer, without pressing anything else. **During the record-only parallel
  run, sending is switched off for station 78958, so approving records the hour and
  nothing is sent.** The GMS Admin banner says so (#4263), and any send that is
  refused is logged. Do not press the send buttons until your GMS lead says
  that sending is on.
- The **Send last obs** and **Email observation** buttons are hidden if your role
  does not allow them. Only the email button explains why it is blocked, and only
  before the hour is approved.

## Correcting a wrong entry

- Not yet approved: change the boxes and save again.
- Already approved: change the boxes and press **Save and approve** again. The
  register does not overwrite: it keeps the old observation struck out and saves
  your new values as a correction, which you then approve. A corrected report
  carries a correction label.
- Once your GMS lead says that sending is on, and as long as the EDIS email still goes, a correction
  has to go by both ways: correct the hour here and have the same values sent by EDIS email, marked
  as a correction. For an hour from before sending was on, ask your GMS lead first.
- If the hour was recorded by someone else, the same rule applies: your save is a
  correction, the original stays listed.
- Observers can also **Reject** and **Reopen** entries. Reject (with a reason)
  works only on a draft or an entry awaiting QC, not on an approved one; to undo an
  approved entry, Reopen it first or correct it. Rejected entries are never sent or
  shown publicly. Nothing is deleted.
- Never retype an hour to hide a mistake: correct it, so the trail is honest.

## If something does not work

- **Cannot sign in or no register access:** go on with the paper register, the Excel sheet and
  the EDIS email for the hour, and tell your GMS lead. Do not use someone else's account.
- **"Draft could not be saved" or "could not be approved":** try once more. If it
  fails again, tell your GMS lead. The hour is safe in the paper register, which is always
  the record.
- **The page or the whole app is down, and the EDIS email still goes:** keep observing, with the
  paper register, the Excel sheet and the EDIS email as always. Do not wait for the app. Note each
  missed hour with its UTC time and the reason.
- **When it is back, as long as sending is off:** key the missed hours in order from the paper
  register, with the right observation hour, then Save and approve each. Tell your GMS lead which
  hours were entered late so the daily check can explain them.
- **The page or the whole app is down after your GMS lead has stopped the EDIS email:** write the
  hour in the paper register and **call your GMS lead at once, before you send or leave out the
  hour**. They decide how it goes out. If you cannot reach them within 30 minutes, have this hour
  sent by EDIS email and write that down. Do not enter or approve a missed hour, also when the app
  is back, until they say so: WMO would get it twice.
- **Once your GMS lead says that sending is on:** ask them before you enter or change any
  earlier hour, and never press a send button for one. Approving it would send a second
  report.
- **Something looks wrong in the numbers** (a derived value, a warning that makes
  no sense): do not change the entry to make it go away. Note the hour and the
  warning and tell your GMS lead.

## At the end of each day

- Every hour of the UTC day has an approved entry (nothing left as a draft). The UTC day
  ends with the 19:00 hour in Grenada.
- The Excel sheet is complete up to the 19:00 hour too, that evening or as soon as you fill it in
  from paper: a day is compared with eRegister when its sheet is complete. The paper register
  settles any difference.
