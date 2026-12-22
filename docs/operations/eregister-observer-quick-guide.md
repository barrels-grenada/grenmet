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

One page for the observer on duty. For the two weeks of the run you record every
hour of station 78958 twice: the old way, and here. **Do not stop after the last hour:**
keep recording both ways, every hour, up to the first hour that the eRegister sends. Your
GMS lead tells you beforehand which hour that is. From that hour on, keep recording here,
and also keep the old record until your GMS lead says to stop. Until then the old method
stays the record and the fallback. This guide names no person and no contact: your GMS lead
gives you those.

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
   hour.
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
  does not allow them. Until the values on the form are approved for that hour, both
  are blocked and the page says why. They never save anything.

## Correcting a wrong entry

- Not yet approved: change the boxes and save again.
- Already approved: change the boxes and press **Save and approve** again. The
  register does not overwrite: it keeps the old observation struck out and saves
  your new values as a correction, which you then approve. A corrected report
  carries a correction label.
- If the hour was recorded by someone else, the same rule applies: your save is a
  correction, the original stays listed.
- Observers can also **Reject** and **Reopen** entries. Reject (with a reason)
  works only on a draft or an entry awaiting QC, not on an approved one; to undo an
  approved entry, Reopen it first or correct it. Rejected entries are never sent or
  shown publicly. Nothing is deleted.
- Never retype an hour to hide a mistake: correct it, so the trail is honest.

## If something does not work

- **Cannot sign in or no register access:** use the old method for the hour, and
  tell your GMS lead. Do not use someone else's account.
- **"Draft could not be saved" or "could not be approved":** try once more. If it
  fails again, write the hour on paper (the old method is always the record) and
  tell your GMS lead.
- **The page or the whole app is down:** keep observing and recording the old way.
  Do not wait for the app. Note each missed hour with its UTC time and the reason.
- **When it is back:** key the missed hours in order from your paper record, with
  the right observation hour, then Save and approve each. Tell your GMS lead which
  hours were entered late so the daily check can explain them.
- **Once your GMS lead says that sending is on:** ask them before you enter or change any
  earlier hour, and never press a send button for one. The old system already reported
  it, and WMO must not get it twice.
- **Something looks wrong in the numbers** (a derived value, a warning that makes
  no sense): do not change the entry to make it go away. Note the hour and the
  warning and tell your GMS lead.

## At the end of each day

- Every hour of the UTC day has an approved entry (nothing left as a draft). The UTC day
  ends with the 19:00 hour in Grenada.
- Any difference between the old record and eRegister is written down with the
  hour, the element, both values and the reason. The daily comparison is
  described in the cutover plan.
