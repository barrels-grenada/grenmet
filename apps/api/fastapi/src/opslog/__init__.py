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
- **Not built yet** (issue #1875): structured logs.

Keyword search (`q`) is an unindexed `ILIKE` within one log; fine at airport volumes,
add a trigram index if a log grows large.

## Tests

`tests/opslog/`: rules, filters and keyset paging, private entries, cross-organisation
and superuser refusal, entitlement, audit of the earlier text, and the outbox handler.
"""
