---
colors:
  primary: "#150578"
  primary-accent: "#1565e6"
  background: "#ffffff"
  foreground: "#111827"
  muted-foreground: "#5d6472"
  border: "#cfe0f3"
  warning: "#ff9900"
  destructive: "#cc0033"
---

# Ops

The operations picture desk (`apps/web/ops`, `ops.barrels.gd/<org>`, ADR-0079
decision 4, #1887). A controller at a desk, on a wide screen, keeps it open all
shift. It is a GAA/GMS client surface, so it carries the GMS palette
(`packages/gms/src/styles/foundation.css`), the same calm, dense look as
`docs/design/gaa-admin.md`, and semantic tokens only: no value of its own.

## Who and where

A duty controller or a supervisor with the screen in the corner of their eye. So:

- The picture follows events as they happen. Below it sit two forms for the duty manager, "Add a log entry" and "Open an incident". Each reports the outcome. With scripts on, a failed submission keeps the fields on screen while the page stays open.
- Two panels sit at the top, above every section, side by side (one below the
  other on a phone): "Aviation warnings" and "Public weather warnings". Each says
  under its title for whom it is, so an empty one never speaks for the other.
- An aviation warning uses the `destructive` tokens (severe) or `warning`
  tokens (the rest), with the title, the severity word and the time it was issued.
  A public warning uses the words and colours of the weather site
  (`@barrelsgd/gms/warning-levels`), then what, where and until when; on the desk
  its title opens the public page. One that starts later stands under "Starts
  later" with its start. Colour is never the only signal.
- "No active aviation warnings" and "No public weather warnings in effect" are
  said only after a good read. A list that cannot be read says so, with what was
  known last. Practice (exercise or test) is one plain line without a colour.
- Now and the wall show all times in Grenada time.

## Shell

Every screen except the wall screen sits in the shared admin shell
(`@barrelsgd/admin-kit`, ADR-0068; `docs/web/admin-kit.md`): sidebar with Now,
Incidents, Ops log and, for people who may read it, Safety (the organisation list at `/`), top bar with the page
title, search, theme and layout controls, and the signed-in person with sign-out
at the foot of the sidebar. Colours stay the GMS palette.

## Screens

1. **Now (`/<org>`):** the two warning panels, then one card per other section (incidents, ops
   log) with its open items, newest first. Incident cards show the place and checklist
   progress when the API supplies them.
   A section the organisation has not switched on says "Not switched on"; it is
   never shown as empty.
2. **Home (`/`):** sends a person with one organisation and no airport service straight to its Now view,
   lists several, and says "No organisation yet" for none. Signed-out visitors go
   to sign-in (a Barrels account is required, no guest view).

3. **Wall screen (`/<org>?wall=1`):** the same picture for a screen on the wall,
   read at 3 m on 1080p: body text 30 px and up (`text-3xl`), titles larger, two
   columns, the public warnings in the right half (at most three, with how many more
   there are above them), no links to them, no forms, header or sign-out, hidden cursor, "Updated HH:MM" always
   shown. Escape or the "Exit wall screen" link returns to the desk view.

4. **Incidents (`/<org>/incidents`, `/<org>/incidents/<id>`):** a list filtered
   Open (default), Drafts, Closed, then one incident with its checklist and
   shared timeline. Drafts are read only here. On an open incident the officer
   can tick or undo a check, record an action, add a note or close the incident.
   Completed checks show the date and time in Grenada. Notes are separate and
   private notes are labelled. The private checkbox warns that a role without
   access will be refused and the text discarded.

   Notices appear once. A refused close explains outstanding required checks.
   If the incident closed while an officer was recording an action, the notice
   says it is locked and the action was not recorded. If a note or action could
   not be confirmed, the notice asks the officer to check the list below before
   trying again. A closed incident offers only reopening with a reason recorded
   on the timeline and in the ops log. Same tokens as the Now view.

5. **Ops log (`/<org>/log`, `/<org>/log/entries/<id>`):** one day's entries of a log,
   newest first, with a day picker, a search box and (for several logs) a log
   picker, all one plain GET form. An entry shows its updates and a form to add
   one. Same tokens as the incident screens; no wall variant. From it, "Airports of
   the logs" (`/<org>/log/airports`) lists the open logs, each with an airport choice,
   a box to confirm it and its own Save; a refusal stands beside that button.
   "What I hear about" (`/<org>/log/following`) opens for the selected log. Choose
   whether to get its daily summary, and follow or stop following its categories.
   Categories show which parent already covers them. Plain forms return to the
   same log's preferences with a notice.

6. **Shift handover (`/<org>/log/handovers`, `.../<id>`):** reached from the ops
   log. A form (shift start and end, note) and past handovers; one handover shows
   open items, items closed in the shift, an acknowledge button for someone else
   and a PDF download. Used on phones too: one column, 44 px controls.

7. **Daily report (`/<org>/daily`, `.../<id>`, `.../<id>/edit`):** the days, one sent
   version, and the page to complete it. One column of at most 48rem. The day is the
   24 px heading; parts are separated by rules, not cards. A part with nothing in it
   says "Not reported" with an icon and the reason, never an empty space. The four own
   fields and both buttons (send, save) are one form, so a send never loses typed text.
   What a part leaves out stands under it in a bordered line. Until 06:00 the day offered
   is the one that ended, while its report is not sent.

8. **Actions (`/<org>/actions`):** to do, mine, done or dropped. State and "Late" are an
   icon with words; late rows come first. "Done" is the one filled button of a row.
   Giving and dropping an action open in place and stay away from people without the key.
   After writing one the page opens at it, marked "Just added".

9. **Projects (`/<org>/projects`):** name, newest weekly note, and a form for this week.

Controls on these three are 48 px high. Refused forms keep the text (`KeptForm`).
A save that would refresh the page keeps it open while another save is running.

**What a form carries.** Forms send back, in hidden fields, what the page put in them.
Every form that writes carries `writer`, and every route refuses a form without it. The
report, action, project and safety pages also use the others where they apply.

- `writer`: who opened the page. People share computers, so a form is refused when
  somebody else signed in meanwhile, or when the field is missing. Pages wrap their
  forms in `WriterProvider`.
- `version`: the `updated_at` of an action or log entry as it was shown. An action form
  also sends only the fields that differ from what it showed.
- `seen_key`: the gathered part of the report as the sender read it, never from the
  answer to the save just before the send.
- `latest`: the note of the project that the form started from. A newer one is not
  covered: the note is refused and the text stays.
- `request` (`once={randomUUID()}`): one id for each shown form that makes a record, sent
  as `Idempotency-Key`, so a second send makes no second record.

Forms on the page set `autoComplete="off"`, including GET filters and the
contact fields on pass applications. Fields entered afresh carry `data-no-draft`.
A draft restores the edits for that account and form on return within the app.
A new tenancy or check list started from another one keeps its draft with the
source. A field marked `data-draft-start` keeps the value it showed when the
draft began, such as a time or a log. It does not count as a changed field.
If the form no longer offers a field or choice, the notice names it and shows
what the person had.
When the record has new values for edited fields, the notice lists those fields
and what each says now. Choose **Use the current text** to update those fields
and keep the other edits, or **Keep my text** to keep all edits. Sending before
the choice brings focus to the notice. The draft keeps its original comparison
values across visits until the person chooses, saves or clears the form. A change
to just the version fields shows a general notice and the form can send. Forms
send the version shown on the current page.

A draft whose send is awaiting an answer asks the person to look for the record
before sending again. An answer settles the draft even after the person has
left the page. A form with a request ID keeps that ID, and the time its page was
opened once it has been sent, for a repeat send. A save closes the sends with no
answer that were made before it or held the same text. What a part save says, or a save that
leaves newer text, waits for the person's return. If anything changed after the send, a late "saved"
leaves the whole form as it is and gives it a new ID, so that no tick or choice
goes back to its default under the newer text.
Reading a daily report again after saving it can carry the reason for change.
Text entered during a save remains in the draft when the form stays open for
further work, as on Now. Signatures, confirmations, codes and attachments are
entered afresh. A private note returns with its privacy choice, also when no text is written yet. After a refusal
that clears the note, the form asks the person to write it again and keeps its
choices. A late "saved" never puts the opened values back into a form that shows
a record: it keeps what was sent and asks for the page to be read again. An answer that
empties a note after the person left and returned does not untick Private.

On return to the page, the checking cover holds focus in place. Escape stays
with the cover and browser shortcuts remain available. If the sign-in needs a
lock screen, the cover stays in place through the opening of that screen.

A safety step that locks other forms (`submit`, `waive`, `close`) sets `afterOthers`, so
it waits for text that is not saved yet.

10. **Safety (`/<org>/safety`, `/new`, `/<programme>/<id>`):** the screens of the
   `cases` module, for safety staff on a laptop and for reporters and action
   owners on a phone. In the menu, on Now and on an incident only for a person
   who may read safety issues.
   - *List:* "Needs you first" (investigations that came back, my actions, then
     the decisions I may take), then the open issues: late actions on top, then
     the highest risk, then the oldest. FastAPI counts, orders and filters. Row:
     title, step, risk now, number of late actions with the first date.
     Filters: step and risk now.
   - *Issue:* six steps, one box "What to do now", then report, risk,
     investigation, corrective actions and closing on one page.
   - *Risk grid:* a real table with one radio button per square. One Tab stop;
     the arrows move the way they point. Each square is named in full
     (likelihood, severity, level). The meaning of each level is ours only for the
     example grid; an organisation's own grid shows its own names alone.
   - *Two people:* each form carries a print of what the person saw. If that
     part changed, nothing is saved and the text stays. A form with text shows
     beside it what the issue says now, and the next save replaces that. A
     decision (approve, accept, close) has no such second save: a link opens the
     issue as it is now. When the risk grid changed, the form shows the new grid
     with the chosen square kept, because a risk is saved only at the level that
     was shown.
     While a form saves, its fields are locked and the focus is on "Saving…".
   - *From an incident:* the link is made, but title, place and time are copied
     only with "Use this ...": readers of an issue may not be readers of incidents.
   - *Failed parts:* when only "what waits for me" or the list of people cannot
     be read, the rest of the page stays and says what is missing; it never
     claims "nothing" then.
   - *Rights:* a button is there only for somebody who may press it. Where a
     decision waits for somebody else, one line says who that is. A person who
     only reads sees one line at the top instead of "What to do now".
   - *Dates:* "Late, was due 3 Dec 2026" or "Due 3 Dec 2026". FastAPI says what
     is late; the page does not count days.
   - Browser titles, addresses and logs carry no title, text or name of an issue.
   - No `loading.tsx`: with scripts off a streamed page would keep its skeleton.
     The Now card streams, and its waiting state is a working link.

11. **Inspections (`/<org>/inspections`, `.../<id>`):** the rounds of today, in the
   menu only for a person who may read them. One column. "To do now" (under way, late,
   due), then later today, missed and done; FastAPI decides the state. A state is an
   icon with words. A planned round starts with one press: checklist, version, plan and
   time go along from the page. A round without a plan asks for the checklist and,
   if it is about one place, the place, with the places of today to pick from. One
   inspection shows every point; a point without an answer says "Not answered", and a
   finished one is "in order" only when FastAPI gave it that result.
   - *Answering:* nothing is chosen beforehand. "In order" saves with one press; a
     fault, "Not checked" and "Does not apply here" first open what they need. A fault
     takes its level from the checklist and its place from the inspection, and offers the
     open faults of earlier rounds. Every point saves by itself, under a key and time
     that stay the same when the same answer goes again; a wrong device clock is put
     right with the server's.
   - *Two people at one point:* each answer names the one its page showed. When another
     counts by then, also after only a note or photo was changed, nothing is saved: the
     page shows that answer, keeps what was typed below it, and a second save replaces it.
   - *Photos:* a photo goes out as soon as it is taken, made smaller by the browser
     (1600 px, 2 MB at most), and the answer carries its id. One that did not go out stays
     on the page to be sent again; until it is sent or left out, the answer cannot be
     saved and a link does not leave the page. The bytes pass through `/api/photos/<org>`, so the page
     policy stays "nothing beyond self". `proxy.ts` leaves that address out, because it
     would cut a body at the 64 KB of the forms, and the Worker entry gives it 2 MB; the route checks origin, session, type
     and size itself. A photo is read through the same address and never cached.
   - *Finishing (`/finish`):* first what is still needed, then faults (with the
     reading or the chosen answer), points not checked, and the rest, each a link to its point. The signature is never filled in. It covers
     the answers that were on the page: a newer one refuses it.
   - *Pausing:* a paused inspection keeps its answers and shows them without the form,
     until somebody who may fill it in goes on. FastAPI has no reason and no name for a
     pause, and the list of the day still says "Under way".
   - *Corrections:* a finished inspection never changes. A person who may correct adds a
     text about one point or the whole; it stands under the answers with name and time, the
     point links to it, and nobody can change it. It changes no result and reports no fault.
   - *Checklists (`/checklists`, `.../<id>`, `.../points/<key>`):* for the people who set
     up the rounds. A change goes to the draft of the next version; the version in use never
     changes. Each point is one form on its own page, saved by itself; a print of what was
     shown (`drafts.ts`) refuses a save over a change of somebody else to the same point. The
     level of a fault starts empty on a new point and must be there before publishing, which
     also asks for a tick that the airport approved the checklist. The ready drafts
     (`starters.ts`) come with levels: the pages call them suggestions, and say that nobody
     approved the draft. They were not compared with ICAO Doc 9137: the airport must do that
     before it approves one, and the pages say so.
   - *Plans (`/plans`):* which checklist, where, on which days and times, and when a round is
     late or missed. A plan is for whoever is on duty, or for one person from FastAPI's
     list of members who may do a round. A new checklist or plan
     carries the form's request ID, so a second send makes no second one.
   - *Open findings (`/<org>/inspections/findings`):* every finding that is not solved
     or accepted, the worst first and then the oldest, 50 at a time: what, where, how
     serious, who has it, how many days it is open and the day to solve it by. The place
     filter is a plain form, so the address can be kept; its choices are the places that
     have an open finding. FastAPI leaves out what the person may not read, and names who
     has the work order only to somebody who may read work orders. A person who
     may ask for a work order gets a button on each finding that has none; asking twice
     makes one order. News of an order travels through the outbox, which runs every 30
     seconds, so the page says that it shows about a minute later. The link on Inspections shows for a person who may read findings.
     *Checking:* a work order never closes a finding, so a person who may check says "It is
     solved" with a note: on a finding without a work order, or once the work is reported
     done, never about their own repair. After the work they can also say "The fault is
     still there"; then it is open again and new work can be asked for. That is why a
     closed work order cannot be opened again here: the first version leaves that out.
     A second send after a lost answer is known by its note. The form carries how the
     finding stood on the page (`state_key`), and FastAPI refuses it when that changed:
     an old page must not close a fault that somebody just called still there. Limit: when Work orders is
     switched off while work is under way, the finding gets no form here until it is on
     again, because FastAPI does not tell the page that no news can come.

12. **Work orders (`/<org>/work`, `.../<id>`):** in the menu only for a person who may
   read them. The list opens with "Yours" and "Nobody has these yet", late ones first;
   two links show all that is under way and all that is over, 50 at a time. A row has at
   most one filled button, the next step this person may take. One order: what it is,
   the next step, the checklist, then notes and photos, and the history closed. Each
   check saves by itself; the button to finish comes once the needed ones are done, and
   until then the page names them. A tick goes with how often the order was opened, as
   the screen showed it; when the answer shows that it was not kept, because the order was
   opened again or the item changed, the page says so. A photo goes on the order as soon
   as it is taken; while one waits, the order cannot be finished or closed.
   Whoever may start work may take an order nobody has.
   *Giving it out:* a person who may assign work gives it to one member, or to somebody
   else until it is done. FastAPI's list holds every active member by name, not who may do
   the work, so the page says to choose somebody whose role allows it. Nobody is chosen
   beforehand.
   *Closing:* a person who may close work also gets "Finished, to be checked" on the
   list. The order offers them "close it" or "send it back" with a reason, never to the
   person who did the work; FastAPI refuses that too.

   **Assets and maintenance.** From Work orders or the organisation menu, Assets
   lists in-service and retired equipment. Search by name, label code or place.
   Open an asset for its details, work history and maintenance schedules, where
   the corresponding read permissions allow them. The code stays fixed.
   Retiring an asset stops new work and preventive generation and keeps the history.

   Maintenance schedules come in next-due order. Choose Active, Paused or All
   to include ended schedules. Each row names its state, including overdue, due
   today and due later, on the Grenada calendar. The asset page asks the API for
   that asset's schedules, and the change page reads the schedule by id.

   The change page can set the asset, template, place, first date and interval.
   Changing the calendar picks the first occurrence on or after today in Grenada
   that is later than every occurrence already issued. Pausing and resuming keep
   the next due date. Ending needs the separate `workorders.schedules.end`
   permission and a full-page confirmation. Edit, pause and resume use
   `workorders.schedules.update`.
   Existing work orders stay available. Each edit carries its opened version.
   A stale save keeps the form and shows the current values before another edit.

   A schedule without its version or ended flag asks to be loaded again.
   A linked asset whose name could not be loaded is identified as unavailable.
   Stale asset and schedule edits show the current values and let the person
   reapply just their changes. A schedule's place is required on edits.

   Asset, work template and schedule creation use a retry key. Send the same
   values again after an unanswered save to get the same record. See the
   [work orders API reference](../api/workorders-reference.md#assets-and-prevention).

13. **Requests (`/<org>/requests`, `.../<id>`):** what the public sent with the website
   forms. The list opens on "New", with a link for each state, a choice of kind and
   "Only what is assigned to me". A row without a person or team says "Nobody has it
   yet". One request shows what was sent, who sent it and the history. Under each step
   that wrote to the sender stands what became of the mail; "not sent" is bold. Under
   "Received" stands why no confirmation went out, for example the daily limit.
   "What to do now" holds only the steps this person may take. "Take it" assigns the
   request to oneself and starts the work in one press. The answer has one box and two
   buttons (done or decline, approve or refuse), each saying that it mails. Nothing is
   filled in for the officer: an answer, a reason and a decision are always their own.

14. **Found items (`/<org>/requests/found-items`, `.../<id>`):** what is in storage, with
   a choice of state, kind and day, and a form to record one. The day is filled with
   today and says so; the only airport is filled; the kind of item never is. From a lost
   property request "Look for it in the found items" opens this list on the same kind,
   from the day it was lost, and the item offers "This is the item of the request". After
   the match the request opens, because the sender still has to be told. The name of the
   person who collects and the look at their photo ID are never filled in.

15. **Request settings (`/<org>/requests/settings`):** one form: which forms are open on
   the website, the airports, the teams and the days until details are removed. The text
   above the ticks says that a ticked form is public as soon as it is saved, and opening
   one needs a fresh tick that somebody reads its requests every working day. A person
   who may only read the settings gets them as text.

Inspections and work orders follow the room that is left beside the menu, not the
screen (`@container`, `FIELDS` and `BESIDE` in `src/components/controls.ts`). A phone
gets one column. A tablet upright gets the short fields of a form in pairs. A tablet
sideways and a desktop also get each point beside its answer, and a work order beside
its notes and photos.

16. **Vehicles (`/<org>/vehicles`, `.../<id>`, `.../<id>/check`):** in the menu only for
   a person who may read them. FastAPI gives the driving advice: "Check first", "May
   drive" or "Do not drive", an icon with words and the reasons. Those to check stand first.
   - *Check:* one point under the other, "OK" or "Fault" with nothing chosen
     beforehand; the remark hides once a point is OK. The fault and the odometer
     reading of the last check stand beside the field with their time, never in it. The
     form carries the list version and the release it was opened with.
   - *Steps:* only those the person may take. A release sends the block that was read;
     while a safety fault is open the page says so instead of showing the button. The
     sentences of a refusal are FastAPI's: they name the next step.
   - *Faults (`.../faults`):* for the workshop, by vehicle, those that stop a vehicle
     first. Repair and work order are on the vehicle's page; the request for an order
     takes vehicle, point and remark along by itself.
   - *Details (`.../new`, `.../<id>/edit`):* places in use are offered to pick from. A
     change sends only the fields that differ from what the form showed.

17. **Keys (`/<org>/keys`, `/new`, `/<id>`):** in the menu for every member while the product
   is on, because anybody can hold a key. First "Offered to you" (two answers), then
   "Keys you have" with "Pass it to a colleague", then the key desk for its officers.
   - *Desk:* where the key is, in words with an icon; "Late" and "The holder is no longer
     in this organisation" stand under it. Only the steps that fit the state are there. A
     colleague is chosen from the list, a person of another company is written with it.
     At a handover the date of the loan stands in the form and says where it is from.
   - *Changing details:* a field that somebody else changed after the page was opened is
     refused by name, and nothing is saved; changes of other fields go in beside it. The
     same holds for vehicles, units, companies, pass levels and the budget deputy.
   - *Places:* what a key opens shows only when FastAPI sends it. It is never in an
     address, so the search is by number.

18. **Passes (`/<org>/passes`, `/apply`, `/<id>`, `/<id>/correct`, `/visitors`,
   `/settings`):** in the menu for who can apply or works with passes.
   - *Applicant:* own applications with their state and reason. A renewal that could not
     outlast the present pass is refused with the first day on which it is possible. A new one is filled in from
     the last one, else from the account; a renewal, a new card or a change starts from the
     pass it is about. The conditions stand in the form in full, and the tick starts empty.
   - *Check:* the number goes by post and the answer stands below the field: valid or not,
     why and the level, never who. It goes away as soon as the number changes.
   - *Team:* opens with what waits for this person; cards to collect is another choice of the
     same list. A decision names the
     version that was read. The last day starts at the longest the level allows. Nobody
     sees a decision on their own application.
   - *Visitors:* passes that are out, late ones marked, and a new one with host and escort
     chosen from the colleagues or written.
   - *Settings:* levels, and the text of the conditions, each a new version.

19. **Tenants (`/<org>/tenancies`, `/new`, `/<id>`, `/<id>/check`, `/units`, `/companies`,
   `/companies/<id>`, `/lists`):** in the menu for everybody with a tenancy role. The roles
   are small, so every page shows only the parts and steps of the person who looks.
   - *List:* a choice of tenancies: end date near or passed, without valid insurance,
     drafts and the others, with a search for company or unit. Each row also says when the
     end is near, has passed or a valid insurance is missing.
   - *One tenancy:* the one move that is possible now, keys and equipment, pictures of
     documents, and a warning without insurance. "Draft the next tenancy" fills in company,
     unit, start date and notice from this one and says so; the end date starts empty.
   - *Checks:* one item under the other. The condition at the move-in stands beside the
     field, never in it. Who recorded the conditions gets no button to confirm them.
     Somebody who may record and confirm sees the fields first, and opens the saved
     conditions from there to read and confirm them. So nobody confirms while a change
     is not saved. The
     officer's name comes from the account.
   - *Not here:* the export of what is held about one person.

20. **Budget (`/<org>/budget`, `/new`, `/<id>`, `/<id>/edit`, `/deputy`):** in the menu for who may read
   budget requests, only in the organisation the person is employed in.
   The `ops-budget` release switch gates the pages, forms and menu item.
   - *List:* opens on the first list with something to do: requests that wait for this
     person, then for the accounts office the approved ones, else their own. Only the
     choices of the role are there, with how many wait.
   - *Asking:* the department comes from the employment record, the year and the currency
     are filled in, and budget lines used before can be picked. Amounts always start empty.
     It is saved as a draft, read once more on its own page and then sent.
   - *One request:* the facts, the step it waits at, and the decisions with name, time and
     reason; those of before a change stand apart. A request that was sent back says so and
     starts with the reason. Buttons follow the answer of FastAPI,
     so nobody sees a decision on their own request. Sending back and refusing need a
     reason. "Nobody can take the next step now" says what helps.
   - *Deputy:* who takes the last step for the general manager's own requests: who it is, by
     whom and when, whether they can sign and how many requests wait. A new one is chosen
     from the people who hold the role; without any, the page names the role that is needed.
   - *Not here:* attachments.

21. **Security (`/<org>/security`, `/setup`, `/shifts`, `/shifts/<id>`, `/rounds/<id>`, `/reports`,
   `/reports/new`, `/reports/<id>`):** in the menu for who may read the security board.
   - *Airport:* a person sees only the airports the security manager chose for them. Without
     one the page says so and offers a report. Security managers see every airport.
   - *Board:* the airport first, when there is more than one. Then where this person is now,
     the shift, the posts and the rounds. A post says who is there and since when, or "Nobody
     is here". A note for the next person stands at the post for 24 hours. Work goes on
     without a shift, and the page says so.
   - *Relieving:* its own form, with what the other person said. Taking another post ends the
     one before.
   - *One round:* the points in walking order, "In order" and "Problem" with each. A problem
     asks what is wrong and becomes a security report. Ending early asks for the reason. A
     supervisor sees who is walking under “Under way now” and can end that round; the page then says who ended it.
   - *Handover:* shows how things stand, asks what the next shift has to know and keeps both.
     Another person accepts it. The person who wrote it can accept it only with a reason,
     which stays on the record.
   - *Reports:* an officer sees only their own, a supervisor all. The text never changes
     after sending; people add notes. Closing asks how it ended and is final.
   - *Setup:* who works where, then the posts and patrols. The names are the organisation's own. Nothing is filled in, and the page asks
     not to write how a place is guarded or where it is weak.
   - *Not here:* photos, equipment checks, officer certificates and work without a network.

**How the request pages work (#1892).** For whoever changes them:

- Reads are in `src/lib/requests/load.ts` and `found.ts`. Every step on a request is one
  row of `changeRequestSchema` (`inputs.ts`), sent by `change.ts`. Every code of FastAPI
  has its words in `words.ts`, where a missing one fails the type check.
- The menu shows Requests only when FastAPI lets the person read them (`menuFor`).
- A refused form answers 422 and only a fault answers 502, because monitoring counts
  every 502. A new refusal of kind `failed` needs `refused: true` (`actions.ts`).
- A page offers only the `steps` FastAPI returns (`can_add`, `can_change` likewise).
- Every form carries `writer` and is refused without it. One that decides or mails also
  carries `seen` (the length of the history).
  When somebody else did something since, nothing is sent and the text stays. One's own
  steps do not count. `items` does the same for its found items, carrying up to 200
  found and 200 collected IDs. The forms of an item carry the match that was shown.
  FastAPI compares them under its lock, so two people
  who press in the same second cannot both go through. The settings
  and the edit of an item are compared there with what was shown as well.
- FastAPI leaves passenger assistance out for a person who may not read it. Never say
  here how many are left out.
- No name or text of a request in an address, browser title, cookie or log.
- The pages read on the server for each request and keep no client cache, so one
  organisation's requests cannot show in another.
- An item is matched only with `?request=<id>`, on the way from a lost property request.
- Saving the settings opens and closes the public forms: opening one needs `staffed`.

## Airport services

Bus (`/bus`), Janitor (`/janitor`) and Stores (`/stores`, "Salesbus" in GMS Admin) came
from GMS Admin, which keeps Met Office work only.

- **Who gets in.** They stand beside `/<org>`, not under it: most airport staff and the
  cleaning contractor's supervisor are members of no organisation here. The gate is the
  one of GMS Admin (`GET /auth/staff/me`), and the API decides per call what a person sees
  and does. Nobody has gained or lost a page by the move.
- **Menu.** Inside a service its own pages lead and take the phone's tab bar; elsewhere
  one group "Airport services" lists those the person has a right to. A right that cannot
  be read hides the link, never the page.
- **Home (`/`)** lists the person's services above their organisations. Somebody with one
  organisation and no service still goes straight to the Now view.
- **Look.** The pages are the ones of GMS Admin, with its small desk controls. Under a
  finger every button, field and link in a table is at least 44 px (`globals.css`,
  `[data-service]`). Tables wider than the screen scroll inside their own frame.
- **Until GMS Admin drops its pages** each repair goes to both apps;
  `src/services-copy.test.ts` compares them.
- **Not here:** Resources (all Met Office material) and the IT tickets page (advice only,
  it files nothing) stay in GMS Admin.

## Tickets

What staff report as broken, missing or unclear (#5245), at `/tickets`, behind the release
switch `ops-tickets`. Contract: [staff tickets](../api/staff-tickets-reference.md).

- **One button.** "Report something" leads the home page and the Tickets page, and stands
  under the picture on the Now view, which is the first page of somebody with one
  organisation. The form asks three things: what it is about, where, and what is wrong.
- **Words, not colours.** Received, Being handled, Done, No longer needed: each with a sign
  of its own shape. What the team wrote when it finished stands above the ticket.
- **A team's list** opens with what is new, the oldest first. "Take it" is one press. The
  other steps (give, pass on, finish) fold open, and only those the API allows are shown.
- **Not a safety report.** The form says so first, and links to the safety report of the
  person's organisation when they have one.
- **A kind that nobody looks after** stays in the form, greyed out, with the reason.
- **Private.** The browser title is "Ticket", never what somebody typed.

## States

The view re-reads the picture every 15 seconds. A failed refresh keeps the last
picture on screen and says "Could not refresh, showing the picture from
HH:MM" so a stale screen never passes for a live one. Loading, an ended session
(back to sign-in) and an organisation the person does not belong to ("not found")
are separate screens. If a session ends during a plain form post, sign-in
returns the officer to the page that held the form without resubmitting it.

## Purchase orders

Purchase orders appear in the Ops menu when the Stores purchase-order list
admits the account. The API checks the release switch and the department's
keys for every read and write. The list shows orders waiting for the account
first and department orders below, with separate pages. The record shows
the current terms and step, the people who can sign, any block and each
frozen round.

The draft keeps the requisition it started with. Saving an older edit shows
the current terms beside the retained edit. Approval confirms the displayed
supplier, total, round and step, and sends their displayed version. A fresh
two-step check uses the Ops authenticator code form. An unanswered order send
can be repeated from the same form after a fresh read. Approval levels apply
to later submissions. After an unanswered settings save, open current levels
and compare before making a new change. The approved order has an A4 print
view for manual dispatch.
