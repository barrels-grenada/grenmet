"""The write fuzz must catch a broken handler (#3074 acceptance).

A tiny app with one deliberately broken POST handler is fuzzed the way
tests/test_api_fuzz.py fuzzes the API; the run has to fail on the 500. A healthy
handler beside it must not. No database is involved.
"""

import pytest
import schemathesis
from fastapi import FastAPI
from hypothesis import HealthCheck, given, settings
from pydantic import BaseModel
from schemathesis.python import asgi

pytestmark = pytest.mark.fuzz


class Item(BaseModel):
    quantity: int


def build_app(*, broken: bool) -> FastAPI:
    app = FastAPI()

    @app.post("/items")
    async def create_item(item: Item) -> dict[str, int]:
        # The broken handler trusts a quantity it never checked.
        if broken:
            return {"first": [1, 2, 3][item.quantity]}
        return {"first": [1, 2, 3][max(item.quantity, 0) % 3]}

    return app


def fuzz_writes(app: FastAPI) -> None:
    schema = schemathesis.openapi.from_dict(app.openapi())
    schema.app = app

    with asgi.get_client(app) as client:
        for result in schema.include(method="POST").get_all_operations():

            @given(case=result.ok().as_strategy())
            @settings(
                max_examples=50,
                derandomize=True,
                deadline=None,
                suppress_health_check=list(HealthCheck),
            )
            def run(case: schemathesis.Case) -> None:
                response = case.call(session=client)
                assert response.status_code < 500, case.as_curl_command()

            run()


def test_fuzz_catches_a_broken_write_handler() -> None:
    # The ASGI client re-raises the handler's own exception (IndexError here); a
    # handler that answered 500 instead trips the assertion. Either fails the run.
    with pytest.raises((AssertionError, IndexError)):
        fuzz_writes(build_app(broken=True))


def test_fuzz_passes_a_healthy_write_handler() -> None:
    fuzz_writes(build_app(broken=False))
