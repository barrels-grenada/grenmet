"""Reads an uploaded sheet in a process of its own, with fixed limits.

A crafted file of a few KB can cost a parser gigabytes or minutes, and every limit in the
parser leaves another way. So the file is read where that cannot hurt the API: a child
with little memory and processor time, no settings and no secrets, one at a time for all
worker processes of the container. The API gets the finished rows back, or why there are
none. A child that ends in any other way read a file that is far from a month of hours.

``python -m src.eregister.sheet_process``: the file on stdin, JSON on stdout.
"""

import asyncio
import contextlib
import fcntl
import json
import os
import resource
import sys
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, Final

from . import sheet_file
from .sheet_rows import Cl1FormatError

MEMORY_BYTES: Final = 300 * 1024 * 1024
CPU_SECONDS: Final = 10
#: From the start of the child to its answer.
TIMEOUT_SECONDS: Final = 20.0
#: How long an upload waits while another one is read. A waiting request keeps its
#: database connection, so only one waits per worker process; the next is refused.
WAIT_SECONDS: Final = 20.0
MAX_ANSWER_BYTES: Final = 8 * 1024 * 1024

_CODE = Path(__file__)
# This file itself: it is there and readable in every image, and never written.
_LOCK_FILE = _CODE
_POLL_SECONDS = 0.1
_waiting: set[int] = set()  # the lock handle of the upload that waits


class SheetReaderBusyError(Exception):
    """Another file is being read, and this one cannot wait, or not any longer."""


@contextlib.asynccontextmanager
async def _one_at_a_time() -> AsyncIterator[None]:
    """A lock for the whole container; the kernel drops it when its holder is gone."""
    handle = os.open(_LOCK_FILE, os.O_RDONLY | os.O_CLOEXEC)
    try:
        until = time.monotonic() + WAIT_SECONDS
        while True:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= until or _waiting - {handle}:
                    raise SheetReaderBusyError from None
            _waiting.add(handle)
            await asyncio.sleep(_POLL_SECONDS)
        _waiting.discard(handle)
        yield
    finally:
        _waiting.discard(handle)
        os.close(handle)


async def _exchange(process: asyncio.subprocess.Process, content: bytes) -> bytes:
    if process.stdin is None or process.stdout is None:
        raise RuntimeError("The sheet reader has no pipes")
    # A child that ended before it read everything says so by its exit code.
    with contextlib.suppress(BrokenPipeError, ConnectionResetError):
        process.stdin.write(content)
        await process.stdin.drain()
    process.stdin.close()
    answer = bytearray()
    while chunk := await process.stdout.read(64 * 1024):
        answer += chunk
        if len(answer) > MAX_ANSWER_BYTES:
            raise Cl1FormatError(sheet_file.TOO_LARGE)
    await process.wait()
    return bytes(answer)


async def read(content: bytes) -> sheet_file.Rows:
    """The rows of an uploaded file, like ``sheet_file.read``.

    Raises ``Cl1FormatError`` for a file that cannot be used, or that takes more than the
    limits allow, and ``SheetReaderBusyError``.
    """
    if len(content) > sheet_file.MAX_FILE_BYTES:
        raise Cl1FormatError(sheet_file.TOO_LARGE)
    async with _one_at_a_time():
        process = await asyncio.create_subprocess_exec(
            sys.executable,
            "-m",
            "src.eregister.sheet_process",
            cwd=_CODE.parents[2],
            env={},
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            async with asyncio.timeout(TIMEOUT_SECONDS):
                answer = await _exchange(process, content)
        except TimeoutError as exc:
            raise Cl1FormatError(sheet_file.TOO_LARGE) from exc
        finally:
            if process.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    process.kill()
                await process.wait()
    if process.returncode != 0:
        raise Cl1FormatError(sheet_file.TOO_LARGE)
    found: dict[str, Any] = json.loads(answer)
    if "refused" in found:
        raise Cl1FormatError(found["refused"])
    return [(number, cells) for number, cells in found["rows"]]


def _limit() -> None:
    """Applies to this process from here on. The API itself never calls it."""
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_CPU, (CPU_SECONDS, CPU_SECONDS))
    resource.setrlimit(resource.RLIMIT_AS, (MEMORY_BYTES, MEMORY_BYTES))
    # If the container has no memory left, the kernel ends this process, not the API.
    with contextlib.suppress(OSError):
        Path("/proc/self/oom_score_adj").write_text("1000")


def main() -> None:
    _limit()
    answer: dict[str, Any]
    try:
        content = sys.stdin.buffer.read(sheet_file.MAX_FILE_BYTES + 1)
        answer = {"rows": sheet_file.read(content)}
    except Cl1FormatError as exc:
        answer = {"refused": str(exc)}
    sys.stdout.buffer.write(json.dumps(answer).encode())


if __name__ == "__main__":
    main()
