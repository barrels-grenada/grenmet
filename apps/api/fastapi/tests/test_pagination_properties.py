"""Property tests for pagination bounds (#2604). Pure, no database."""

import math

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st
from pydantic import ValidationError

from src.pagination import MAX_PAGE, PaginatedResponse, PaginationParams

SIZES = st.integers(min_value=1, max_value=1000)
COUNTS = st.integers(min_value=0, max_value=100_000)


@settings(max_examples=200)
@given(count=COUNTS, size=SIZES)
def test_every_item_appears_exactly_once_across_pages(count: int, size: int) -> None:
    items = list(range(count))
    total_pages = PaginatedResponse[int](data=[], count=count, size=size).total_pages
    seen: list[int] = []
    for page in range(1, total_pages + 1):
        params = PaginationParams(page=page, size=size)
        chunk = items[params.skip : params.skip + params.limit]
        assert len(chunk) <= size
        seen.extend(chunk)
    assert seen == items


@settings(max_examples=200)
@given(count=COUNTS, size=SIZES)
def test_total_pages_is_the_ceiling_and_at_least_one(count: int, size: int) -> None:
    response = PaginatedResponse[int](data=[], count=count, size=size)
    assert response.total_pages == max(1, math.ceil(count / size))
    assert response.total_pages * size >= count


@settings(max_examples=200)
@given(page=st.integers(min_value=1, max_value=MAX_PAGE), size=SIZES)
def test_offset_is_non_negative_and_fits_a_postgres_bigint(
    page: int, size: int
) -> None:
    params = PaginationParams(page=page, size=size)
    assert params.skip == PaginatedResponse.compute_offset(page, size)
    assert 0 <= params.skip < 2**63
    assert params.skip % size == 0


@settings(max_examples=200)
@given(
    page=st.integers().filter(lambda n: not 1 <= n <= MAX_PAGE),
    size=st.integers().filter(lambda n: not 1 <= n <= 1000),
)
def test_out_of_range_page_or_size_is_refused(page: int, size: int) -> None:
    with pytest.raises(ValidationError):
        PaginationParams(page=page, size=1)
    with pytest.raises(ValidationError):
        PaginationParams(page=1, size=size)
