"""Property tests for invoice money arithmetic (#2604). Pure, no database."""

from decimal import Decimal
from fractions import Fraction

from hypothesis import given, settings
from hypothesis import strategies as st

from src.billing.calc import format_money, line_totals, to_minor

QUANTITY = st.decimals(min_value=0, max_value=10_000, places=3)
PRICE = st.integers(min_value=0, max_value=100_000_000)
TAX = st.decimals(min_value=0, max_value=25, places=2)


PROPERTY = settings(max_examples=200, deadline=None, derandomize=True)


def _half_up(value: Fraction) -> int:
    """Round half away from zero, like ``ROUND_HALF_UP`` on a Decimal."""
    sign = -1 if value < 0 else 1
    return sign * (abs(value) + Fraction(1, 2)).__floor__()


@PROPERTY
@given(quantity=QUANTITY, price=PRICE, tax=TAX)
def test_line_totals_match_exact_arithmetic_and_are_integers(
    quantity: Decimal, price: int, tax: Decimal
) -> None:
    totals = line_totals(quantity, price, tax)
    subtotal = _half_up(Fraction(quantity) * price)
    assert totals.subtotal_minor == subtotal
    assert totals.tax_minor == _half_up(Fraction(subtotal) * Fraction(tax) / 100)
    assert type(totals.subtotal_minor) is int
    assert type(totals.tax_minor) is int


@PROPERTY
@given(quantity=QUANTITY, price=PRICE, tax=TAX)
def test_line_tax_never_exceeds_the_taxable_amount(
    quantity: Decimal, price: int, tax: Decimal
) -> None:
    totals = line_totals(quantity, price, tax)
    assert 0 <= totals.tax_minor <= totals.subtotal_minor // 4 + 1


def test_to_minor_rounds_a_negative_tie_away_from_zero() -> None:
    assert to_minor(Decimal("-0.5")) == -1
    assert to_minor(Decimal("-2.5")) == -3
    assert to_minor(Decimal("2.5")) == 3


@PROPERTY
@given(value=st.decimals(min_value=-(10**9), max_value=10**9, places=5))
def test_to_minor_rounds_half_up_within_half_a_unit(value: Decimal) -> None:
    result = to_minor(value)
    assert result == _half_up(Fraction(value))
    assert abs(Fraction(value) - result) <= Fraction(1, 2)


@PROPERTY
@given(minor=st.integers(min_value=-(10**12), max_value=10**12))
def test_format_money_round_trips_to_the_same_minor_amount(minor: int) -> None:
    text = format_money(minor)
    sign = -1 if "-" in text else 1
    digits = text.removeprefix("XCD ").replace("-", "").replace(",", "")
    whole, cents = digits.split(".")
    assert len(cents) == 2
    assert sign * (int(whole) * 100 + int(cents)) == minor
