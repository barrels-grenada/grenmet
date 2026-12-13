"""Global handlers: server bugs answer 500, genuine client errors keep their shape."""

import logging
import uuid
from collections.abc import Iterator
from types import SimpleNamespace

import httpx
import pytest
from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import _integrity_details
from src.main import app
from tests.factories import make_user


class Body(BaseModel):
    count: int


class Out(BaseModel):
    count: int


class _DriverError(Exception):
    def __init__(self, sqlstate: str, constraint: str) -> None:
        super().__init__("driver error")
        self.sqlstate = sqlstate
        self.diag = SimpleNamespace(constraint_name=constraint)


def _integrity(sqlstate: str, constraint: str) -> IntegrityError:
    return IntegrityError("INSERT ...", {}, _DriverError(sqlstate, constraint))


_router = APIRouter(prefix="/_test-error-handlers")


@_router.post("/body")
async def _body(body: Body) -> Out:
    return Out(count=body.count)


@_router.get("/response-model", response_model=Out)
async def _response_model() -> dict[str, str]:
    return {"count": "not-a-number"}


@_router.get("/pydantic")
async def _pydantic() -> Out:
    return Out.model_validate({"count": "not-a-number"})


@_router.get("/not-null")
async def _not_null() -> None:
    raise _integrity("23502", "items_name_not_null")


@_router.get("/unique")
async def _unique() -> None:
    raise _integrity("23505", "items_name_key")


_REAL_ERRORS: list[IntegrityError] = []


@_router.get("/real-unique")
async def _real_unique() -> None:
    raise _REAL_ERRORS[-1]


@pytest.fixture
def client() -> Iterator[httpx.AsyncClient]:
    before = len(app.router.routes)
    app.include_router(_router)
    try:
        yield httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
            base_url="http://test",
        )
    finally:
        del app.router.routes[before:]


@pytest.mark.asyncio
async def test_response_model_failure_is_500(client: httpx.AsyncClient) -> None:
    response = await client.get("/_test-error-handlers/response-model")
    assert response.status_code == 500
    assert response.json() == {"detail": "Internal Server Error"}


@pytest.mark.asyncio
async def test_server_side_pydantic_error_is_500(client: httpx.AsyncClient) -> None:
    response = await client.get("/_test-error-handlers/pydantic")
    assert response.status_code == 500


@pytest.mark.asyncio
async def test_request_body_validation_still_422(client: httpx.AsyncClient) -> None:
    response = await client.post("/_test-error-handlers/body", json={"count": "x"})
    assert response.status_code == 422
    errors = response.json()["errors"]
    assert set(errors[0]) == {"type", "loc", "msg"}
    assert errors[0]["loc"] == ["body", "count"]


@pytest.mark.asyncio
async def test_unexpected_integrity_error_is_500(client: httpx.AsyncClient) -> None:
    response = await client.get("/_test-error-handlers/not-null")
    assert response.status_code == 500
    assert response.json() == {"detail": "Internal Server Error"}


@pytest.mark.asyncio
async def test_unique_violation_still_409_and_logged(
    client: httpx.AsyncClient,
) -> None:
    # Capture on the logger itself, not through caplog's root handler: another
    # test in the same shard can reconfigure logging (propagate off, loggers
    # disabled), which made this assertion depend on test order.
    records: list[logging.LogRecord] = []

    class _Collect(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            records.append(record)

    target = logging.getLogger("src.exceptions")
    handler = _Collect(level=logging.WARNING)
    was_disabled, old_level = target.disabled, target.level
    target.disabled = False
    target.setLevel(logging.WARNING)
    target.addHandler(handler)
    try:
        response = await client.get("/_test-error-handlers/unique")
    finally:
        target.removeHandler(handler)
        target.disabled = was_disabled
        target.setLevel(old_level)
    assert response.status_code == 409
    assert response.json() == {
        "detail": "Resource already exists or constraint violation"
    }
    assert len(records) == 1
    assert getattr(records[0], "error_type", None) == "IntegrityError"


@pytest.mark.asyncio
async def test_real_unique_violation_is_409(
    client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The asyncpg driver error carries the SQLSTATE the handler reads."""
    email = f"dup-{uuid.uuid4()}@example.com"
    await make_user(db_async, email=email)

    async def insert_duplicate() -> None:
        # Straight to the table: make_user answers a clash with its own 409 (#2680).
        db_async.add(
            User(
                email=email,
                username=f"dup_{uuid.uuid4().hex[:12]}",
                first_name="Dup",
                last_name="User",
                hashed_password="not-a-real-hash",
            )
        )
        await db_async.flush()

    with pytest.raises(IntegrityError) as caught:
        await insert_duplicate()
    await db_async.rollback()
    _REAL_ERRORS.append(caught.value)
    assert _integrity_details(caught.value)[0] == "23505"
    response = await client.get("/_test-error-handlers/real-unique")
    assert response.status_code == 409
