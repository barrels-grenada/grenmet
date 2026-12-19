"""Property tests for invoice money arithmetic (#2604). Pure, no database."""

from decimal import Decimal
from fractions import Fraction

from hypothesis import given, settings
from hypothesis import strategies as st

from src.billing.calc import format_money, line_totals, to_minor

QUANTITY = st.decimals(min_value=0, max_value=10_000, places=3)
PRICE = st.integers(min_value=0, max_value=100_000_000)
TAX = st.decimals(min_value=0, max_value=25, places=2)


def _half_up(value: Fraction) -> int:
    return (value + Fraction(1, 2)).__floor__()


@settings(max_examples=200)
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


@settings(max_examples=200)
@given(quantity=QUANTITY, price=PRICE, tax=TAX)
def test_line_tax_never_exceeds_the_taxable_amount(
    quantity: Decimal, price: int, tax: Decimal
) -> None:
    totals = line_totals(quantity, price, tax)
    assert 0 <= totals.tax_minor <= totals.subtotal_minor // 4 + 1


@settings(max_examples=200)
@given(lines=st.lists(st.tuples(QUANTITY, PRICE, TAX), max_size=10), data=st.data())
def test_invoice_total_is_the_sum_of_its_lines_in_any_order(
    lines: list[tuple[Decimal, int, Decimal]], data: st.DataObject
) -> None:
    def total(rows: list[tuple[Decimal, int, Decimal]]) -> int:
        return sum(
            t.subtotal_minor + t.tax_minor for t in (line_totals(*row) for row in rows)
        )

    assert total(data.draw(st.permutations(lines))) == total(lines)


@settings(max_examples=200)
@given(value=st.decimals(min_value=-(10**9), max_value=10**9, places=5))
def test_to_minor_rounds_half_up_within_half_a_unit(value: Decimal) -> None:
    result = to_minor(value)
    assert result == _half_up(Fraction(value))
    assert abs(Fraction(value) - result) <= Fraction(1, 2)


@settings(max_examples=200)
@given(minor=st.integers(min_value=-(10**12), max_value=10**12))
def test_format_money_round_trips_to_the_same_minor_amount(minor: int) -> None:
    text = format_money(minor)
    sign = -1 if "-" in text else 1
    digits = text.removeprefix("XCD ").replace("-", "").replace(",", "")
    whole, cents = digits.split(".")
    assert len(cents) == 2
    assert sign * (int(whole) * 100 + int(cents)) == minor
