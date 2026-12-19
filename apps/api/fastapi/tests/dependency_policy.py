"""One rule for tests that need a dependency the API-only container may not have.

Locally a missing dependency skips the test with the reason. In CI (``CI`` is set by
GitHub Actions) it fails, because the API job provides Redis, a superuser Postgres,
the full checkout and the fetched schemas, and a skip there would hide a broken job
(#4341, docs/testing.md).
"""

import os
from typing import NoReturn

import pytest


def missing_dependency(reason: str) -> NoReturn:
    """Fail in CI, skip elsewhere."""
    if os.environ.get("CI"):
        pytest.fail(f"{reason} (required in CI)")
    pytest.skip(reason)
