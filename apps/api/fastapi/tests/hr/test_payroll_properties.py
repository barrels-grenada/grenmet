"""Property tests for the pure payroll arithmetic (#2604). No database.

Money is integer minor units (XCD cents). Oracles use exact fractions so the
code is checked against arithmetic that cannot round by accident.
"""

import calendar
import uuid
from datetime import date, timedelta
from decimal import Decimal
from fractions import Fraction

from hypothesis import given, settings
from hypothesis import strategies as st

from src.hr.payroll import pricing, statutory
from src.hr.payroll.models import (
    DeductionKind,
    PayBasis,
    PayFrequency,
    PayItemMethod,
    RateKind,
)
from src.hr.payroll.pricing import BasicPayFacts, RateFacts

MONEY = st.integers(min_value=0, max_value=10_000_000)
QUANTITY = st.decimals(min_value=0, max_value=300, places=2)
MULTIPLIER = st.decimals(min_value=Decimal("0.5"), max_value=4, places=2)
RATE = st.decimals(min_value=0, max_value=Decimal("0.5"), places=4)
HOURS = st.decimals(min_value=1, max_value=400, places=2)
DAY = date(2026, 1, 1)


def _half_up(value: Fraction) -> int:
    return (value + Fraction(1, 2)).__floor__()


def _basic(
    pay_basis: PayBasis, amount: int, hours: Decimal = Decimal(160)
) -> BasicPayFacts:
    return BasicPayFacts(
        id=uuid.uuid4(),
        pay_basis=pay_basis,
        amount_minor=amount,
        standard_monthly_hours=hours,
        effective_from=DAY,
        effective_to=None,
    )


def _multiplier_rate(multiplier: Decimal) -> RateFacts:
    return RateFacts(
        id=uuid.uuid4(),
        rate_kind=RateKind.HOURLY_MULTIPLIER,
        multiplier=multiplier,
        amount_minor=None,
        guaranteed_hours=None,
        guaranteed_multiplier=None,
        effective_from=DAY,
        effective_to=None,
    )


@settings(max_examples=200)
@given(value=st.decimals(min_value=-10_000_000, max_value=10_000_000, places=4))
def test_to_minor_is_half_up_and_within_half_a_unit(value: Decimal) -> None:
    result = pricing.to_minor(value)
    assert result == _half_up(Fraction(value))
    assert abs(Fraction(value) - result) <= Fraction(1, 2)


@settings(max_examples=200)
@given(quantity=QUANTITY, amount=MONEY, hours=HOURS, multiplier=MULTIPLIER)
def test_overtime_pay_is_never_negative_and_never_a_float(
    quantity: Decimal, amount: int, hours: Decimal, multiplier: Decimal
) -> None:
    price = pricing.price_line(
        quantity=quantity,
        method=PayItemMethod.TIME_WINDOW,
        rate=_multiplier_rate(multiplier),
        basic=_basic(PayBasis.SALARIED, amount, hours),
    )
    assert isinstance(price.amount_minor, int)
    assert price.amount_minor >= 0


@settings(max_examples=200)
@given(amount=MONEY, hours=HOURS, multiplier=MULTIPLIER)
def test_hourly_pay_is_linear_in_hours_worked(
    amount: int, hours: Decimal, multiplier: Decimal
) -> None:
    """Twice the hours pays twice the unrounded amount, so rounding drift is
    under one unit and pay never falls as hours rise."""
    basic = _basic(PayBasis.HOURLY, amount)
    rate = _multiplier_rate(multiplier)

    def pay(quantity: Decimal) -> int:
        amount_minor = pricing.price_line(
            quantity=quantity, method=PayItemMethod.TIME_WINDOW, rate=rate, basic=basic
        ).amount_minor
        assert amount_minor is not None
        return amount_minor

    assert pay(hours * 2) >= pay(hours)
    assert abs(pay(hours * 2) - 2 * pay(hours)) <= 1


@settings(max_examples=100)
@given(quantity=QUANTITY, amount=MONEY, multiplier=MULTIPLIER)
def test_salaried_base_hours_are_never_priced_twice(
    quantity: Decimal, amount: int, multiplier: Decimal
) -> None:
    price = pricing.price_line(
        quantity=quantity,
        method=PayItemMethod.ATTENDANCE_BASE,
        rate=_multiplier_rate(multiplier),
        basic=_basic(PayBasis.SALARIED, amount),
    )
    assert price.amount_minor is None


@settings(max_examples=100)
@given(quantity=QUANTITY, multiplier=MULTIPLIER)
def test_no_basic_pay_means_unpriced_not_zero(
    quantity: Decimal, multiplier: Decimal
) -> None:
    price = pricing.price_line(
        quantity=quantity,
        method=PayItemMethod.TIME_WINDOW,
        rate=_multiplier_rate(multiplier),
        basic=None,
    )
    assert price.amount_minor is None


