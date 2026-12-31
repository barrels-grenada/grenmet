import argparse
import fcntl
import getpass
import json
import os
import random
import sqlite3
import stat
import sys
import tempfile
import warnings
from collections.abc import Callable, Sequence
from contextlib import closing
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import cast

from sutron_collector.collector import Clock, Collector, utc_now
from sutron_collector.models import CollectedBatch
from sutron_collector.push_client import (
    MAX_BACKOFF,
    MAX_UPLOAD_DELAY,
    PAIR_WORDS,
    PURPOSE_CODE,
    PUSH_WORDS,
    Client,
    Device,
    Refusal,
)
from sutron_collector.push_queue import Queue, match_destination
from sutron_collector.store import ObservationStore
from sutron_collector.surface_export import render_surface_csv, surface_filename
from sutron_collector.transport import SerialSettings, SerialTransport

DEFAULT_STATION_NAME = "MAURICEBISHOPINTL"
DEFAULT_STATION_ID = 13000
# SURFACE Station.code, confirmed against the running instance 2026-08-15:
# "MAURICE BISHOP INTL AIRPORT". 78958 is the WMO index number for Point
# Salines, so it is also the basis of the station's WIGOS identifier.
DEFAULT_STATION_CODE = "78958"


class FixtureTransport:
    def __init__(self, payload: bytes) -> None:
        self.payload = payload

    def query(self, command: bytes) -> bytes:
        del command
        return self.payload


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Collect tagged observations from a Sutron weather station"
    )
    subcommands = parser.add_subparsers(dest="command", required=True)

    fixture = subcommands.add_parser(
        "fixture", help="parse a saved logger response without hardware"
    )
    fixture.add_argument("path", help="path to a captured logger response")
    _add_station_arguments(fixture)

    poll = subcommands.add_parser("poll", help="query a logger through a serial port")
    poll.add_argument("--port", default="/dev/ttyS1")
    poll.add_argument("--baudrate", type=int, default=9600)
    poll.add_argument("--timeout", type=float, default=5.0)
    poll.add_argument("--max-bytes", type=int, default=5000)
    poll.add_argument("--attempts", type=int, default=3)
    _add_station_arguments(poll)

    replay = subcommands.add_parser(
        "replay", help="recreate one SURFACE handoff from an archived poll"
    )
    replay.add_argument("--store", required=True, help="existing SQLite archive")
    replay.add_argument("--station-id", type=int, default=DEFAULT_STATION_ID)
    replay.add_argument("--station-code", default=DEFAULT_STATION_CODE)
    replay.add_argument("--collected-at", required=True, help="exact ISO timestamp")
    replay.add_argument("--output-dir", required=True)

    pair = subcommands.add_parser("pair", help="exchange a station pairing code")
    pair.add_argument("--api-url", required=True)
    pair.add_argument(
        "--station-id", type=int, required=True, help="station ID in the archive"
    )
    pair.add_argument("--replace", action="store_true")
    pair.add_argument(
        "--change-station-id",
        action="store_true",
        help="with --replace: accept another archive station ID than before",
    )
    push = subcommands.add_parser("push", help="deliver waiting station readings once")
    push.add_argument("--store", type=Path, required=True)
    push.add_argument("--since", help="inclusive ISO timestamp with timezone")
    for command in (pair, push):
        command.add_argument("--state-file", type=Path, required=True)
        command.add_argument(
            "--allow-local-http", action="store_true", help="loopback tests only"
        )

    return parser


def _add_station_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--station-name", default=DEFAULT_STATION_NAME)
    parser.add_argument("--station-id", type=int, default=DEFAULT_STATION_ID)
    parser.add_argument(
        "--format",
        choices=("json", "surface"),
        default="json",
        help="json to inspect a reading, surface for SURFACE CSV ingestion",
    )
    parser.add_argument(
        "--station-code",
        default=DEFAULT_STATION_CODE,
        help="SURFACE Station.code; becomes surface_<code>.csv",
    )
    parser.add_argument(
        "--output-dir",
        help="write the reading to a file here instead of standard output",
    )
    parser.add_argument(
        "--store",
        help="SQLite archive; save a complete poll before producing any output",
    )


