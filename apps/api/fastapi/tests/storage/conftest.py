"""Every storage test watches one rule: storage is asked, and a picture decoded, only when
the request that completes an upload has ended its transaction (#2842)."""

import uuid
from collections.abc import Callable
from contextvars import ContextVar
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.db_io import assert_no_open_transaction
from src.storage import uploads
from src.storage.dependencies import UploadContext
from src.storage.models import OrgUpload


@pytest.fixture(autouse=True)
def _storage_waits_in_no_transaction(monkeypatch: pytest.MonkeyPatch) -> None:
    """The guard that reads the source sees the first outside call of a function. This one
    sees each call as it is made, on whatever path the test takes."""
    request_session: ContextVar[AsyncSession | None] = ContextVar(
        "request_session", default=None
    )
    complete = uploads.complete_upload
    in_thread = uploads.run_in_threadpool

    async def watched(
        session: AsyncSession, context: UploadContext, upload_id: uuid.UUID
    ) -> tuple[OrgUpload, str | None]:
        request_session.set(session)
        return await complete(session, context, upload_id)

    async def checked(work: Callable[..., Any], *args: Any) -> Any:
        if (session := request_session.get()) is not None:
            assert_no_open_transaction(session)
        return await in_thread(work, *args)

    monkeypatch.setattr(uploads, "complete_upload", watched)
    monkeypatch.setattr(uploads, "run_in_threadpool", checked)
