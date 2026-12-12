"""Bounds for ids in requests, so an oversized value is a 422, not a database error.

The catalogue and shift tables use 32-bit ``INTEGER`` keys.
"""

from typing import Annotated

from pydantic import Field

INT_MAX = 2**31 - 1

RowId = Annotated[int, Field(ge=1, le=INT_MAX)]
