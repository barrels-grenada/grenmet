# wxRegister hourly entry: observer quick guide (78958 parallel run)

**Status:** Active guide for the parallel run (31 December 2026 to 17 January 2027, Grenada time)
**Owner:** GMS (operational content); maintained by Barrels Grenada
**Last updated:** 2026-12-24
**Issue:** #4226 (plan: `eregister-78958-cutover.md`, #3041)

**When you start.** The eRegister counts days in UTC, so the run starts on Thursday evening, New Year's Eve:

| | Grenada time | UTC |
| --- | --- | --- |
| First hour of the run | **20:00, Thursday 31 December 2026** | 00:00, Friday 1 January 2027 |
| Last hour of the run | 19:00, Sunday 17 January 2027 | 23:00, Sunday 17 January |

One page for the observer on duty. **What you do today goes on unchanged:** the paper register,
the Excel sheet, the email through EDIS, and any other form or website where you enter the hour
today. For the run you also record every hour of station 78958 here, in the new eRegister in GMS
Admin. That is the only addition, and it comes last: **send the report you send today first, then key
eRegister,** so that the extra work never delays it.

**Do not stop after the last hour.** Keep all of it going, every hour, until your GMS lead tells you
otherwise in writing.

**The SYNOP email through EDIS stops only when your GMS lead tells you in writing:
"Stop the email from hour X UTC on [date] (Y in Grenada on [date])."**
Hour X is the first hour you do not send. An example of the form, not a planned date: from 02:00 UTC on
Tuesday 2 February, which is 22:00 on Monday 1 February in Grenada; the 21:00 hour in Grenada is the
last one you send. **When you get it, call your GMS lead on the number you already have and hear it
confirmed before you stop. If you cannot reach them, keep sending.** METAR, SPECI and TAF stay on EDIS.
The Excel sheet stops after the email, and the paper register last of all.

This guide names no person and no contact: your GMS lead gives you those.

## Before your first hour

- Sign in with your own Barrels account (no shared logins; every entry is
  recorded against you). Your GMS lead has given you the observer role.
- Open GMS Admin, then **wxRegister** in the sidebar (`/wxproducts/hourly`). The first screen is the
  **Observation archive**; **New observation** opens the form for the hour. The page shows the station
  and the observation hour in UTC.
- Check the hour shown at the top is the hour you are observing. Times are UTC.

## Entering an hour

1. Key the coded groups into the boxes as they are on the paper register. Each
   column has the paper name, WMO code and column number. Grey cells are fixed
   digits or are worked out for you (for example visibility code, dew point and
   humidity): do not key them. The form starts without any reading: a yellow note names each
   value of the hour that is still empty. Leave it empty only if you could not observe it. In a
   sign box the first digit is already printed: key only the sign (for the 24-hour pressure
   change 8 for a rise or no change, 9 for a fall).
   For the next hour go back to **Observation archive** and press **New observation**: the form is
   empty again. Do not just change the hour. If the button says **Continue** with an hour, that hour is
   not saved yet.
   Before you save, look at the date under **Observation hour**. You can save the coming hour from one
   hour before it, also when a new day or month starts. Before that, the check says that the date is
   in the future and from when it can be saved. Nothing is saved: press the button again when it is
   time. The form takes the coming hour up to 12 hours early. If you typed it earlier than that, the
   date shown is of the month before: type the day again. If a yellow note says
   that the hour is a day or more ago and you are not entering a missed hour, correct the day and the
   hour.
2. Keying a value in the upper cell of a column (for example gust, over wind
   speed) is part of the same column; fill it only when the paper register would.
3. Fill the time marks and the METAR/SPECI box only when you have them for that
   hour. A wind or temperature in the METAR that is not possible is an error, like one in the coded
   groups. So is a group that no report can have, for example `BKN1100` or `28-21`: the message names
   it. Correct it, or type it after `RMK`. An hour saved earlier with such a METAR is refused when it is approved or sent, until you
   correct it. The form does not find every typing mistake, so read the METAR once more before you
   save.
4. The page checks as you go. A red **Error · fix before saving** list blocks the
   save: fix each line, then continue. Yellow notes are advice: read them, and
   confirm only if the value really is what you observed.

## Save and approve

- **Save draft** keeps what you typed without approving it. A draft is not counted as the
  hour being recorded.
- **eRegister sends nothing to WMO during the run, but the public weather pages show an hour once you
  approve it.** So enter only real values, never a trial. Correct a wrong one at once and approve the
  correction: until then the pages can still show the wrong values.
- **Save and approve** checks, saves and approves in one step. If there are
  notes it asks you to confirm them first. When it says **Approved** the hour is
  recorded.
