"""The weather site, the CMS and the API agree on product kinds and issue times.

The API owns what is issued and timed; `packages/gms/src/products.ts` is the
copy the two web apps read.
"""

import re
from pathlib import Path
from typing import get_args

from src.product_values import ISSUE_HOURS, ProductKind
from src.wxproducts.validation import DAILY_ISSUE_HOURS

PRODUCTS_TS = (
    Path(__file__).resolve().parents[4] / "packages" / "gms" / "src" / "products.ts"
)
SOURCE = PRODUCTS_TS.read_text()
KEY = re.compile(r'^  "?([a-z][a-z-]*)"?:', re.MULTILINE)


def block(start: str) -> str:
    return SOURCE.split(start, 1)[1].split("\n}", 1)[0]


def test_product_kinds_match() -> None:
    bulletins = KEY.findall(block("export const BULLETIN_CATEGORIES = {"))
    named = KEY.findall(block("export const PRODUCT_KINDS = {"))
    assert sorted(named + bulletins) == sorted(get_args(ProductKind))


def test_daily_issue_times_match() -> None:
    times = dict(
        re.findall(
            r'^  "?([a-z][a-z-]*)"?: \["(\d\d:\d\d)"\],',
            block("export const ISSUE_TIMES"),
            re.MULTILINE,
        )
    )
    expected = {kind: f"{hour:02}:00" for kind, hour in DAILY_ISSUE_HOURS.items()}
    assert {kind: times.get(kind) for kind in expected} == expected


def test_land_forecasts_match() -> None:
    listed = block("export const LAND_FORECAST_KINDS = [").split("]", 1)[0]
    assert re.findall(r'"([a-z]+)"', listed) == list(ISSUE_HOURS)
