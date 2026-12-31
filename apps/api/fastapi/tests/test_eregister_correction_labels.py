"""COR labelling: the METAR/SPECI modifier and the bulletin BBB indicator (#4107)."""

import pytest

from src.eregister import corrections, metar, rules
from src.eregister.schemas import SynopWorkbook
from tests.test_eregister_metar import decoded, workbook


@pytest.mark.parametrize(
    ("sequence", "indicator"),
    [(1, "CCA"), (2, "CCB"), (3, "CCC"), (26, "CCZ")],
)
def test_bbb_indicator_follows_the_correction_sequence(
    sequence: int, indicator: str
) -> None:
    assert corrections.bbb_indicator(sequence) == indicator


def test_bbb_indicator_is_none_for_an_original() -> None:
    assert corrections.bbb_indicator(0) is None


@pytest.mark.parametrize("sequence", [0, 1, 2, 26])
def test_the_number_behind_an_indicator_is_read_back(sequence: int) -> None:
    assert corrections.sequence_of(corrections.bbb_indicator(sequence)) == sequence


def test_bbb_indicator_stays_at_the_last_letter_past_26() -> None:
    assert corrections.bbb_indicator(40) == "CCZ"


def test_metar_text_carries_cor_after_the_report_type() -> None:
    wb: SynopWorkbook = workbook()
    values = decoded(wb=wb)
    plain = metar.text(wb, values)
    marked = metar.text(wb, values, correction=True)
    assert plain is not None
    assert plain.startswith("METAR TGPY ")
    assert marked == plain.replace("METAR ", "METAR COR ", 1)


def test_a_typed_cor_metar_still_compares_clean() -> None:
    wb = workbook()
    values = rules.validate_synop(wb)[1]
    typed = metar.text(wb, values, correction=True)
    assert typed is not None
    assert metar.compare(workbook(metar_text=typed), values) == []
