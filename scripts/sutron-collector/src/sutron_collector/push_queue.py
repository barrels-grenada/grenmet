"""Delivery receipts in the existing archive. Finish every SQL statement before I/O."""

import sqlite3
import sys
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sutron_collector.push_client import Client, Device, Refusal, encode

LIMIT = 256 * 1024
MAX_AGE = timedelta(days=90)
MAX_AHEAD = timedelta(minutes=10)
MIN_HEARTBEAT_TIME = datetime(2000, 1, 1, tzinfo=UTC)
PREFIX = b'{"readings":['
SCHEMA = """
CREATE TABLE IF NOT EXISTS push_delivery (
    station_id INTEGER NOT NULL, observed_at TEXT NOT NULL, tag TEXT NOT NULL,
    raw_line TEXT NOT NULL, result TEXT NOT NULL, retry BLOB,
    PRIMARY KEY (station_id, observed_at, tag)
) WITHOUT ROWID
"""
# A corrected logger line is a new delivery, even if saved during the POST.
WAITING = """
FROM observations AS o LEFT JOIN push_delivery AS d
USING (station_id, observed_at, tag)
WHERE (d.result IS NULL OR d.result IN ('retry', 'waiting', 'old')
       OR d.raw_line != o.raw_line)
AND o.station_id = ?
"""


DAMAGED = "damaged time"


def sound_time(value: object) -> bool:
    """A time with a zone, as the archive writes it."""
    try:
        return (
            isinstance(value, str)
            and datetime.fromisoformat(value).utcoffset() is not None
        )
    except ValueError:
        return False


def match_destination(db: sqlite3.Connection, device: Device) -> bool:
    db.execute("""
        CREATE TABLE IF NOT EXISTS push_destination (
            id INTEGER PRIMARY KEY CHECK (id = 1), api_url TEXT NOT NULL,
            organisation_id TEXT NOT NULL, binding_id TEXT NOT NULL
        )
        """)
    destination = (device.url.rstrip("/"), device.organisation_id, device.binding_id)
    current = db.execute(
        "SELECT api_url, organisation_id, binding_id FROM push_destination WHERE id = 1"
    ).fetchone()
    if current is not None:
        return tuple(current) == destination
    with db:
        db.execute("INSERT INTO push_destination VALUES (1, ?, ?, ?)", destination)
    return True


@dataclass
class Reading:
    station: int
    at: str
    tag: str
    raw: str
    wire: bytes


def reading(row: sqlite3.Row) -> Reading:
    raw = row["raw_line"]
    fields = raw.split()
    # The archive's decimal column can lose leading zeros and an explicit sign.
    wire = encode(
        {
            "observed_at": row["observed_at"],
            "tag": row["tag"],
            "value": fields[1] if len(fields) >= 3 else row["value"],
            "status": row["status_tokens"].split(),
            "raw": raw,
        }
    )
    return Reading(row["station_id"], row["observed_at"], row["tag"], raw, wire)


