"""Operations log domain (ADR-0067). Notes for anyone changing it.

**Owner:** Barrels Grenada. First module of the airport operations programme
(`docs/products/airport-operations-programme.md`); architecture ADR-0067. Organisation
scoped: the airport authority is one organisation like any other.

- **Tables** in the `opslog` schema of the main database (migration
  `2026-11-25_opslog.py`, revision `opslog20261125`; `handover` in
  `2027-01-11_opslog_handover.py`): `log`, `category` (three levels,
  `depth` 1 to 3), `entry`, `entry_comment` (insert only), `handover`. Models are `OpsLog*` classes.
  Ids are prefixed strings (`olg_`, `olc_`, `ole_`, `olm_`). `author_id` is an auth user
  id with no foreign key.
- **Routes** (`router.py`, zone `org`, ADR-0025): every route uses
  `require_org_permission` with one `opslog.*` key; no superuser bypass. Every lookup
  filters on the organisation in SQL. Private entries are 404 without
  `opslog.entries.private`, never 403, so their existence is not revealed.
- **Edit rules** (`service.update_entry`): only manual entries, only in an `open` log,
  only by the author, only inside `edit_window_minutes` when set. `append_only` allows
  comments; `locked` allows neither. Archived logs refuse every write. The edit window
  counts from `created_at` and does not restart after an edit. Sending `null` for
  `text` or `occurred_at` is 422.
- **History** (`audit.py`): logs, categories, entries and comments are tracked under
  `platform_organisation`. Entry text is deliberately not excluded: an edited entry
  must keep its earlier text on record. Platform superusers can read organisation
  history, private entry text included (platform support access).
- **Automatic entries** (`outbox_handlers.py`, topic `opslog.entry_post`, payload in
  `messages.py`): other modules never import opslog; they enqueue the message and
  reference their record as `(kind, id)`. The handler skips a message whose entry
  exists (`entry.outbox_message_id` is unique), drops a message for an organisation
  without the entitlement, without a receiving log, or naming a log archived since,
  and dead-letters
  (`TerminalFailure`) a bad payload or a `log_id` that is not the organisation's.
- **Photos** (`attachments.py`, purpose `opslog-photo`) hold an upload id only; an
  entry's `record` gets its title from `src/organisations/record_links.py` when the viewer may see it.
- **Daily summary** (`summary.py`, job `jobs.send_opslog_daily_summaries` at 10:05
  UTC): members subscribe per log; the notifications module delivers it (event
  `opslog.daily_summary`); private entries are never counted or quoted;
  suspended organisations and people without the read key get nothing.
- **Category follows** (`category_follow.py`): `category_follower` records each
  member's choice. The outbox sends `opslog.category_entry` after commit for
  new entries only. It checks the read key again and skips private entries
  and the author. Following a category covers its subcategories.
- **Shift handover** (`handover.py`, #1875): the log has no shifts, so the person
  handing over states the period. An open item is an entry marked for follow-up
  (`follow_up_*` columns) and not yet closed; a handover copies the log's open
  items and those closed in the period into `handover.items` (capped, and it says
  how many it left out). One per shift start, under a lock on the log row.
  Afterwards it is only acknowledged (by someone else) or taken back (by its
  maker, before that), under a row lock. A gap or overlap is recorded on the
  handover that starts later, from those that exist when it is made: an earlier
  record is never rewritten, so one made afterwards for an earlier period shows
  no warning on either. People are stored as ids and named at
  read. Private items are filtered at read. Open incidents are not pulled in:
  mark the incident's automatic entry.
- **Actions** (`actions.py`, #1873): an open item with `follow_up_owner_id`,
  `follow_up_team`, `follow_up_due_on`, `follow_up_started_at` and
  `follow_up_dropped_reason`. No second list and no stored status: the state is read
  from those columns, so handovers carry actions as they always carried open items.
  Never add a table for tasks here; safety actions stay in `cases`. `follow_up_period`
  is not one: it keeps an earlier opening when an action is opened again, so the report
  of a past day still knows how the action stood.
- **Daily report** (`daily_report.py`, `daily_report_pdf.py`, #1873): one row for each
  airport (`log.airport`) and Grenada day with four own fields; everything else is
  gathered live and copied into an insert-only `daily_report_version` when it is sent.
  Other modules add a part through `src/organisations/day_sections.py`, never by an
  import. A part with nothing in it is "not reported". Private entries never enter.
  Everything reads as it stood at the end of the day (`Day.moment`). `report_scope.py`
  decides which entries stand in it: an automatic entry keeps its module's read key and
  its record's airport (`day_sections.EntrySource`), at gathering and for each reader.
- **Airport of a log** (`service.update_log`): a log without one can always be given
  one. It can be changed or cleared only until a daily report of that airport is sent
  for a day on or after the log's first entry; then 409: archive the log and start a new
  one. `daily_report._moved_away` covers a report sent while the log had no airport.
- **Projects** (`projects.py`, #1873): a name and an insert-only weekly note.
  The report of a past day lists the projects that were in the list at its end
  (`project_archived_period` keeps an archiving that was undone). A note written late
  for an earlier week counts for that week.
- Routes of these three: `report_router.py`; bodies: `report_schemas.py`; migration
  `2027-01-14_opslog_daily_report.py`.
- **Not built yet** (issue #1875): structured logs.

Keyword search (`q`) is an unindexed `ILIKE` within one log; fine at airport volumes,
add a trigram index if a log grows large.

## Tests

`tests/opslog/`: rules, filters and keyset paging, private entries, cross-organisation
and superuser refusal, entitlement, audit of the earlier text, and the outbox handler.
"""
