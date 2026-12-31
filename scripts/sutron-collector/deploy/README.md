# Deploying alongside the legacy poller

Host names, network addresses, accounts, paths, installed software and the
legacy polling schedule are kept in the site's private records.

## Install the collector

1. Check that the service account can open the serial port and write to the
   archive and handoff directories. The collector needs Python 3.14. Use a
   standalone interpreter if the legacy poller needs the system Python.
2. Install the collector wheel in a virtual environment. Adapt the supplied
   service and timer to the site's interpreter, account, serial port, station,
   directories and schedule. Keep writes limited to the collector's directories.
3. Check the legacy schedule before deploying. Only one process can hold the
   serial port. Pick a free slot and leave `Persistent=true` off so a missed
   run does not overlap a legacy poll.
4. Install the adapted units and reload systemd. Start
   `sutron-collector.service` once in a free slot. Check its journal, the
   SQLite archive, the SURFACE handoff and the next legacy output.

Enable the timer after the dry run:

```bash
sudo systemctl enable --now sutron-collector.timer
systemctl list-timers sutron-collector.timer
```

Check the next run against the legacy schedule. To stop scheduling new polls,
run `sudo systemctl disable --now sutron-collector.timer`.

SURFACE pulls its handoff files over FTP. Configure the ingestion record for the
station, folder, file pattern, SURFACE decoder and removal after ingestion.
Create any missing variables before the first pull. Site-specific ingestion
settings are kept in the site's private records.

## Optional delivery to the station API

Before the first real station, both sides must be up to date: the server on a
release that checks what a pairing code is for (it answers 412 to a wrong one),
and this program installed from that release or a later one. Install a test copy
again even if it shows the same version number: earlier copies did not send what
the code must be for, so a wrong code was used up.

Follow the [pairing checks](../README.md#station-delivery) before starting.
Run these commands as the service account with the collector on its path.
Use one archive per station and put the state file in a private directory.
Set `API_URL` to the HTTPS base including `/api/v1`, without credentials or query
parameters. Set `STATION_ID` to the numeric ID used by `poll` in the archive.
Set `ARCHIVE` and `STATE_FILE` to the site's chosen paths.

```bash
sutron-collector pair --api-url "$API_URL" --station-id "$STATION_ID" --state-file "$STATE_FILE"
sutron-collector push --store "$ARCHIVE" --state-file "$STATE_FILE"
```

Enter the one-use code at the hidden prompt. Check the label, station,
expiry and token prefix before pushing. Keep the state file at mode 0600.
The first push includes the whole archive. To exclude earlier readings add
`--since` with an inclusive timestamp and timezone to every scheduled push.
The excluded count applies to that run only.

- **Ready** sends waiting readings and prints `pending=N`. The heartbeat
  includes the count and, when within the API's clock window, the oldest time.
  A concurrent run exits.
- **Waiting** keeps unconfirmed readings for retry. Exit 1 reports failure.
  The collector's back-off is capped at one hour. An upload 429 can
  schedule a wait of up to 26 hours using the server's `Retry-After`.
  During an upload wait, heartbeats continue on scheduled runs.
  An upload 400 or 408 says that the batch did not arrive well. It waits
  unchanged for the next try, as after a 503.
  Status 0 means there was no usable response.
  A 403 or 404 also keeps everything. The run says what it can mean: sending
  switched off on the server, a wrong address, a station out of use, a suspended
  organisation, or a pairing for another station. It also says whom to ask.
  After every failure the run prints the time of the next try in UTC.
- **Stopped** follows a 401. Exit 3 persists across restarts when the stop is
  saved. If the journal reports a failed save, stop the push timer and free
  space. Obtain a new code for the same organisation and station and run
  `pair` with `--replace`. After confirming delivery, revoke the old device
  if still active. Polls continue independently.
- **Set aside** means a single reading was refused (413 or 422) or
  exceeds the size limit. It stays in the archive with the reason in
  `push_delivery.result`, is named in the journal and is excluded from
  `pending=N`. The run also prints `refused=N`. A corrected logger line
  becomes eligible again. If the cause was on the server, stop the push timer
  and clear the refusal receipts to send those readings again:

  ```bash
  sqlite3 "$ARCHIVE" "DELETE FROM push_delivery WHERE result LIKE 'HTTP %'"
  ```

- **Damaged time** means a reading in the archive has no usable time. It is
  named once in the journal, also with `--since`, stays in the archive with that
  reason and is not sent. All others go on, and so does the heartbeat.
- **Older than 90 days** readings are never sent, because the API does not take
  them. They stay in the archive and count as pending.
- **Clock ahead** readings stay pending until they are within the upload
  window. Check the station's clock. Readings retain their recorded time.
- **Conflicts** count as sent. The API gives a count and the journal lists
  the batch's candidate tags and times.

Adapt the push service to use the same paths. Install the adapted push service
and timer, then reload systemd:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now sutron-push.timer
journalctl -u sutron-push.service -n 20 --no-pager
```

`sudo systemctl disable --now sutron-push.timer` stops scheduling deliveries.
The polling timer and serial port are independent.
