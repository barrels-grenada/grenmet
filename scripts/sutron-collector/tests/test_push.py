import errno
import json
import os
import socket
import sqlite3
import stat
import subprocess
import sys
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Thread
from typing import Any

import pytest

from sutron_collector.cli import main
from sutron_collector.models import CollectedBatch
from sutron_collector.parser import parse_response
from sutron_collector.push_queue import Queue, Reading
from sutron_collector.store import ObservationStore

CODE = "bpcs_test_only"
TOKEN = "bdt_1234abcd_" + "t" * 43
NEW_TOKEN = "bdt_abcd1234_" + "n" * 43
START = datetime(2026, 1, 1, tzinfo=UTC)
PAIR = "/api/v1/organisations/public/push-agents/pairings"
BEAT = "/api/v1/organisations/public/push-agents/heartbeats"
READINGS = "/api/v1/eregister/public/station-readings/station-1"
type Body = dict[str, Any]


class Station:
    def __init__(self, directory: Path) -> None:
        self.archive = directory / "archive.db"
        self.state = directory / "device.json"
        self.now = START + timedelta(days=1)
        self.server_now: datetime | None = None
        self.url = ""
        self.pairing: Body = {
            "purpose": "station_readings",
            "binding_id": "station-1",
            "label": "Test collector",
            "organisation_id": "test",
            "device_id": "device",
            "device_token": TOKEN,
            "expires_at": "2027-01-01T00:00:00Z",
            "heartbeat_interval_seconds": 300,
        }
        self.calls: list[tuple[str, str | None, Body]] = []
        self.user_agents: list[str | None] = []
        self.uploads: list[bytes] = []
        self.beats: list[Body] = []
        self.saved: set[tuple[str, str]] = set()
        self.headers: dict[str, str] = {}
        self.beat_headers: dict[str, str] | None = None
        self.status = 200
        self.beat_status = 200
        self.lose_reply = False
        self.on_upload: Callable[[list[Body]], None] = lambda _: None
        self.receipt: Body = {}

    def respond(self, path: str, body: Body, data: bytes) -> tuple[int, Body]:
        if path == PAIR:
            return self.status, self.pairing
        if path == BEAT:
            self.beats.append(body)
            if body["pending_count"] > 1_000_000:
                return 422, {}
            oldest = body.get("oldest_pending_at")
            if oldest and not (
                datetime(2000, 1, 1, tzinfo=UTC)
                <= datetime.fromisoformat(oldest)
                <= (self.server_now or self.now) + timedelta(minutes=10)
            ):
                return 422, {}
            return self.beat_status, {}
        assert path == READINGS
        self.uploads.append(data)
        rows = body["readings"]
        self.on_upload(rows)
        if self.status != 200:
            return self.status, {"detail": CODE + TOKEN}
        if self.server_now is not None:
            errors = [
                {
                    "type": "reading_too_early",
                    "loc": ["readings", index, "observed_at"],
                    "msg": CODE + TOKEN,
                }
                for index, row in enumerate(rows)
                if datetime.fromisoformat(row["observed_at"])
                > self.server_now + timedelta(minutes=10)
            ]
            if errors:
                return 422, {"errors": errors}
        before = len(self.saved)
        self.saved.update((row["observed_at"], row["tag"]) for row in rows)
        stored = len(self.saved) - before
        return 200, {
            "received_at": (self.server_now or self.now).isoformat(),
            "stored": stored,
            "duplicates": len(rows) - stored,
            "conflicts": 0,
            **self.receipt,
        }

    def pair(self, *args: str) -> int:
        return main(
            [
                "pair",
                "--api-url",
                self.url,
                "--station-id",
                "1",
                "--state-file",
                str(self.state),
                "--allow-local-http",
                *args,
            ]
        )

    def push(self, *args: str) -> int:
        return main(
            [
                "push",
                "--state-file",
                str(self.state),
                "--store",
                str(self.archive),
                "--allow-local-http",
                *args,
            ],
            clock=lambda: self.now,
            jitter=lambda: 0.5,
        )

    def poll(self, minute: int, text: str = "AT  +001.20 G OK") -> None:
        at = START + timedelta(minutes=minute)
        with ObservationStore(self.archive) as store:
            store.save(CollectedBatch("test", 1, at, parse_response(text)))


@contextmanager
def serving(station: Station) -> Iterator[None]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            pass

        def do_POST(self) -> None:
            data = self.rfile.read(int(self.headers["Content-Length"]))
            body = json.loads(data)
            station.calls.append((self.path, self.headers.get("Authorization"), body))
            station.user_agents.append(self.headers.get("User-Agent"))
            status, reply = station.respond(self.path, body, data)
            headers = station.headers
            if self.path != READINGS and station.beat_headers is not None:
                headers = station.beat_headers
            if self.path == READINGS and station.lose_reply:
                return
            try:
                self.send_response(status)
                for name, value in headers.items():
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(json.dumps(reply).encode())
            except ConnectionError:
                # The interrupted-process test closes its socket mid-request.
                return

        def do_GET(self) -> None:
            station.calls.append((self.path, self.headers.get("Authorization"), {}))
            self.send_error(405)

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        station.url = f"http://127.0.0.1:{server.server_port}/api/v1"
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield
        finally:
            server.shutdown()
            thread.join()


