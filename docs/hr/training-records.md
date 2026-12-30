# Employee training records

**Status:** Active reference  
**Owner:** GAA (institutional content); maintained by Barrels Grenada  
**Last updated:** 2026-12-30

Record a course name and provider, training end date, result,
optional certificate expiry and notes against an employee. HR adds records;
employees read their own history. This does not certify operational competency.

The screen is `/hr/training`, linked from the HR dashboard. Select an organisation,
find an employee within your training access and view their paginated history.
The API returns creation/archive capabilities; hiding buttons is not authorisation.

The `hr.training.manage` permission permits creation and archival within an active
organisation or department assignment. `hr.training.read.department` permits scoped
reads. SELF assignments never permit department-wide management. Default HR-admin
roles receive management, while supervisor and management roles receive reads.
The existing permission seed updates those role bundles; it does not create new
assignments or expand the organisation/department scopes already assigned.

Records retain their filing department and organisation. Historical access remains
discoverable after a transfer, while new entries require management of the employee's
current department. Out-of-scope current department details are masked in search.
An employee's own historical training records preserve access to their old organisation
context without granting access to colleagues or other organisation data.

Corrections archive the original with a reason and add a replacement. Archived rows
remain available through the archive filter. Row locking preserves the first archive
actor, reason and timestamp when requests race. No hard-delete or in-place edit route
exists.