def _batch_payload(batch: CollectedBatch) -> dict[str, object]:
    return {
        "station_name": batch.station_name,
        "station_id": batch.station_id,
        "collected_at": batch.collected_at.isoformat(),
        "observations": [
            {
                "tag": observation.tag,
                "value": str(observation.value),
                "status_tokens": list(observation.status_tokens),
                "raw_line": observation.raw_line,
            }
            for observation in batch.observations
        ],
    }


def _render(batch: CollectedBatch, output_format: str) -> str:
    if output_format == "surface":
        return render_surface_csv([batch])
    return json.dumps(_batch_payload(batch), indent=2) + "\n"


def _write_batch(
    batch: CollectedBatch,
    output_format: str = "json",
    *,
    station_code: str = DEFAULT_STATION_CODE,
    output_dir: str | None = None,
) -> None:
    """Print the reading, or write it to a file for SURFACE to ingest.

    The file is written to a temporary name and then renamed. A rename is
    atomic on the same filesystem, so an ingester watching the directory can
    never pick up a half-written file -- the same reason the legacy CIMH
    upload wrote to a temporary name before renaming.
    """
    payload = _render(batch, output_format)

    if output_dir is None:
        sys.stdout.write(payload)
        return

    directory = Path(output_dir)
    directory.mkdir(parents=True, exist_ok=True)

    if output_format == "surface":
        target = directory / surface_filename(station_code, at=batch.collected_at)
    else:
        target = directory / f"{station_code}_{batch.collected_at:%Y%m%d_%H%M}.json"

    pending = target.with_name(target.name + ".partial")
    pending.write_text(payload, encoding="utf-8")
    pending.replace(target)

    sys.stdout.write(f"wrote {target}\n")


def _load(path: Path) -> Device | None:
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    with os.fdopen(fd) as source:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
            raise PermissionError
        if stat.S_IMODE(info.st_mode) != 0o600:
            raise PermissionError
        return Device(**json.load(source))


def _save(path: Path, device: Device) -> None:
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w") as target:
            json.dump(asdict(device), target)
            target.flush()
            os.fsync(fd)
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def _pair(args: argparse.Namespace, old: Device | None) -> int:
    if old and not args.replace:
        print("Already paired. Use --replace to pair again.", file=sys.stderr)
        return 1
    client = Client(args.api_url, args.allow_local_http)
    if old:
        # Checked before the code is used, because the code works once.
        paired = Client(old.url, allow_local_http=True)
        if not client.same_address(paired):
            print(
                "The API address differs from the paired one. Use a new state file.",
                file=sys.stderr,
            )
            return 1
        known = old.archive_station_id
        if known not in (None, args.station_id) and not args.change_station_id:
            print(
                f"This station was paired with archive station ID {known}, not "
                f"{args.station_id}. Check --station-id. If the archive really has "
                "the new ID, add --change-station-id. The code was not used.",
                file=sys.stderr,
            )
            return 1
        # The receipts in the archive hold the address as it was first written.
        client.url = old.url
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        code = getpass.getpass("Pairing code: ").strip()
    if not code.startswith(PURPOSE_CODE):
        print(
            "This is not a code for a weather station: those start with "
            f"{PURPOSE_CODE}. The code was not used. Ask for one made for weather "
            "station readings.",
            file=sys.stderr,
        )
        return 1
    try:
        device, label = client.pair(code, args.station_id, old)
    except Refusal as error:
        print(f"Pairing failed (status {error.status}).", file=sys.stderr)
        if words := PAIR_WORDS.get(error.status):
            print(words, file=sys.stderr)
        return 1
    if old and (old.organisation_id, old.binding_id) != (
        device.organisation_id,
        device.binding_id,
    ):
        print("Replacement must match the paired station.", file=sys.stderr)
        return 1
    token = device.device_token
    prefix = token[4:12]
    if not token.startswith("bdt_") or len(token) < 4 + 32 or code in prefix:
        print("Pairing failed: unexpected token form.", file=sys.stderr)
        return 1
    _save(args.state_file, device)
    print(
        f"{label} station={device.binding_id} expires={device.expires_at} "
        f"prefix={prefix}"
    )
    return 0