@pytest.fixture
def station(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Station]:
    monkeypatch.setattr("getpass.getpass", lambda prompt: CODE)
    device = Station(tmp_path)
    with serving(device):
        yield device


def test_pair_saves_privately_and_prints_only_prefix(
    station: Station,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    replace = os.replace
    modes: list[int] = []

    def inspect(source: str, target: Path) -> None:
        assert Path(source).parent == station.state.parent
        modes.append(stat.S_IMODE(Path(source).stat().st_mode))
        replace(source, target)

    monkeypatch.setattr(os, "replace", inspect)
    assert station.pair() == 0
    assert modes == [0o600]
    assert stat.S_IMODE(station.state.stat().st_mode) == 0o600
    assert CODE not in station.state.read_text()
    assert TOKEN in station.state.read_text()
    assert json.loads(station.state.read_text())["archive_station_id"] == 1
    [(path, auth, body)] = station.calls
    assert (path, auth) == (PAIR, None)
    assert body == {
        "code": CODE,
        "agent_version": "0.2.0",
        "purpose": "station_readings",
    }
    output = capsys.readouterr().out
    for field in ("Test collector", "station-1", "2027-01-01", "1234abcd"):
        assert field in output
    assert CODE not in output and TOKEN not in output
    assert station.pair() != 0
    assert len(station.calls) == 1


@pytest.mark.parametrize(
    "invalid", [{"binding_id": None}, {"purpose": "terminal_punches"}]
)
def test_wrong_pairing_cannot_replace_a_working_device(
    station: Station, invalid: Body
) -> None:
    assert station.pair() == 0
    original = station.state.read_bytes()
    station.pairing.update(invalid)
    assert station.pair("--replace") != 0
    assert station.state.read_bytes() == original


def test_readable_state_is_refused_even_for_replacement(station: Station) -> None:
    assert station.pair() == 0
    station.state.chmod(0o640)
    station.poll(0)
    assert station.push() != 0
    assert station.pair("--replace") != 0
    assert len(station.calls) == 1


def test_pair_requires_the_archive_station_id(station: Station) -> None:
    with pytest.raises(SystemExit):
        main(
            [
                "pair",
                "--api-url",
                station.url,
                "--state-file",
                str(station.state),
                "--allow-local-http",
            ]
        )
    assert not station.calls


def test_state_without_archive_station_id_requires_pairing_again(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0)
    assert station.pair() == 0
    state = json.loads(station.state.read_text())
    state.pop("archive_station_id", None)
    station.state.write_text(json.dumps(state))
    assert station.push() == 1
    assert "pair again" in capsys.readouterr().err.lower()
    assert len(station.calls) == 1
    assert station.pair("--replace") == station.push() == 0


def test_http_needs_both_loopback_and_explicit_opt_in(station: Station) -> None:
    args = ["pair", "--station-id", "1", "--state-file", str(station.state)]
    assert main([*args, "--api-url", station.url]) != 0
    station.url = station.url.replace("127.0.0.1", "127.0.0.2")
    assert station.pair() != 0
    assert not station.calls


def test_144_offline_polls_in_old_archive_arrive_oldest_first(station: Station) -> None:
    for minute in reversed(range(0, 1440, 10)):
        station.poll(minute)
    with closing(sqlite3.connect(station.archive)) as db:
        tables = db.execute("SELECT name FROM sqlite_master WHERE type='table'")
        assert tables.fetchall() == [("observations",)]
    assert station.pair() == station.push() == 0
    rows = [r for data in station.uploads for r in json.loads(data)["readings"]]
    assert [r["observed_at"] for r in rows] == [
        (START + timedelta(minutes=m)).isoformat() for m in range(0, 1440, 10)
    ]
    assert rows[0] == {
        "observed_at": START.isoformat(),
        "tag": "AT",
        "value": "+001.20",
        "status": ["G", "OK"],
        "raw": "AT  +001.20 G OK",
    }
    assert station.push() == 0
    assert [p for p, _, _ in station.calls] == [PAIR, READINGS, BEAT, BEAT]
    assert all(auth == f"Bearer {TOKEN}" for _, auth, _ in station.calls[1:])
    assert (
        station.beats
        == [{"agent_version": "0.2.0", "pending_count": 0, "oldest_pending_at": None}]
        * 2
    )


def test_station_requests_send_the_versioned_user_agent(station: Station) -> None:
    station.poll(0)
    assert station.pair() == station.push() == 0
    assert station.user_agents == ["barrels-station-sender/0.2.0"] * 3


@pytest.mark.parametrize(
    ("field", "value"),
    [("url", None), ("organisation_id", "org_other"), ("binding_id", "station-2")],
)
def test_receipts_require_the_same_destination(
    station: Station, field: str, value: str | None, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0)
    assert station.pair() == station.push() == 0
    capsys.readouterr()
    calls = station.calls.copy()
    state = json.loads(station.state.read_text())
    state[field] = (
        value if value is not None else station.url.replace("127.0.0.1", "localhost")
    )
    station.state.write_text(json.dumps(state))
    assert station.push() == 1
    assert station.calls == calls
    output = capsys.readouterr()
    assert not output.out
    assert output.err.count("\n") == 1 and "original pairing" in output.err


def test_a_code_without_a_station_is_not_sent_to_the_server(
    station: Station,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for code in ("bpc_for_a_terminal", ""):
        monkeypatch.setattr("getpass.getpass", lambda prompt, code=code: code)
        assert station.pair() == 1
        output = capsys.readouterr()
        assert "not used" in output.err and "bpcs_" in output.err
        assert "for_a_terminal" not in output.out + output.err
    assert not station.calls and not station.state.exists()


def test_a_replacement_names_the_station_that_its_code_must_be_for(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    assert station.pair() == 0
    station.status = 412
    assert station.pair("--replace") == 1
    needs = station.calls[-1][2]
    assert (needs["organisation_id"], needs["binding_id"]) == ("test", "station-1")
    assert "another station. It was not used" in capsys.readouterr().err


@pytest.mark.parametrize("label", ["Hall\n1", "Hall\u00a01", None, f"for {CODE}"])
def test_an_odd_label_does_not_lose_the_pairing(
    station: Station, label: str | None, capsys: pytest.CaptureFixture[str]
) -> None:
    station.pairing["label"] = label
    assert station.pair() == 0
    assert TOKEN in station.state.read_text()
    output = capsys.readouterr().out
    assert "label not shown" in output and CODE not in output


@pytest.mark.parametrize("status, words", [(403, "out of use"), (404, "switched off")])
def test_a_refused_push_says_what_it_can_mean(
    station: Station, status: int, words: str, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0)
    assert station.pair() == 0
    station.status = station.beat_status = status
    assert station.push() == 1
    error = capsys.readouterr().err
    assert words in error and "Readings are kept" in error and "Ask the" in error
    station.status = 404
    assert station.pair("--replace") == 1
    assert "switched off" in capsys.readouterr().err


@pytest.mark.parametrize(
    "time",
    ["", "5", "damaged", "2026-01-01", "2026-13-01T00:00:00+00:00"]
    + ["2026-01-01T00:00:00", "20260101T000000+00:00"],
)
@pytest.mark.parametrize("since", [(), ("--since", "2026-01-01T00:01:00Z")])
@pytest.mark.parametrize("good", [False, True])
def test_a_damaged_time_is_reported_once_and_the_station_stays_in_contact(
    station: Station,
    time: str,
    good: bool,
    since: tuple[str, ...],
    capsys: pytest.CaptureFixture[str],
) -> None:
    station.poll(0)
    with closing(sqlite3.connect(station.archive)) as db, db:
        db.execute("UPDATE observations SET observed_at = ?", (time,))
    if good:
        station.poll(1)
    assert station.pair() == station.push(*since) == 0
    output = capsys.readouterr()
    assert f"set aside AT {time!r} (damaged time)" in output.err
    assert ("excluded=0" in output.out) == bool(since)
    assert station.beats[-1]["pending_count"] == 0
    assert len(station.saved) == good
    assert station.push() == 0
    assert "damaged" not in capsys.readouterr().err
    assert len(station.beats) == 2
    with closing(sqlite3.connect(station.archive)) as db:
        kept = db.execute("SELECT count(*) FROM observations").fetchone()
    assert kept == (1 + good,)


def test_replacement_refuses_another_archive_station_id_unless_told(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    assert station.pair() == 0
    state = station.state.read_bytes()
    assert station.pair("--replace", "--station-id", "11") == 1
    error = capsys.readouterr().err
    assert "ID 1, not 11" in error and "not used" in error
    assert len(station.calls) == 1 and station.state.read_bytes() == state
    again = ("--replace", "--station-id", "11", "--change-station-id")
    assert station.pair(*again) == 0
    assert json.loads(station.state.read_text())["archive_station_id"] == 11


def test_a_wait_says_when_the_next_try_is(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0)
    assert station.pair() == 0
    station.status = 429
    station.headers = {"Retry-After": "7200"}
    assert station.push() == 1
    assert "Next try after 2026-01-02 02:00:00 UTC" in capsys.readouterr().err
    station.beat_status = 503
    station.headers = {"Retry-After": "600"}
    assert station.push() == 1
    assert "Next try after 2026-01-02 00:10:00 UTC" in capsys.readouterr().err


def test_the_next_try_is_after_both_waits(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0)
    assert station.pair() == 0
    station.status, station.headers = 429, {"Retry-After": "60"}
    station.beat_status, station.beat_headers = 503, {"Retry-After": "600"}
    assert station.push() == 1
    assert "Next try after 2026-01-02 00:10:00 UTC" in capsys.readouterr().err


def test_replacement_for_another_address_leaves_the_code_unused(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    assert station.pair() == 0
    state = station.state.read_bytes()
    station.url = station.url.replace("127.0.0.1", "localhost")
    assert station.pair("--replace") == 1
    assert "new state file" in capsys.readouterr().err
    assert len(station.calls) == 1
    assert station.state.read_bytes() == state


def test_replacement_accepts_the_same_address_written_differently(
    station: Station,
) -> None:
    station.poll(0)
    assert station.pair() == station.push() == 0
    station.url = station.url.replace("http://", "HTTP://") + "/"
    assert station.pair("--replace") == station.push() == 0
    assert len(station.uploads) == 1


@pytest.mark.parametrize("legacy", [False, True])
def test_rotation_keeps_receipts_and_records_the_destination(
    station: Station, legacy: bool
) -> None:
    station.poll(0)
    assert station.pair() == station.push() == 0
    if legacy:
        with closing(sqlite3.connect(station.archive)) as db:
            db.execute("DROP TABLE IF EXISTS push_destination")
    station.pairing["device_token"] = NEW_TOKEN
    assert station.pair("--replace") == station.push() == 0
    assert len(station.uploads) == 1
    assert station.calls[-1][:2] == (BEAT, f"Bearer {NEW_TOKEN}")
    with closing(sqlite3.connect(station.archive)) as db:
        destination = db.execute(
            "SELECT api_url, organisation_id, binding_id FROM push_destination"
        ).fetchone()
    assert destination == (station.url, "test", "station-1")


def test_lost_reply_replays_same_bytes_after_another_poll(station: Station) -> None:
    station.poll(0)
    station.poll(10)
    assert station.pair() == 0
    station.lose_reply = True
    assert station.push() == 1
    assert len(station.saved) == 2
    assert station.beats[-1]["pending_count"] == 2
    assert station.beats[-1]["oldest_pending_at"] == START.isoformat()
    station.poll(20)
    station.lose_reply = False
    station.now += timedelta(hours=1)
    assert station.push() == station.push() == 0
    assert station.uploads[0] == station.uploads[1]
    assert len(station.saved) == len(station.uploads) == 3
    assert station.beats[-1]["pending_count"] == 0


@pytest.mark.parametrize(
    "receipt", [{"stored": 0}, {"stored": True}, {"x": "!" * 70000}]
)
def test_invalid_receipt_keeps_batch_waiting(station: Station, receipt: Body) -> None:
    station.poll(0)
    assert station.pair() == 0
    station.receipt = receipt
    assert station.push() == 1
    assert station.beats[-1]["pending_count"] == 1


@pytest.mark.parametrize("heartbeat", [False, True])
def test_401_stops_even_a_fresh_process_until_repaired(
    station: Station, heartbeat: bool
) -> None:
    station.poll(0)
    assert station.pair() == 0
    if heartbeat:
        station.beat_status = 401
    else:
        station.status = 401
    assert station.push() == 3
    before = len(station.calls)
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "sutron_collector",
            "push",
            "--store",
            str(station.archive),
            "--state-file",
            str(station.state),
            "--allow-local-http",
        ],
        capture_output=True,
        check=False,
    )
    assert result.returncode == 3
    assert len(station.calls) == before
    station.status = station.beat_status = 200
    assert station.pair("--replace") == station.push() == 0
    assert len(station.saved) == 1


def test_401_reports_stop_before_trying_to_save_it(
    station: Station,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    station.poll(0)
    assert station.pair() == 0
    previous = station.state.read_bytes()
    station.status = 401

    def full(*, dir: Path) -> None:
        assert "Stopped (401)." in capsys.readouterr().err
        raise OSError(errno.ENOSPC, "No space left")

    monkeypatch.setattr("tempfile.mkstemp", full)
    assert station.push() == 3
    assert "Could not save" in capsys.readouterr().err
    assert station.state.read_bytes() == previous


@pytest.mark.parametrize("status", [403, 404, 408, 503])
def test_retry_after_survives_restart_and_is_capped_at_one_hour(
    station: Station, status: int
) -> None:
    station.poll(0)
    assert station.pair() == 0
    station.status = status
    station.headers = {"Retry-After": "7200"}
    assert station.push() == 1
    calls = len(station.calls)
    station.now += timedelta(seconds=3599)
    station.push()
    assert len(station.calls) == calls
    station.now += timedelta(seconds=1)
    retry_at = station.now + timedelta(minutes=5)
    station.headers = {"Retry-After": format_datetime(retry_at)}
    assert station.push() == 1
    station.now += timedelta(seconds=299)
    station.push()
    assert len(station.uploads) == 2
    station.status = 200
    station.now += timedelta(seconds=1)
    assert station.push() == 0
    assert len(station.saved) == 1


@pytest.mark.parametrize(
    "hours, capped, http_date", [(24, 24, False), (24, 24, True), (48, 26, False)]
)
def test_upload_retry_after_is_kept_across_runs(
    station: Station, hours: int, capped: int, http_date: bool
) -> None:
    station.poll(0)
    assert station.pair() == 0
    station.status = 429
    station.headers = {
        "Retry-After": (
            format_datetime(station.now + timedelta(hours=hours))
            if http_date
            else str(hours * 3600)
        )
    }
    assert station.push() == 1
    state = station.state.read_bytes()
    station.now += timedelta(hours=1)
    assert station.push() == 0
    assert station.calls[-1][0] == BEAT and len(station.beats) == 2
    assert station.beats[-1]["pending_count"] == 1
    station.now += timedelta(hours=capped - 1, seconds=-1)
    assert station.push() == 0
    assert len(station.beats) == 3 and len(station.uploads) == 1
    assert station.state.read_bytes() == state
    station.status = 200
    station.now += timedelta(seconds=1)
    assert station.push() == 0
    assert len(station.saved) == 1


def test_heartbeat_retry_keeps_the_upload_deadline(station: Station) -> None:
    station.poll(0)
    assert station.pair() == 0
    station.status = 429
    station.headers = {"Retry-After": "600"}
    assert station.push() == 1
    station.now += timedelta(minutes=1)
    station.beat_status = 503
    station.headers = {"Retry-After": "120"}
    assert station.push() == 1
    calls = len(station.calls)
    station.now += timedelta(minutes=1)
    assert station.push() == 0
    assert len(station.calls) == calls
    station.now += timedelta(minutes=1)
    station.beat_status = 200
    assert station.push() == 0
    assert json.loads(station.state.read_text())["failures"] == 0
    assert len(station.beats) == 3 and len(station.uploads) == 1
    station.now += timedelta(minutes=7)
    station.status = 200
    assert station.push() == 0
    assert len(station.saved) == 1


@pytest.mark.parametrize("status", [413, 422])
def test_only_the_bad_reading_in_500_is_set_aside_with_a_reason(
    station: Station, status: int, capsys: pytest.CaptureFixture[str]
) -> None:
    def reject_bad(rows: list[Body]) -> None:
        station.status = status if any(r["tag"] == "T123" for r in rows) else 200

    station.poll(0, "\n".join(f"T{i} 1 G" for i in range(500)))
    assert station.pair() == 0
    station.on_upload = reject_bad
    assert station.push() == 0
    assert len(json.loads(station.uploads[0])["readings"]) == 500
    assert len(station.saved) == 499
    assert station.beats[-1]["pending_count"] == 0
    assert len(station.uploads) <= 19
    output = capsys.readouterr()
    assert "T123" in output.err and str(status) in output.err
    before = len(station.uploads)
    assert station.push() == 0
    assert len(station.uploads) == before
    with ObservationStore(station.archive) as store:
        assert store.count() == 500
    with closing(sqlite3.connect(station.archive)) as db:
        aside = db.execute("SELECT tag, result FROM push_delivery WHERE result!='sent'")
        assert aside.fetchall() == [("T123", f"HTTP {status}")]


def test_redirect_cannot_send_the_token_to_another_host(station: Station) -> None:
    station.poll(0)
    assert station.pair() == 0
    target = Station(station.archive.parent)
    with serving(target):
        station.status = 307
        station.headers = {"Location": target.url.replace("127.0.0.1", "localhost")}
        assert station.push() == 1
        assert not target.calls
        assert station.beats[-1]["pending_count"] == 1


def test_poll_and_second_push_finish_during_an_upload(station: Station) -> None:
    started, release = Event(), Event()

    def hold(rows: list[Body]) -> None:
        started.set()
        release.wait()

    station.poll(0)
    assert station.pair() == 0
    station.on_upload = hold
    with ThreadPoolExecutor() as pool:
        first = pool.submit(station.push)
        # A push that ends early must fail the test, not leave it waiting.
        first.add_done_callback(lambda _: started.set())
        try:
            started.wait()
            assert not first.done()
            station.poll(10)
            assert station.push() == 0
            assert len(station.uploads) == 1
            assert not station.beats
        finally:
            release.set()
        assert first.result() == 0
    assert station.push() == 0
    assert len(station.saved) == 2


def test_secrets_never_reach_output_logs_or_archive(
    station: Station,
    capsys: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    station.poll(0)
    assert station.pair() == 0
    station.status = 503
    assert station.push() == 1
    station.url += f"?secret={CODE}"
    assert station.pair("--replace") != 0
    output = capsys.readouterr()
    for secret in (CODE, TOKEN):
        assert secret not in output.out + output.err + caplog.text
        for file in station.archive.parent.glob("archive.db*"):
            assert secret.encode() not in file.read_bytes()


def test_since_reports_exclusions_and_preserves_older_rows(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0)
    station.poll(10)
    assert station.pair() == 0
    assert station.push("--since", "2026-01-01T00:10:00Z") == 0
    assert "excluded=1" in capsys.readouterr().out
    assert (START.isoformat(), "AT") not in station.saved
    assert station.push() == 0
    assert len(station.saved) == 2


def test_batch_bytes_include_json_escaping_and_wrapper(station: Station) -> None:
    station.poll(0, "\n".join(f"T{i} 1 G " + '"' * 2000 for i in range(100)))
    assert station.pair() == station.push() == 0
    assert len(station.saved) == 100
    assert len(station.uploads) > 1
    assert all(len(data) <= 256 * 1024 for data in station.uploads)


def test_conflict_is_reported_and_not_resent(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.receipt = {"stored": 0, "conflicts": 1}
    station.poll(0)
    assert station.pair() == station.push() == station.push() == 0
    assert len(station.uploads) == 1
    output = capsys.readouterr().out
    assert "conflicts=1" in output and "AT" in output and START.isoformat() in output


def test_future_reading_reports_clock_and_keeps_its_time(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(1451)
    assert station.pair() == 0
    assert station.push() == 0
    assert "clock" in capsys.readouterr().err
    station.now += timedelta(minutes=11)
    assert station.push() == 0
    assert station.saved == {(station.now.isoformat(), "AT")}


def test_heartbeat_omits_a_future_oldest_time(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(1451)
    assert station.pair() == 0
    assert station.push() == 0
    assert "pending=1" in capsys.readouterr().out
    assert station.beats[-1]["pending_count"] == 1
    assert "oldest_pending_at" not in station.beats[-1]


def test_heartbeat_caps_the_pending_count(
    station: Station, monkeypatch: pytest.MonkeyPatch
) -> None:
    station.poll(0)
    assert station.pair() == 0
    monkeypatch.setattr(Queue, "pending", lambda self: (1_000_001, START.isoformat()))
    assert station.push() == 0
    assert station.beats[-1]["pending_count"] == 1_000_000


@pytest.mark.parametrize("minute, omitted", [(-1, True), (0, False)])
def test_heartbeat_respects_the_oldest_time_floor(
    station: Station, minute: int, omitted: bool
) -> None:
    floor = datetime(2000, 1, 1, tzinfo=UTC)
    station.poll(int((floor - START).total_seconds() // 60) + minute)
    assert station.pair() == station.push() == 0
    assert station.beats[-1]["pending_count"] == 1
    assert ("oldest_pending_at" not in station.beats[-1]) is omitted


def test_retry_waits_for_corrected_clock_while_new_readings_go_on(
    station: Station,
) -> None:
    station.poll(60)
    assert station.pair() == 0
    station.status = 503
    assert station.push() == 1
    station.now = START
    station.poll(0)
    station.status = 200
    assert station.push() == 0
    assert station.saved == {(START.isoformat(), "AT")}
    assert station.beats[-1]["pending_count"] == 1
    station.now += timedelta(minutes=50)
    assert station.push() == 0
    assert len(station.saved) == 2


def test_interrupted_request_is_replayed_before_new_polls(station: Station) -> None:
    # The separate process reads the real clock, so its readings must be recent.
    station.now = datetime.now(UTC).replace(microsecond=0)
    minute = int((station.now - START).total_seconds() // 60) - 20
    station.poll(minute)
    assert station.pair() == 0
    started, release = Event(), Event()

    def hold(rows: list[Body]) -> None:
        started.set()
        release.wait()

    station.on_upload = hold
    process = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "sutron_collector",
            "push",
            "--store",
            str(station.archive),
            "--state-file",
            str(station.state),
            "--allow-local-http",
        ]
    )

    # A process that dies before the upload must fail the test, not hang it.
    def release_the_wait_when_it_exits() -> None:
        process.wait()
        started.set()

    Thread(target=release_the_wait_when_it_exits, daemon=True).start()
    try:
        started.wait()
        assert process.poll() is None
    finally:
        process.terminate()
        process.wait()
        release.set()
    station.poll(minute + 10)
    assert station.push() == 0
    assert station.uploads[0] == station.uploads[1]
    assert len(station.saved) == 2


def test_failed_rename_preserves_the_working_pairing(
    station: Station, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert station.pair() == 0
    previous = station.state.read_bytes()

    def fail(source: str, target: Path) -> None:
        assert station.state.read_bytes() == previous
        raise OSError

    monkeypatch.setattr(os, "replace", fail)
    station.pairing["device_token"] = NEW_TOKEN
    assert station.pair("--replace") == 1
    assert station.state.read_bytes() == previous


@pytest.mark.parametrize("token", ["key_" + "t" * 43, "bdt_" + "t" * 31])
def test_unexpected_token_is_never_saved_or_printed(
    station: Station, token: str, capsys: pytest.CaptureFixture[str]
) -> None:
    station.pairing["device_token"] = token
    assert station.pair() == 1
    assert not station.state.exists()
    output = capsys.readouterr()
    assert not output.out and token not in output.err


def test_code_on_command_line_is_rejected_without_echo(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit):
        station.pair("--code", CODE)
    assert CODE not in capsys.readouterr().err
    assert not station.calls
    assert station.pair() == 0


def test_clock_ahead_of_server_is_reported_without_changing_the_reading(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0, "FIRST 1 G")
    station.poll(11)
    station.server_now = START
    assert station.pair() == station.push() == 0
    error = capsys.readouterr().err
    assert "clock" in error and "set aside" not in error
    assert CODE not in error and TOKEN not in error
    assert station.saved == {(START.isoformat(), "FIRST")}
    assert station.beats[-1]["pending_count"] == 1
    assert "oldest_pending_at" not in station.beats[-1]
    station.server_now += timedelta(minutes=1)
    assert station.push() == 0
    assert station.beats[-1]["pending_count"] == 0
    assert ((START + timedelta(minutes=11)).isoformat(), "AT") in station.saved


def test_backlog_larger_than_500_is_drained_in_order(station: Station) -> None:
    station.poll(10, "\n".join(f"T{i} 1 G" for i in range(500)))
    station.poll(0)
    assert station.pair() == station.push() == 0
    batches = [json.loads(data)["readings"] for data in station.uploads]
    assert [len(batch) for batch in batches] == [500, 1]
    assert batches[0][0]["observed_at"] == START.isoformat()
    assert len(station.saved) == 501


def test_repeated_failures_increase_the_saved_delay(station: Station) -> None:
    station.poll(0)
    assert station.pair() == 0
    station.status = 500
    assert station.push() == 1
    station.now += timedelta(seconds=40)
    assert station.push() == 1
    station.now += timedelta(seconds=40)
    station.push()
    assert len(station.uploads) == 2
    station.now += timedelta(seconds=40)
    station.push()
    assert len(station.uploads) == 3


def test_a_correction_during_upload_is_still_pending(station: Station) -> None:
    station.poll(0)
    assert station.pair() == 0
    station.on_upload = lambda rows: station.poll(0, "AT 2.3 G")
    assert station.push() == 0
    assert station.beats[-1]["pending_count"] == 1
    assert station.push() == 0
    assert json.loads(station.uploads[-1])["readings"][0]["value"] == "2.3"
    assert station.beats[-1]["pending_count"] == 0


@pytest.mark.parametrize("mixed", [False, True])
def test_archive_must_match_the_paired_station(station: Station, mixed: bool) -> None:
    if mixed:
        station.poll(0)
    with ObservationStore(station.archive) as store:
        store.save(CollectedBatch("other", 2, START, parse_response("AT 2 G")))
    assert station.pair() == 0
    assert station.push() == 1
    assert [path for path, _, _ in station.calls] == [PAIR]


@pytest.mark.parametrize("status", [401, 403, 404, 409, 410, 429])
def test_refused_pairing_keeps_old_state(station: Station, status: int) -> None:
    assert station.pair() == 0
    previous = station.state.read_bytes()
    station.status = status
    assert station.pair("--replace") == 1
    assert station.state.read_bytes() == previous


def test_connection_refused_keeps_readings_and_defers_the_next_call(
    station: Station, monkeypatch: pytest.MonkeyPatch
) -> None:
    station.poll(0)
    assert station.pair() == 0
    with monkeypatch.context() as patch:

        def refuse(*args: object, **kwargs: object) -> None:
            raise ConnectionRefusedError

        patch.setattr(socket, "create_connection", refuse)
        assert station.push() == 1
    station.push()
    assert len(station.calls) == 1
    station.now += timedelta(hours=1)
    assert station.push() == 0
    assert len(station.saved) == 1


def test_a_wrong_clock_at_a_failure_does_not_stall_later_runs(
    station: Station,
) -> None:
    station.poll(0)
    assert station.pair() == 0
    station.status = 503
    station.now += timedelta(days=1)
    assert station.push() == 1
    station.status = 200
    station.now -= timedelta(days=1)
    assert station.push() == 0
    assert len(station.saved) == 1


def refuse_bad_tags(station: Station, allowance: int = 0) -> Callable[[], None]:
    """422 for any batch with a BAD tag, and 429 past ``allowance`` calls a run."""
    calls = 0

    def answer(rows: list[Body]) -> None:
        nonlocal calls
        calls += 1
        if allowance and calls > allowance:
            station.status = 429
        else:
            bad = any(row["tag"].startswith("BAD") for row in rows)
            station.status = 422 if bad else 200

    def next_run() -> None:
        nonlocal calls
        calls = 0

    station.on_upload = answer
    return next_run


def test_many_refused_readings_in_front_do_not_stop_the_good_ones(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0, "\n".join(f"BAD{i} 1 G" for i in range(40)))
    station.poll(10, "GOOD1 1 G\nGOOD2 1 G")
    assert station.pair() == 0
    next_run = refuse_bad_tags(station, allowance=30)
    for _ in range(8):
        station.push()
        next_run()
        station.now += timedelta(hours=1)
    assert len(station.saved) == 2
    assert station.beats[-1]["pending_count"] == 0
    reported = capsys.readouterr().err
    assert all(reported.count(f"set aside BAD{i} ") == 1 for i in range(40))


def test_a_wholly_refused_batch_is_kept_with_reasons_and_newer_ones_go_on(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0, "\n".join(f"T{i} 1 G" for i in range(500)))
    assert station.pair() == 0
    station.status = 422
    assert station.push() == 0
    assert station.beats[-1]["pending_count"] == 0
    assert capsys.readouterr().err.count("set aside") == 500
    with closing(sqlite3.connect(station.archive)) as db:
        kept = db.execute("SELECT result, count(*) FROM push_delivery").fetchone()
        assert kept == ("HTTP 422", 500)
    calls = len(station.uploads)
    assert station.push() == 0
    assert len(station.uploads) == calls
    assert "set aside" not in capsys.readouterr().err
    station.status = 200
    station.poll(10)
    assert station.push() == 0
    assert len(station.saved) == 1


def test_upload_400_retries_the_batch(station: Station) -> None:
    station.poll(0, "AT 1 G\nRH 2 G")
    assert station.pair() == 0
    station.status = 400
    assert station.push() == 1
    assert len(station.uploads) == 1
    assert station.beats[-1]["pending_count"] == 2
    station.status = 200
    station.now += timedelta(minutes=1)
    assert station.push() == 0
    assert station.uploads[0] == station.uploads[1]
    assert len(station.saved) == 2


def test_refusals_mixed_with_good_readings_are_all_settled_in_one_run(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0, "\n".join(f"BAD{i} 1 G\nGOOD{i} 1 G" for i in range(12)))
    assert station.pair() == 0
    refuse_bad_tags(station)
    assert station.push() == 0
    assert len(station.saved) == 12
    assert station.beats[-1]["pending_count"] == 0
    output = capsys.readouterr()
    assert output.err.count("set aside") == 12
    assert "refused=12" in output.out


@pytest.mark.parametrize("status", [500, 503])
def test_a_server_that_is_down_keeps_every_reading(
    station: Station, status: int, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0, "\n".join(f"BAD{i} 1 G" for i in range(20)))
    assert station.pair() == 0
    station.status = status
    for _ in range(3):
        assert station.push() == 1
        station.now += timedelta(hours=1)
    assert station.beats[-1]["pending_count"] == 20
    assert "set aside" not in capsys.readouterr().err


def test_a_reading_too_large_to_send_is_set_aside_without_a_call(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0, "BIG 1 G " + "x" * (256 * 1024))
    assert station.pair() == station.push() == 0
    assert not station.uploads
    assert "set aside BIG" in capsys.readouterr().err


def test_progress_keeps_a_long_backlog_from_waiting_longer(
    station: Station,
) -> None:
    def limit_after_first(rows: list[Body]) -> None:
        station.status = 200 if len(rows) == 500 else 429

    station.poll(0, "\n".join(f"T{i} 1 G" for i in range(501)))
    assert station.pair() == 0
    state = json.loads(station.state.read_text())
    state["failures"] = 7
    station.state.write_text(json.dumps(state))
    station.on_upload = limit_after_first
    assert station.push() == 1
    assert json.loads(station.state.read_text())["failures"] == 1


def test_a_locked_archive_loses_nothing_and_shows_no_traceback(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0)
    assert station.pair() == station.push() == 0
    station.poll(10)
    with closing(sqlite3.connect(station.archive)) as writer:
        writer.execute("BEGIN IMMEDIATE")
        assert station.push() == 1
        writer.rollback()
    error = capsys.readouterr().err
    assert "OperationalError" in error and "Traceback" not in error
    assert TOKEN not in error
    assert station.push() == 0
    assert len(station.saved) == 2


def test_a_full_disk_after_the_answer_sends_the_same_again(
    station: Station, monkeypatch: pytest.MonkeyPatch
) -> None:
    record = Queue.record

    def full(queue: Queue, rows: list[Reading], result: str) -> None:
        if result == "sent":
            raise sqlite3.OperationalError("database or disk is full")
        record(queue, rows, result)

    station.poll(0)
    assert station.pair() == 0
    monkeypatch.setattr(Queue, "record", full)
    assert station.push() == 1
    monkeypatch.setattr(Queue, "record", record)
    assert station.push() == 0
    assert station.uploads[0] == station.uploads[1]
    assert len(station.saved) == 1


def test_readings_past_the_upload_age_do_not_hold_back_newer_ones(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    for minute in range(3):
        station.poll(minute)
    station.now += timedelta(days=91)
    station.poll(91 * 24 * 60)
    assert station.pair() == station.push() == 0
    assert len(station.uploads) == len(station.saved) == 1
    assert "not sent: 3" in capsys.readouterr().err
    assert station.beats[-1]["pending_count"] == 3
    assert station.push() == 0
    assert "not sent" not in capsys.readouterr().err
    assert station.beats[-1]["pending_count"] == 3
    # The clock was wrong and is put right: they are young again and go.
    station.now -= timedelta(days=91)
    assert station.push() == 0
    assert len(station.saved) == 4


def test_a_station_id_with_a_dot_pairs(station: Station) -> None:
    station.pairing["binding_id"] = "AWS.1"
    assert station.pair() == 0


def test_a_mistyped_address_shows_no_traceback(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.url = "https://bad host/api/v1"
    assert station.pair() == 1
    assert "Traceback" not in capsys.readouterr().err


def test_pairing_during_a_push_says_so(
    station: Station, capsys: pytest.CaptureFixture[str]
) -> None:
    station.poll(0)
    assert station.pair() == 0
    results: list[int] = []

    def pair_again(rows: list[Body]) -> None:
        results.append(station.pair("--replace"))

    station.on_upload = pair_again
    assert station.push() == 0
    assert results == [1]
    assert "A push is running" in capsys.readouterr().err