- Only approved hours count. Approve every hour before you go off shift.
- A reviewer may read your day later; that never holds up your hour.
- **Save and approve also queues the WIS2 and email sends** for that hour, for
  every observer, without pressing anything else. **During the record-only parallel
  run, sending is switched off for station 78958, so approving records the hour and
  nothing is sent to WMO.** The page says so in a yellow banner (#4263), and any send that is
  refused is logged.
- **Never press the send buttons,** also not once sending is on: approving is enough. A send
  button first saves what the form holds, and that can replace the approved hour with a
  correction.
- **Before you start each hour, look for the yellow banner that says "Sending is switched off".** It
  is on the first screen only, not in the form: look before you press **New observation**. Until
  your GMS lead says that sending is on, it has to be there. An open page does not notice a change,
  so reload it first and wait a few seconds. If the banner is missing, or a yellow banner
  says that the switch **could not be read**, approve nothing: save the hour as a draft, go on with
  everything else you do for the hour today, and call your GMS lead at once, also at night. Do the
  same if you see that eRegister has sent something. Approve the draft only after you have called your
  GMS lead on the number you already have and they say so.
- The **Send last obs** and **Email observation** buttons are hidden if your role
  does not allow them. Only the email button explains why it is blocked, and only
  before the hour is approved.

## Correcting a wrong entry

- Not yet approved: change the boxes and save again.
- If you have left the form, key the whole hour again with its day and hour: a new form is empty.
  The form asks before it replaces your earlier draft. If the readings are from another hour, press
  **Go back** and correct the hour.
- Already approved: change the boxes and press **Save and approve** again. The
  register does not overwrite: it keeps the old observation struck out and saves
  your new values as a correction, which you then approve. A corrected report
  carries a correction label, and the suggested METAR then starts with **METAR COR**.
- **Look for the yellow banner on the first screen before you correct an approved hour too.** If it is
  missing, leave the correction as a draft and call your GMS lead.
- **During the run a correction here does not reach WMO.** If eRegister shows a mistake after the
  report has gone out, check the report that was sent. If that was wrong too, whoever sent it sends the
  corrected report, the way you do today, and tells the GMS lead. **If that person is off duty, or you
  find the mistake later, call your GMS lead at once, at night too:** they have the corrected report
  sent. If you cannot reach them, leave a message with the hour and the right values, and keep trying.
  Send a corrected report for somebody else only after you have called your GMS lead on the number you
  already have and they say so. Correct the same mistake in the paper register and the Excel sheet too.
- If the hour was recorded by someone else, the same rule applies: your save is a
  correction, and the original stays listed. **The form asks first**, there and for every hour that
  is already approved. Check the name, the hour in UTC and the state it shows. If your readings
  belong to another hour, press **Go back**: it changes nothing. **Replace it with my values** saves
  the correction.
- Observers can also **Reject** and **Reopen** entries. Reject (with a reason)
  works only on a draft or an entry awaiting QC, not on an approved one; to undo an
  approved entry, Reopen it first or correct it. Rejected entries are never sent or
  shown publicly. Nothing is deleted.
- If somebody rejected the entry while you had it open, the form says so and saves nothing. Ask why
  first. Save again only if your values are right: that makes a new entry.
- If the form says that a colleague or another tab changed the entry after you saved it, **your values
  are not approved.** Look at the entry in the observation list first. Press **Save and approve** again
  only if your values are right: the form asks before it replaces the others.
- Never retype an hour to hide a mistake: correct it, so the trail is honest.

## If something does not work

- **"Not done: … is signed in now":** another person signed in on this computer after you
  opened the page. That step was not recorded under their name, and what you typed is still on the
  page. Leave the page open. **Ask the other person first:** the next step signs them out of all staff
  apps on this computer. Then open a new tab, choose **Not you?** at the top there and sign in as
  yourself. Go back to the page and press the button again.
- **"This page: it is older than the last update":** nothing more can be saved from this page.
  Write your values down and reload the page. Check whose name it shows, then enter them again.
  Do the same if any register button keeps failing after an update.
- **The page says "Locked":** nobody used it for an hour. Unlock it with your passkey or your
  password: what you typed is still there. If it shows another person's name, ask them first, then
  choose **Sign out and sign in as yourself**.
- **Cannot sign in or no register access:** go on with everything else you do for the hour today,
  and tell your GMS lead. Do not use someone else's account.
- **"Not saved: the checks could not run", "Draft could not be saved" or "could not be approved":** try once more. If it
  fails again, tell your GMS lead. The hour is safe in the paper register, which is always
  the record.
- **The page or the whole app is down:** keep observing, and go on with everything else you do for
  the hour today: the paper register, the Excel sheet, the EDIS email and any other form. Do not wait
  for the app. Note each missed hour with its UTC time and the reason.
- **When it is back:** key the missed hours in order from the paper register, with the right
  observation hour, then Save and approve each. Tell your GMS lead which hours were entered late so
  the daily check can explain them.
- **Once your GMS lead says that sending is on:** ask them before you enter or change any
  earlier hour. Approving it would send a second report.
- **Something looks wrong in the numbers** (a derived value, a warning that makes
  no sense): do not change the entry to make it go away. Note the hour and the
  warning and tell your GMS lead.

## At the end of each day

- Every hour of the UTC day has an approved entry (nothing left as a draft). The UTC day
  ends with the 19:00 hour in Grenada.
- Your GMS lead asks once a day whether the report of every hour went out. Look through the sent
  messages of your hours, not from memory. If one did not go out, say so. It is then sent the way you do
  today for a missed hour, never from eRegister.
- The Excel sheet is complete up to the 19:00 hour too, that evening or as soon as you fill it in
  from paper: a day is compared with eRegister when its sheet is complete. The paper register
  settles any difference.