def _push(
    args: argparse.Namespace, device: Device, clock: Clock, jitter: Callable[[], float]
) -> int:
    if device.stopped:
        print("Stopped. Pair again with --replace.", file=sys.stderr)
        return 3
    station_id = device.archive_station_id
    if station_id is None:
        print(
            "Pair again with --replace to set the archive station ID.", file=sys.stderr
        )
        return 1
    client = Client(device.url, args.allow_local_http)
    since = datetime.fromisoformat(args.since) if args.since else None
    upload_error: Refusal | None = None
    heartbeat_error: Refusal | None = None
    with args.store.open("rb") as archive:
        fcntl.flock(archive, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with closing(sqlite3.connect(args.store)) as db:
            first, last = db.execute(
                "SELECT (SELECT min(station_id) FROM observations),"
                " (SELECT max(station_id) FROM observations)"
            ).fetchone()
            if first is not None and (first != station_id or last != station_id):
                print("The archive does not match the paired station.", file=sys.stderr)
                return 1
            if not match_destination(db, device):
                print(
                    "Use the original pairing or follow the archive move instructions.",
                    file=sys.stderr,
                )
                return 1
            seconds = clock().timestamp()
            retry_at = device.retry_at
            upload_wait = device.upload_limited and (
                seconds < retry_at <= seconds + MAX_UPLOAD_DELAY
            )
            if device.upload_limited:
                retry_at = device.heartbeat_retry_at
            if seconds < retry_at <= seconds + MAX_BACKOFF:
                print("Waiting for retry.")
                return 0
            queue = Queue(db, since, station_id)
            if not upload_wait:
                try:
                    queue.drain(client, device, clock())
                except Refusal as error:
                    upload_error = error
            if queue.refused:
                print(f"refused={queue.refused}, kept with the reason for each")
            if upload_error is None or upload_error.status != 401:
                count, oldest = queue.pending()
                print(f"pending={count}")
                omit_oldest = queue.too_early(oldest, clock())
                try:
                    client.heartbeat(device, count, oldest, omit_oldest=omit_oldest)
                except Refusal as error:
                    heartbeat_error = error
    failures = [error for error in (upload_error, heartbeat_error) if error is not None]
    if any(error.status == 401 for error in failures):
        print("Stopped (401). Pair again with --replace.", file=sys.stderr)
        device.stopped = True
        try:
            _save(args.state_file, device)
        except OSError:
            print("Could not save the stopped state.", file=sys.stderr)
        return 3
    if failures:
        now = clock()
        if queue.accepted or queue.refused:
            # The line works: a long backlog must not wait longer each time.
            device.failures = 0
        backoff = min(
            MAX_BACKOFF, 30 * 2 ** min(device.failures, 7) * (1 + jitter() / 4)
        )
        device.failures += 1
        if upload_error is not None and upload_error.status == 429:
            delay = max(backoff, upload_error.delay(now, MAX_UPLOAD_DELAY))
            device.retry_at = now.timestamp() + delay
            device.upload_limited = upload_wait = True
        if upload_wait:
            device.heartbeat_retry_at = (
                now.timestamp() + max(backoff, heartbeat_error.delay(now))
                if heartbeat_error is not None
                else 0
            )
        else:
            delay = max(backoff, *(error.delay(now) for error in failures))
            device.retry_at = now.timestamp() + delay
            device.upload_limited = False
            device.heartbeat_retry_at = 0
        _save(args.state_file, device)
        # Readings go when both waits are over; the sign of life has only its own.
        next_try = datetime.fromtimestamp(
            max(device.retry_at, device.heartbeat_retry_at)
            if upload_error or not upload_wait
            else device.heartbeat_retry_at,
            UTC,
        )
        print(
            f"Retry scheduled (status {failures[0].status}). "
            f"Next try after {next_try:%Y-%m-%d %H:%M:%S} UTC.",
            file=sys.stderr,
        )
        if words := PUSH_WORDS.get(failures[0].status):
            print(f"{words} Readings are kept.", file=sys.stderr)
        return 1
    if upload_wait:
        if device.heartbeat_retry_at:
            device.heartbeat_retry_at = 0
            device.failures = 0
            _save(args.state_file, device)
    elif device.failures:
        device.failures = 0
        device.retry_at = 0
        device.upload_limited = False
        device.heartbeat_retry_at = 0
        _save(args.state_file, device)
    return 0


def _station_command(
    args: argparse.Namespace, clock: Clock, jitter: Callable[[], float]
) -> int:
    path: Path = args.state_file
    try:
        # Lock a stable neighbour because the state inode changes on each save.
        with path.with_name(path.name + ".lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            device = _load(path)
            if args.command == "pair":
                return _pair(args, device)
            if device is None:
                print("Pair the station first.", file=sys.stderr)
                return 1
            return _push(args, device, clock, jitter)
    except BlockingIOError:
        if args.command == "push":
            return 0
        print("A push is running. Try again in a moment.", file=sys.stderr)
    except PermissionError:
        print("Check file ownership and state permissions (0600).", file=sys.stderr)
    except (OSError, sqlite3.Error) as error:
        # The class only: a message could carry a path or a value.
        print(
            f"Could not use the archive or state file ({type(error).__name__}).",
            file=sys.stderr,
        )
    except (
        EOFError,
        getpass.GetPassWarning,
        ValueError,
        TypeError,
        KeyError,
        RecursionError,
        OverflowError,
    ):
        print(
            "Check station pairing, HTTPS URL, archive and timestamp.", file=sys.stderr
        )
    return 1


def main(
    argv: Sequence[str] | None = None,
    *,
    clock: Clock = utc_now,
    jitter: Callable[[], float] = random.random,
) -> int:
    parser = build_parser()
    args = sys.argv[1:] if argv is None else argv
    if args and args[0] in ("pair", "push"):
        arguments, extra = parser.parse_known_args(args)
        if extra:
            parser.error("unexpected argument for station delivery")
    else:
        arguments = parser.parse_args(args)
    command = cast(str, arguments.command)
    if command in ("pair", "push"):
        return _station_command(arguments, clock, jitter)
    if command == "replay":
        collected_at = datetime.fromisoformat(cast(str, arguments.collected_at))
        if collected_at.utcoffset() is None:
            raise ValueError("--collected-at must include a timezone")
        archive_path = Path(cast(str, arguments.store))
        if not archive_path.is_file():
            raise FileNotFoundError(f"archive does not exist: {archive_path}")
        with ObservationStore(archive_path) as store:
            archived = store.batch(cast(int, arguments.station_id), collected_at)
        _write_batch(
            archived,
            "surface",
            station_code=cast(str, arguments.station_code),
            output_dir=cast(str, arguments.output_dir),
        )
        return 0

    station_name = cast(str, arguments.station_name)
    station_id = cast(int, arguments.station_id)

    if command == "fixture":
        path = Path(cast(str, arguments.path))
        collector = Collector(
            transport=FixtureTransport(path.read_bytes()),
            station_name=station_name,
            station_id=station_id,
            attempts=1,
        )
    else:
        settings = SerialSettings(
            port=cast(str, arguments.port),
            baudrate=cast(int, arguments.baudrate),
            timeout=cast(float, arguments.timeout),
            max_bytes=cast(int, arguments.max_bytes),
        )
        collector = Collector(
            transport=SerialTransport(settings),
            station_name=station_name,
            station_id=station_id,
            attempts=cast(int, arguments.attempts),
        )

    batch = collector.collect_once()
    archive = cast("str | None", arguments.store)
    if archive is not None:
        with ObservationStore(archive) as store:
            store.save(batch)
            batch = store.batch(batch.station_id, batch.collected_at)

    _write_batch(
        batch,
        cast(str, arguments.format),
        station_code=cast(str, arguments.station_code),
        output_dir=cast("str | None", arguments.output_dir),
    )
    return 0