@settings(max_examples=200)
@given(
    lines=st.lists(
        st.tuples(QUANTITY, st.integers(min_value=0, max_value=50_000)),
        max_size=12,
    ),
    data=st.data(),
)
def test_gross_is_the_sum_of_its_lines_and_ignores_line_order(
    lines: list[tuple[Decimal, int]], data: st.DataObject
) -> None:
    basic = _basic(PayBasis.HOURLY, 2500)

    def price(quantity: Decimal, fixed: int) -> int:
        rate = RateFacts(
            id=uuid.uuid4(),
            rate_kind=RateKind.FIXED_AMOUNT,
            multiplier=None,
            amount_minor=fixed,
            guaranteed_hours=None,
            guaranteed_multiplier=None,
            effective_from=DAY,
            effective_to=None,
        )
        amount = pricing.price_line(
            quantity=quantity, method=PayItemMethod.TIME_WINDOW, rate=rate, basic=basic
        ).amount_minor
        assert amount is not None
        return amount

    amounts = [price(q, f) for q, f in lines]
    shuffled = data.draw(st.permutations(lines))
    assert sum(price(q, f) for q, f in shuffled) == sum(amounts)
    assert all(a >= 0 for a in amounts)


@settings(max_examples=200)
@given(
    year=st.integers(min_value=2025, max_value=2028),
    month=st.integers(min_value=1, max_value=12),
    length=st.integers(min_value=1, max_value=31),
    amount=MONEY,
)
def test_salary_inside_one_month_never_exceeds_the_monthly_basic(
    year: int, month: int, length: int, amount: int
) -> None:
    basic = BasicPayFacts(
        id=uuid.uuid4(),
        pay_basis=PayBasis.SALARIED,
        amount_minor=amount,
        standard_monthly_hours=Decimal(160),
        effective_from=date(2020, 1, 1),
        effective_to=None,
    )
    start = date(year, month, 1)
    end = start + timedelta(days=min(length, calendar.monthrange(year, month)[1]) - 1)
    fraction = pricing.month_fraction(basic, start, end)
    assert 0 < fraction <= 1
    assert 0 <= pricing.basic_salary_minor(basic, fraction) <= amount


@settings(max_examples=200)
@given(
    gross=st.integers(min_value=-1_000_000, max_value=10_000_000),
    ceiling=MONEY,
    employee_rate=RATE,
    employer_rate=RATE,
)
def test_social_insurance_is_capped_and_never_negative(
    gross: int, ceiling: int, employee_rate: Decimal, employer_rate: Decimal
) -> None:
    split = statutory.social_insurance(gross, ceiling, employee_rate, employer_rate)
    assert 0 <= split.base_minor <= ceiling
    assert 0 <= split.employee_minor <= split.base_minor
    assert 0 <= split.employer_minor <= split.base_minor
    assert split.base_minor == max(0, min(gross, ceiling))


BANDS = st.lists(
    st.tuples(st.integers(min_value=1, max_value=5_000_000), RATE), max_size=4
).map(
    lambda rows: (
        [statutory.Band(width, rate) for width, rate in rows]
        + [statutory.Band(None, Decimal("0.3"))]
    )
)


@settings(max_examples=200)
@given(chargeable=st.integers(min_value=-1000, max_value=50_000_000), bands=BANDS)
def test_annual_tax_is_non_negative_monotonic_and_below_the_top_rate(
    chargeable: int, bands: list[statutory.Band]
) -> None:
    tax = statutory.annual_tax(chargeable, bands)
    more = statutory.annual_tax(chargeable + 1000, bands)
    assert tax >= 0
    assert more >= tax
    assert tax <= Decimal(max(0, chargeable)) * max(b.rate for b in bands)


@settings(max_examples=200)
@given(
    taxable=st.integers(min_value=-1000, max_value=10_000_000),
    allowance=MONEY,
    bands=BANDS,
    frequency=st.sampled_from(
        [PayFrequency.MONTHLY.value, PayFrequency.FORTNIGHTLY.value]
    ),
)
def test_income_tax_never_exceeds_pay_and_never_falls_as_pay_rises(
    taxable: int, allowance: int, bands: list[statutory.Band], frequency: str
) -> None:
    periods = statutory.periods_per_year(frequency)

    def tax(amount: int) -> int:
        return statutory.income_tax_annualised(
            amount, periods=periods, allowance_minor=allowance, bands=bands
        ).employee_minor

    assert 0 <= tax(taxable) <= max(0, taxable)
    assert tax(taxable + 1000) >= tax(taxable)


@settings(max_examples=200)
@given(premium=MONEY, share=st.decimals(min_value=0, max_value=1, places=4))
def test_insurance_premium_split_adds_back_to_the_premium(
    premium: int, share: Decimal
) -> None:
    split = statutory.other_deduction(
        DeductionKind.SPLIT_PREMIUM,
        basic_minor=0,
        gross_minor=0,
        employee_rate=None,
        employer_rate=None,
        employee_amount_minor=None,
        employer_amount_minor=None,
        premium_minor=premium,
        employee_share=share,
    )
    assert split is not None
    assert split.employee_minor + split.employer_minor == premium
    assert 0 <= split.employee_minor <= premium