Migration `c1d2e3f4a5b6` adds only `hr.training_record`. No workflow type is added:
this is a maintained register, not an approval request. The new public API contract
is documented in [contracts](../api/contracts.md#employee-training-history).

A daily notification sweep (`sweep_training_expiry` in `hr/notifications.py`) reminds
the employee, their working supervisor and the HR roles before training ends, at the
lead times set for the `training.expiring` event (60, 30 and 7 days by default). Each
reminder goes out once per record, end date and lead time, also when the job runs twice
or missed a day. People who left, and people whose first day is still to come, get none,
also as a supervisor or with an HR role. A holder of an HR role without an employment
record still gets them.

## Required training and the matrix (#1890)

A **requirement** says that a department, or one position in it, needs a course, and
for how many months it counts (empty: it does not end by itself). It is ended, never
deleted. Only HR sets required training: of the default roles only `hr-admin` holds
`hr.training_requirements.set` and `hr.training_requirements.remove`. A manager records
training and sees what is required. Each key reaches only its holder's own scope.

The **matrix** compares everybody employed today with what they need:

| Status | Meaning |
| --- | --- |
| Valid | Completed, more than 60 days left or no end |
| Ends soon | 60 days or fewer left; the last day itself still counts |
| Ended | The last day has passed |
| Missing | No completed record |
| Not needed | No requirement for this person |

- Only the result "completed" counts. The end is the date on the certificate or the
  required period after completion, whichever comes first. Of several records the one
  that counts longest is used, but one without an end gives way to a newer one that
  ends. When a department rule and a position rule name the same
  course, the shorter period holds.
- Courses and positions are matched by name; letter case and extra spaces do not
  matter. A record under another name does not count, so the form for a record
  suggests the names of the required courses.
- HR sees the organisation, a manager the departments in their scope, everybody else
  only themselves. People who left drop out of the matrix and keep their records.
  New people are in it from their first day.
- Medical checks are not training and do not belong here.

The matrix does not certify competency and does not stop anybody from being rostered.
Training sessions (date, place, seats, attendance) are not built yet.

## Lessons and paths (#1890)

A department's own course on its daily work, taught by one colleague to the next. It is
separate from training records: a certificate is completed or not and may end, a lesson
is learned in steps and does not end.

It is on for staging and off on the live site, until the release switch
`hr-training-course` is on there
([how that works](../agents/landing-switched-off.md)). Off, its addresses answer
"not found", its screens are hidden, and the employee search leaves out people found
only through lesson levels or check results.

- A **lesson** has a number, a title, the minutes it takes, a text, a link to a recording
  and a link to more. Everybody in the department can read it. Whoever sets the lessons
  writes the text in the app, with simple marks for headings, lists, bold and italics. A
  recording is only a link: keep the file where only colleagues can open it. Name no
  colleagues in a text, because it is not cleared when somebody leaves. A **path** is a list of lessons in order, for everybody in the department or for
  chosen people. HR or the manager sets both. If somebody else saves first, the page
  keeps what you typed and asks you to refresh before trying again.
- Nobody gives a new **title** to a lesson in which they have a level themselves, in the app
  or with a file: a lesson record names a lesson as it is called now. A withdrawn level does
  not count. Somebody else who sets the lessons can do it.
- The **number** of a lesson never changes, and an ended lesson keeps it: a course file
  finds a lesson by its number. When the file has another title for that number, nothing
  is loaded until somebody ticks that new titles are allowed: it can be another lesson.
- **Check questions** belong to a lesson. Somebody of the department answers all of them
  and then sees the right answers with the reason. Only how many were right is kept, for
  the person, the trainers of the lesson and whoever may read the training. A result
  never gives a level: a trainer decides. The page shows the mark for the answers it just
  saved. Changing a choice clears its mark and reason until you check again. A result is marked "before the questions
  changed" when the questions, their options or the right answers are no longer the ones
  that were answered. The old questions are not kept: keep the course files.
- Lessons and questions can be **loaded from a file** (JSON, below). The page first shows
  what would change. Load is offered after a good check. Use the same file and title
  choice. With scripts off, choose the same file again to load it. Check again if the
  file, the title choice or any of the department's lessons changed since the check,
  including an ended lesson.
- Four **levels**: seen, done with help, done alone, can teach. The one with the
  latest day counts, so a level can also go down; a day before it is refused. A lesson is done from "done alone".
- **Who records a level:** HR and managers in their scope, and anybody who can teach the
  lesson, for colleagues in the same department. Nobody records their own. Only HR or a
  manager makes somebody a trainer ("can teach") or changes the level of a trainer.
  The app checks the lesson, employment and right to record again once it is the
  recorder's turn. Sending the same recording twice with the same submission ID keeps
  one entry, also if a later level counts or the entry was withdrawn.
- Each entry keeps the day, who taught and who recorded it. A wrong one is withdrawn
  with a reason and kept, never by the person it is about. A withdrawn entry stops
  counting. If there is no earlier entry that still counts, no level is shown.
- The change history names who was put on or taken off a path, and who did it. It keeps
  that a level was withdrawn, not the reason. It also keeps every time somebody answered
  the questions of a lesson. The levels and the number of right answers are masked for
  readers without `audit.view_sensitive`.
- **Who sees it:** everybody their own lessons; a trainer the colleagues who need the
  lessons they teach; HR, managers and supervisors the whole department, furthest behind
  first. My training also links to lessons in the person's department that are outside
  their paths. Those links are for reading.
- **Lesson record:** one person's lessons to print or save as PDF for an audit: every
  level with the day, who taught and who signed it off (recorded it with their own
  account), withdrawn ones marked, ended lessons too, and the newest quick check. For the
  person, and for whoever may read the training of the lesson's department (supervisors,
  managers, HR), not for trainers. It names the departments it covers. It also opens for
  somebody who moved or left, from Training, Records. My training keeps the print link
  when there are no active lessons on the person's paths. A copy on paper or as a file is
  outside the app: keep and destroy it like the rest of the personnel file.
- Somebody who works for another organisation now may still read their own record in the
  old one from the API. The HR site lists only organisations somebody works for or has a
  role in, so they ask HR there for the page.
- Somebody who changes department keeps their levels. A chosen path of the old
  department no longer applies to them.
- No period is set for keeping levels and results, as for training records.
- It shows that somebody can use a system or do a task. It does not certify competency.

A course file. Lessons are matched by `number`. Only `number` and `title` are needed; what
is left out stays as it is, and `null` clears it. A number of a lesson that has ended is a
problem: take that lesson out of the file, or give a new lesson a new number. A lesson with `"draft": true` is left out
with its questions. A lesson number may appear only once, and each question must name a
lesson in the file. The questions of a lesson replace the ones it had; a lesson without
questions in the file keeps them. `correct_index` counts from 0. Other keys are ignored.
Keep the file of a real course out of this repository.

