"""The app-open hooks are installed on the worker path and fail closed without them (#2998)."""

import asyncio
import sys
import uuid
from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications import dispatch
from src.notifications.models import OutboundEmail
from src.subscriptions import list_hooks


async def test_worker_startup_installs_the_hooks() -> None:
    """A fresh process that runs the worker's startup (as arq does) has the hooks."""
    code = (
        "import asyncio\n"
        "from src.worker import main\n"
        "asyncio.run(main.startup({}))\n"
        "from src.subscriptions import list_hooks\n"
        "assert list_hooks._mail_still_wanted, 'send-time check missing'\n"
        "assert list_hooks._on_unsubscribed, 'unsubscribe hook missing'\n"
        "assert 'app-open-barrels-shop' in list_hooks.MAILING_LISTS\n"
    )
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        "-c",
        code,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    _, stderr = await process.communicate()
    assert process.returncode == 0, stderr.decode()[-2000:]


async def test_app_open_mail_is_not_sent_without_its_hook(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(list_hooks, "_mail_still_wanted", [])
    key = f"app-open:barrels-shop:{uuid.uuid4()}"
    row = cast(OutboundEmail, SimpleNamespace(dedupe_key=key))
    assert await dispatch._no_longer_wanted(db_async, row) is True


async def test_other_mail_is_unchanged_without_the_hook(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(list_hooks, "_mail_still_wanted", [])
    assert await list_hooks.mail_still_wanted(db_async, "digest:2026-12-09:x") is True
    row = cast(OutboundEmail, SimpleNamespace(dedupe_key="digest:2026-12-09:x"))
    assert await dispatch._no_longer_wanted(db_async, row) is False
