"""Pure VAT arithmetic for the commerce core (ADR-0063, section 3).

Prices include VAT. Line VAT = round(price x rate / (1 + rate)) in integers,
rounded half up. The oracle below uses exact fractions, so the integer code is
checked against arithmetic that cannot round by accident. Property tests use
hypothesis, which is already a dev dependency.
"""

from fractions import Fraction

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from src.commerce.constants import MAX_AMOUNT_MINOR
from src.commerce.vat import BASIS_POINTS, line_vat_minor, receipt_vat_minor

PRICES = st.integers(min_value=0, max_value=MAX_AMOUNT_MINOR)
RATES = st.integers(min_value=0, max_value=BASIS_POINTS)


def _oracle(price_minor: int, rate_bp: int) -> int:
    """round-half-up(price x rate / (1 + rate)) with exact fractions."""
    exact = Fraction(price_minor * rate_bp, BASIS_POINTS + rate_bp)
    return int((exact + Fraction(1, 2)).__floor__())


@pytest.mark.parametrize(
    ("price", "rate_bp", "expected"),
    [
        (1150, 1500, 150),  # 11.50 incl. 15% VAT -> 1.50
        (100, 1500, 13),  # 1.00 -> 0.1304 -> 0.13
        (115, 1500, 15),
        (0, 1500, 0),
        (1, 1500, 0),  # 0.013 rounds down
        (100, 0, 0),  # no rate, no VAT
        (100, 10000, 50),  # 100% rate: half the price is tax
        (3, 10000, 2),  # 1.5 rounds half up
        (1, 10000, 1),  # 0.5 rounds half up
    ],
)
def test_line_vat_table(price: int, rate_bp: int, expected: int) -> None:
    assert line_vat_minor(price, rate_bp) == expected


def test_line_vat_matches_exact_arithmetic_exhaustively() -> None:
    for rate_bp in (0, 1, 500, 1500, 2499, 2500, 10000):
        for price in range(0, 1001):
            assert line_vat_minor(price, rate_bp) == _oracle(price, rate_bp), (
                price,
                rate_bp,
            )


@settings(max_examples=500)
@given(price=PRICES, rate=RATES)
def test_vat_never_exceeds_the_price(price: int, rate: int) -> None:
    vat = line_vat_minor(price, rate)
    assert 0 <= vat <= price


@settings(max_examples=500)
@given(price=PRICES, rate=RATES)
def test_vat_is_the_exact_value_rounded_half_up(price: int, rate: int) -> None:
    assert line_vat_minor(price, rate) == _oracle(price, rate)


@settings(max_examples=500)
@given(price=st.integers(min_value=0, max_value=MAX_AMOUNT_MINOR - 1), rate=RATES)
def test_vat_never_falls_as_the_price_rises(price: int, rate: int) -> None:
    assert line_vat_minor(price, rate) <= line_vat_minor(price + 1, rate)


@settings(max_examples=300)
@given(price=PRICES)
def test_zero_rate_means_zero_vat(price: int) -> None:
    assert line_vat_minor(price, 0) == 0


@settings(max_examples=300)
@given(price=PRICES, rate=RATES)
def test_vat_is_within_half_a_minor_unit_of_the_exact_value(
    price: int, rate: int
) -> None:
    exact = Fraction(price * rate, BASIS_POINTS + rate)
    assert abs(line_vat_minor(price, rate) - exact) <= Fraction(1, 2)


def test_receipt_vat_is_zero_when_not_registered() -> None:
    assert receipt_vat_minor(1150, 1500, vat_registered=False, zero_rated=False) == 0


def test_receipt_vat_is_zero_for_zero_rated_products() -> None:
    assert receipt_vat_minor(1150, 1500, vat_registered=True, zero_rated=True) == 0


def test_receipt_vat_is_the_line_vat_when_registered() -> None:
    assert receipt_vat_minor(1150, 1500, vat_registered=True, zero_rated=False) == 150


def test_out_of_range_inputs_are_refused() -> None:
    with pytest.raises(ValueError, match="price_minor is out of range"):
        line_vat_minor(-1, 1500)
    with pytest.raises(ValueError, match="rate_bp is out of range"):
        line_vat_minor(100, BASIS_POINTS + 1)
    with pytest.raises(ValueError, match="price_minor is out of range"):
        line_vat_minor(MAX_AMOUNT_MINOR + 1, 1500)
