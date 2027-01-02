"""The JSON log line is a contract: dashboards and Sentry Logs read these keys (#2627).

Pinned against python-json-logger's output before it was replaced by the small
formatter in ``src/logging_config.py``; the same assertions passed on both.
"""

import asyncio
import datetime
import decimal
import enum
import json
import logging
import re
import sys
import uuid
from dataclasses import dataclass

import pytest

from src.logging_config import _ContextJsonFormatter, configure_logging
from src.nhc.worker import NhcWorkerSettings
from src.request_context import RequestIdFilter, bind_job_context
from src.worker.main import WorkerSettings

ASCTIME = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}")


class Colour(enum.Enum):
    RED = "red"


@dataclass
class Point:
    x: int


def _line(
    msg: object = "hello",
    args: tuple[object, ...] = (),
    *,
    extra: dict[str, object] | None = None,
    exc_info: object = None,
    stack_info: str | None = None,
) -> dict[str, object]:
    formatter = _ContextJsonFormatter(
        fmt="%(asctime)s %(levelname)s %(name)s %(message)s",
        datefmt="%Y-%m-%dT%H:%M:%S",
    )
    record = logging.LogRecord(
        "src.test", logging.WARNING, __file__, 1, msg, args or None, exc_info
    )
    record.stack_info = stack_info
    for key, value in (extra or {}).items():
        setattr(record, key, value)
    return json.loads(formatter.format(record))


def test_the_base_keys_and_their_order() -> None:
    line = _line("hi %s", ("there",))
    assert list(line) == ["asctime", "levelname", "name", "message"]
    assert ASCTIME.fullmatch(str(line["asctime"]))
    assert line["levelname"] == "WARNING"
    assert line["name"] == "src.test"
    assert line["message"] == "hi there"


def test_extra_fields_follow_the_message() -> None:
    line = _line(extra={"feed_id": "f1", "error_type": "ValueError"})
    assert list(line) == [
        "asctime",
        "levelname",
        "name",
        "message",
        "feed_id",
        "error_type",
    ]


def test_context_ids_are_kept_when_set_and_dropped_when_dashes() -> None:
    kept = _line(extra={"request_id": "req-1", "organisation_id": "org-1"})
    assert kept["request_id"] == "req-1"
    assert kept["organisation_id"] == "org-1"
    # The request filter sets "-" outside a request: the old formatter left that
    # stored value in place, so it still shows.
    dashes = _line(extra={"request_id": "-", "organisation_id": "-"})
    assert dashes["request_id"] == "-"
    assert dashes["organisation_id"] == "-"


def test_value_shapes() -> None:
    line = _line(
        extra={
            "u": uuid.UUID(int=1),
            "at": datetime.datetime(2026, 1, 1, 9, 30, tzinfo=datetime.UTC),
            "day": datetime.date(2026, 1, 1),
            "clock": datetime.time(9, 30),
            "dec": decimal.Decimal("1.5"),
            "colour": Colour.RED,
            "colours": Colour,
            "items": {1, 2},
            "kind": object,
            "nothing": None,
            "raw": b"\xfb\xff",
            "pair": (1, 2),
            "point": Point(3),
            "err": ValueError("bad"),
        }
    )
    assert line["u"] == "00000000-0000-0000-0000-000000000001"
    assert line["at"] == "2026-01-01T09:30:00+00:00"
    assert line["day"] == "2026-01-01"
    assert line["clock"] == "09:30:00"
    assert line["dec"] == "1.5"
    assert line["colour"] == "red"
    assert line["colours"] == ["red"]
    assert line["items"] == "{1, 2}"
    assert line["kind"] == "object"
    assert line["nothing"] is None
    assert line["raw"] == "-_8="
    assert line["pair"] == [1, 2]
    assert line["point"] == {"x": 3}
    assert line["err"] == "ValueError: bad"


def test_an_unprintable_value_does_not_break_the_line() -> None:
    class Broken:
        def __str__(self) -> str:
            raise RuntimeError("no")

        def __repr__(self) -> str:
            raise RuntimeError("no")

    assert _line(extra={"x": Broken()})["x"] == "__could_not_encode__"


def test_exception_and_stack_text() -> None:
    try:
        raise ZeroDivisionError("boom")
    except ZeroDivisionError:
        line = _line("failed", exc_info=sys.exc_info())
    assert list(line)[-1] == "exc_info"
    assert str(line["exc_info"]).startswith("Traceback (most recent call last):")
    assert str(line["exc_info"]).endswith("ZeroDivisionError: boom")
    assert _line(stack_info="Stack (most recent call last):\n  x")["stack_info"] == (
        "Stack (most recent call last):\n  x"
    )


