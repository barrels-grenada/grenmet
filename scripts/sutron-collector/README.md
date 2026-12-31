# Sutron Collector

A Python 3 edge collector for the Sutron automatic weather station at Maurice
Bishop International Airport.

## Mental model

```text
Sutron logger ← RF → Digi XTend ← RS-232 → Linux edge collector
                                               │
                                               └─ structured observations
```

The Digi modem behaves like a transparent serial cable. The collector writes
`show /tag /c\r\n` at 9600 baud, reads the tagged logger response, and turns
each valid row into an observation.

A row such as:

```text
QNH  1011.8  G  OK
```

is retained as the tag `QNH`, the exact decimal value `1011.8`, and both
status tokens `G` and `OK`. Their meanings are deliberately not guessed.
Unknown tags such as `MD` are retained rather than discarded.

## Offline exercise in WSL

From the repository root:

```bash
uv run --package sutron-collector sutron-collector fixture \
  scripts/sutron-collector/tests/fixtures/show_tag_c.txt
```

This uses the captured station response and does not open a serial port.

## Live Linux polling

Only use this after stopping or disabling every legacy process that can open
the same port:

```bash
uv run --package sutron-collector sutron-collector poll --port /dev/ttyS1
```

Defaults match the discovered installation: 9600 baud, 8 data bits, no parity,
1 stop bit, no flow control, a 5-second timeout, station
`MAURICEBISHOPINTL`, and station ID `13000`.

Never allow two processes to poll the same serial port simultaneously.

For a durable local archive and SURFACE handoff, supply both paths:

```bash
uv run --package sutron-collector sutron-collector poll \
  --port /dev/ttyS1 --format surface --station-code 78958 \
  --store /home/data/sutron-ng/archive/observations.db \
  --output-dir /home/data/sutron-ng/outgoing
```

The poll is saved to SQLite before its SURFACE CSV is written. If export fails,
the original reading and logger status tokens remain in the archive. The CSV
uses poll time, not a verified logger measurement time; off-hour polls must not
be presented as top-of-hour observations for WIS2 publication.

To recreate a missing handoff after fixing an export error, use the exact
`observed_at` timestamp from the SQLite archive:

```bash
sutron-collector replay \
  --store /home/data/sutron-ng/archive/observations.db \
  --collected-at 2026-08-15T14:07:03+00:00 \
  --output-dir /home/data/sutron-ng/outgoing
```

Confirm that SURFACE has not already ingested that poll before replaying it.

## Station delivery

The optional `pair` and `push` commands use a separate timer and the existing
archive. See [setup, delivery states and recovery after a 401](deploy/README.md#optional-delivery-to-the-station-api).
The server owner must turn on `ORG_PUSH_AGENTS_ENABLED` before pairing. Give
`pair --station-id` the archive's numeric station ID, the one used by `poll`.

The code must be made for weather station readings and starts with `bpcs_`. The
program checks this first and sends the server what it needs, so a code for
something else is refused without being used up. The program also says in words
what a refusal can mean:

- **404** — Check the HTTPS API base and ask the server owner to confirm the
  switch is on before retrying. The code was not used.
- **409** — The code was already used. Check for a working state file. If the
  pairing did not complete locally, request a fresh code.
- **410** — The code expired or was cancelled. Request a fresh code.
- **412** — The code is for something else or for another station. With
  `--replace` it must be for the station that is paired now.

Use `--replace` when pairing again with an existing state file. Give the same
`--station-id` as before: another one is refused before the code is used. If the
archive really has a new ID, add `--change-station-id`. The receipts are kept by
station ID, so the next push sends the readings of the last 90 days once more.

### Move or replace an archive

Pause polling and scheduled pushes and wait for both to finish. Run a manual
`push` on the old archive without `--since`. Send all waiting readings before
switching. Check that the command exits 0 and prints `pending=0`. Review any
set-aside readings separately. If readings still wait or need review, keep the
old archive.

For a rename, move the closed SQLite archive with its delivery receipts intact.
Update the polling and push paths before restarting the timers. To send a kept
archive from the same station later, run:

```bash
sutron-collector push --store "$OLD_ARCHIVE" --state-file "$STATE_FILE"
```

Use the existing pairing for that station and check the pending count again.

To send the archive to a different destination, pause both timers, wait for
running jobs to finish and copy the archive with SQLite itself, which includes
the newest polls:

```bash
sqlite3 "$ARCHIVE" ".backup '$ARCHIVE_COPY'"
```

In the copy you plan to send, clear both delivery
tables in one transaction and keep `observations` intact:

```bash
sqlite3 "$ARCHIVE_COPY" 'BEGIN; DROP TABLE IF EXISTS push_delivery; DROP TABLE IF EXISTS push_destination; COMMIT;'
```

Pair with a new state file and push the copy. The sender recreates the delivery
tables and sends eligible readings again. Before you restart the timers, set
polling and pushing to the same archive and the push to its state file.

Re-pairing with `--replace` for the
same API address, organisation and binding keeps the existing receipts.

## Phase 1 boundary

Included:

- real-capture parsing;
- exact logger command;
- bounded attempts;
- explicit serial settings;
- fixture and fake-transport tests;
- JSON output for inspection;
- durable SQLite storage, SURFACE CSV handoff, and manual replay;
- systemd service and timer templates for a verified edge host.

Deferred until the hardware boundary is proven:

- PostgreSQL/FastAPI ingestion;
- automatic replay of archived polls after a failed handoff;
- CIMH SFTP delivery;
- historical SQLite migration.