The migrations for lessons, lesson text and checks refuse to roll back while they
hold data that would be lost. The refusal lists what it found and how many.

```json
{
  "lessons": [
    { "number": 1, "title": "Made-up lesson", "minutes": 5, "body": "## Steps\n1. Open it." }
  ],
  "questions": [
    {
      "id": "L01-Q1",
      "lesson": 1,
      "question": "Is this made up?",
      "options": ["No", "Yes"],
      "correct_index": 1,
      "why": "Every name in it is invented."
    }
  ]
}
```

## Read and sign (#1890)

HR puts out a document with a date to confirm by, for everybody or for chosen
departments. Staff open it, then confirm "I have read and understood it": the name on
their account, the time and the department they work in then are kept. A new version asks everybody again; earlier
confirmations stay with the earlier version. HR and managers see who has not confirmed
within their own scope and can send a reminder (per version one in 20 hours at most).
The change history names everybody who confirmed, so it is only for somebody who may
follow up on the whole audience of every version.

- **The proof** (`/read-and-sign/<id>/confirmations`) lists who confirmed each version,
  also of people who moved or left. A confirmation belongs to the department in which it
  was given. Beside the signed name stands the account that confirmed, and its name now
  when that differs: a person can change their own name. The fingerprint (SHA-256) of
  each version's file is stored when it is put out, to show later that the file is still
  the one people confirmed.
- The page of one document opens for a holder of any of the four keys; who confirmed is
  shown only with `hr.read_sign.read`.
- One rule for whose confirmations somebody sees: the departments where they hold
  `hr.read_sign.read`. Counts, readers, the proof and the change history all use it. The
  other keys show the document, without counts.
- Keys: `hr.read_sign.publish`, `.withdraw`, `.read`, `.remind`. Publishing to everybody
  needs an organisation-wide assignment.
- Who must read is worked out from today's employment: a newcomer is asked too, from
  their first day and not before, and somebody who left drops out.
- What the publisher may do is checked again after the file is stored, and a confirmation
  waits for a new version or a withdrawal that is being saved: an old or withdrawn
  version never takes one.
- The signature is the whole name on the account as the person wrote it.
- A newcomer gets one message about the documents that wait for them, on the morning of
  their first day of employment (`sweep_read_sign_newcomers`; event
  `read_sign.newcomer`). It goes out once, also when the job runs twice; after missed
  days it still goes out within two weeks. Withdrawn documents, confirmed ones and those
  put out after that first day do not count: the audience of a new one is told at once.
- **Limit: a move is not announced.** Somebody who changes department gets no message
  about the documents of the new one. They see them in their own list and stand among
  those who have not confirmed, so HR or the manager sends a reminder.
- **Before the first document goes out**, the flag `hr-app-notification-links` must be on
  for the organisation (`docs/operations/hr-on-workers.md`, step 9). While it is off, the
  messages link to the staff portal, which has no read-and-sign page.
- **An upload without an answer** (it ends after 60 seconds) may have been saved. The
  form says to look in the list before trying again; the API does not detect a second
  try.
- Staff are told on their page that HR and their manager see when they first opened a
  document.
- The file is stored as a row of Employee Documents without a person, with the same
  checks and the same private storage. The employee document screens never show it.
- A confirmation is a name and a time, not a drawn signature (`hr/signatures` stays the
  store for signed forms). No period is set for keeping confirmations and no job removes
  them.

No competency assessment is included. Certificate files remain
separately managed in Employee Documents.

Backend integration tests live in `tests/hr/test_training.py`,
`tests/hr/test_training_matrix.py`, `tests/hr/test_training_lessons.py` and
`tests/hr/test_read_sign.py`, covering scope,
validation, history, transfers, pagination and concurrent archival. They require a
disposable PostgreSQL service with database-creation privileges. The application's
restricted database role must not be elevated for tests. Run the repository's
`pnpm verify:backend` on the host or use the documented dedicated test-service setup.