def test_a_dict_message_is_merged_into_the_line() -> None:
    line = _line({"a": 1})
    assert line["message"] == ""
    assert line["a"] == 1


def test_non_ascii_is_escaped() -> None:
    assert "\\u00e9" in json.dumps(_line("café"), ensure_ascii=True)
    formatter = _ContextJsonFormatter(fmt="%(message)s")
    record = logging.LogRecord("n", logging.INFO, "p", 1, "café", None, None)
    assert "\\u00e9" in formatter.format(record)


def test_sensitive_fields_are_never_written() -> None:
    line = _line(
        extra={
            "password": "hunter2",
            "reset_token": "abc123",
            "Authorization": "Bearer abc",
            "user_email": "a@b.example",
            "otp": 123456,
            "detail": {"payload": "typed text", "count": 2},
            "booking_tokens": 3,
            "reset_code": 998877,
            "gate_pin": 4321,
            "mapping": "kept",
            "footprint": 3,
            "verification_code": "123",
            "error_code": "E1",
            "passphrase": "abc",
            "status_code": 404,
            "credentials": "abc",
            "api-key": "abc",
            "totp_code": 123456,
            "otps": "123456",
            "otpcode": 123456,
            "private-key": "abc",
            "sign-in-code": 123456,
            "items": [{"token": "abc"}],
            "error_type": "ValueError",
        }
    )
    for key in ("password", "reset_token", "Authorization", "user_email", "otp"):
        assert line[key] == "[redacted]", key
    assert line["detail"] == {"payload": "[redacted]", "count": 2}
    assert line["booking_tokens"] == 3
    assert line["error_type"] == "ValueError"
    assert (line["footprint"], line["error_code"]) == (3, "E1")
    for key in (
        "reset_code",
        "verification_code",
        "passphrase",
        "gate_pin",
        "credentials",
        "api-key",
        "totp_code",
        "otps",
        "otpcode",
        "private-key",
        "sign-in-code",
    ):
        assert line[key] == "[redacted]", key
    assert (line["mapping"], line["status_code"]) == ("kept", 404)
    assert line["items"] == [{"token": "[redacted]"}]


def test_a_field_that_contains_itself_still_writes_a_line() -> None:
    loop: dict[str, object] = {}
    loop["again"] = loop
    assert "[too deep]" in json.dumps(_line(extra={"detail": loop}))


def test_lines_name_the_process_and_the_build(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    root = logging.getLogger()
    before = (root.handlers[:], root.level)
    monkeypatch.setenv("SENTRY_RELEASE", "abc123")
    monkeypatch.setenv("LOG_FORMAT", "json")
    try:
        configure_logging(service="worker")
        logging.getLogger("src.test").warning("hello")
        line = json.loads(capsys.readouterr().err.strip().splitlines()[-1])
    finally:
        root.handlers[:], root.level = before
    assert (line["service"], line["release"]) == ("worker", "abc123")


async def test_each_job_run_gets_its_own_id_and_a_cron_job_its_name() -> None:
    async def run(job_id: str) -> logging.LogRecord:
        await bind_job_context({"job_id": job_id})
        record = logging.LogRecord("src.test", 20, __file__, 1, "x", None, None)
        RequestIdFilter().filter(record)
        return record

    cron, queued = await asyncio.gather(
        asyncio.create_task(run("cron:drain_outbox:1790000000000")),
        asyncio.create_task(run("0123456789abcdef0123456789abcdef")),
    )
    assert cron.job == "drain_outbox"
    assert cron.request_id != "-"
    assert ":" not in cron.request_id
    assert queued.request_id == "0123456789abcdef0123456789abcdef"
    assert not hasattr(queued, "job")


def test_both_workers_give_each_job_run_an_id() -> None:
    assert WorkerSettings.on_job_start is bind_job_context
    assert NhcWorkerSettings.on_job_start is bind_job_context


async def test_a_job_registered_by_path_is_named_by_its_function() -> None:
    async def run() -> logging.LogRecord:
        await bind_job_context({"job_id": "cron:src.nhc.worker.drain_requests:1"})
        record = logging.LogRecord("src.test", 20, __file__, 1, "x", None, None)
        RequestIdFilter().filter(record)
        return record

    assert (await asyncio.create_task(run())).job == "drain_requests"