class Queue:
    def __init__(
        self, db: sqlite3.Connection, since: datetime | None, station_id: int
    ) -> None:
        self.db = db
        db.row_factory = sqlite3.Row
        db.execute(SCHEMA)
        self.accepted = 0
        self.refused = 0
        self.early: set[str] = set()
        self.where = WAITING
        self.params: tuple[int | str, ...] = (station_id,)
        if since and since.utcoffset() is None:
            raise ValueError
        # Before the date filter, which such a reading would drop without a word.
        self.set_aside_damaged()
        if since:
            self.params = (station_id, since.isoformat())
            excluded = db.execute(
                "SELECT count(*) "
                + WAITING
                + " AND julianday(o.observed_at) < julianday(?)",
                self.params,
            ).fetchone()[0]
            print(f"excluded={excluded}")
            self.where += " AND julianday(o.observed_at) >= julianday(?)"

    def set_aside_damaged(self) -> None:
        """No server takes a reading without a usable time, and as the oldest one it
        would stop the heartbeat. It is reported once and stays in the archive."""
        self.db.create_function("sound_time", 1, sound_time, deterministic=True)
        damaged = self.db.execute(
            "SELECT o.station_id, o.observed_at, o.tag, o.raw_line "
            + self.where
            + " AND (julianday(o.observed_at) IS NULL"
            + " OR NOT sound_time(o.observed_at))",
            self.params,
        ).fetchall()
        with self.db:
            self.db.executemany(
                "INSERT OR REPLACE INTO push_delivery VALUES (?, ?, ?, ?, ?, NULL)",
                [(*row, DAMAGED) for row in damaged],
            )
        for row in damaged:
            print(
                f"set aside {row['tag']} {row['observed_at']!r} ({DAMAGED})",
                file=sys.stderr,
            )

    def pending(self) -> tuple[int, str | None]:
        # SQLite takes the bare column from the row supplying the sole MIN.
        count, oldest, _ = self.db.execute(
            "SELECT count(*), o.observed_at, min(julianday(o.observed_at)) "
            + self.where,
            self.params,
        ).fetchone()
        return count, oldest

    def too_early(self, oldest: str | None, now: datetime) -> bool:
        if oldest is None:
            return False
        if not MIN_HEARTBEAT_TIME <= datetime.fromisoformat(oldest) <= now + MAX_AHEAD:
            print(f"check clock {oldest}", file=sys.stderr)
            return True
        return oldest in self.early

    def record(self, rows: list[Reading], result: str) -> None:
        with self.db:
            self.db.executemany(
                "INSERT OR REPLACE INTO push_delivery VALUES (?, ?, ?, ?, ?, ?)",
                [
                    (
                        r.station,
                        r.at,
                        r.tag,
                        r.raw,
                        result,
                        r.wire if result == "retry" else None,
                    )
                    for r in rows
                ],
            )

    def set_aside(self, item: Reading, status: int) -> None:
        reason = f"HTTP {status}"
        self.record([item], reason)
        self.refused += 1
        print(f"set aside {item.tag} {item.at} ({reason})", file=sys.stderr)

    def send(self, client: Client, device: Device, rows: list[Reading]) -> None:
        body = PREFIX + b",".join(r.wire for r in rows) + b"]}"
        if len(rows) == 1 and len(body) > LIMIT:
            # Our own limit: no server answer is needed to know it cannot go.
            self.set_aside(rows[0], 413)
            return
        try:
            # A crash after the POST must replay this exact batch, even after a poll.
            self.record(rows, "retry")
            reply = client.post(
                "/eregister/public/station-readings/" + device.binding_id,
                body,
                device.device_token,
            )
            counts = [reply.get(k, -1) for k in ("stored", "duplicates", "conflicts")]
            if any(type(n) is not int or n < 0 for n in counts):
                raise Refusal()
            if sum(counts) != len(rows):
                raise Refusal()
            try:
                received = datetime.fromisoformat(reply["received_at"])
                ahead = datetime.fromisoformat(rows[-1].at) - received
                if ahead > MAX_AHEAD:
                    print("check clock against API receipt", file=sys.stderr)
            except KeyError, TypeError, ValueError:
                raise Refusal() from None
        except Refusal as error:
            if error.status not in (413, 422):
                raise
            early = [row for idx, row in enumerate(rows) if idx in error.early]
            if early:
                self.record(early, "waiting")
                self.early.update(row.at for row in early)
                print("check clock against API", file=sys.stderr)
                remaining = [
                    row for idx, row in enumerate(rows) if idx not in error.early
                ]
                if remaining:
                    self.send(client, device, remaining)
                return
            if len(rows) > 1:
                self.record(rows, "waiting")
                middle = len(rows) // 2
                self.send(client, device, rows[:middle])
                self.send(client, device, rows[middle:])
                return
            # Recorded at once, so a stop by the upload allowance keeps the
            # progress and the next run starts behind this reading.
            self.set_aside(rows[0], error.status)
            return
        self.record(rows, "sent")
        self.accepted += len(rows)
        print(f"stored={counts[0]} duplicates={counts[1]} conflicts={counts[2]}")
        if counts[2]:
            # The receipt identifies the batch, not individual conflicts.
            print("conflict candidates", *(f"{r.tag}@{r.at}" for r in rows))

    def drain(self, client: Client, device: Device, now: datetime) -> None:
        """Send what waits, oldest first. A refused reading is kept and passed."""
        # Page a stable list of keys. Avoid rescanning the whole archive for every
        # batch or keeping a read cursor open across network calls.
        # The API takes nothing older than 90 days. Sending it anyway would spend
        # the upload allowance on refusals and never reach the newer readings.
        # They stay waiting, so a clock corrected later still sends them, and
        # are marked so that they are reported once.
        floor = (now - MAX_AGE).isoformat()
        with self.db:
            newly_old = self.db.execute(
                """INSERT OR REPLACE INTO push_delivery
                   SELECT o.station_id, o.observed_at, o.tag, o.raw_line, 'old', NULL
                   """
                + self.where
                + " AND julianday(o.observed_at) < julianday(?)"
                + " AND d.result IS NOT 'old'",
                (*self.params, floor),
            ).rowcount
        if newly_old:
            print(
                f"older than 90 days, kept and not sent: {newly_old}", file=sys.stderr
            )
        self.db.execute(
            "CREATE TEMP TABLE backlog AS SELECT o.station_id, o.observed_at, o.tag "
            + self.where
            + " AND julianday(o.observed_at) >= julianday(?)"
            + " AND julianday(o.observed_at) <= julianday(?)"
            + " ORDER BY d.retry IS NULL, julianday(o.observed_at), o.tag",
            (*self.params, floor, (now + MAX_AHEAD).isoformat()),
        )
        offset = 0
        while True:
            page = self.db.execute(
                """SELECT o.*, d.retry, d.raw_line AS original FROM backlog AS b
                   JOIN observations AS o USING (station_id, observed_at, tag)
                   LEFT JOIN push_delivery AS d USING (station_id, observed_at, tag)
                   WHERE b.rowid > ? ORDER BY b.rowid LIMIT 500""",
                (offset,),
            ).fetchall()
            batch: list[Reading] = []
            size = len(PREFIX) + 2
            for row in page:
                if row["retry"]:
                    item = Reading(
                        row["station_id"],
                        row["observed_at"],
                        row["tag"],
                        row["original"],
                        row["retry"],
                    )
                else:
                    if page[0]["retry"]:
                        break
                    item = reading(row)
                size += len(item.wire) + bool(batch)
                if batch and size > LIMIT:
                    break
                batch.append(item)
            if not batch:
                return
            self.send(client, device, batch)
            offset += len(batch)
