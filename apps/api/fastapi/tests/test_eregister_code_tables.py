"""``code_tables`` holds the constants; ``rules`` and ``public`` re-export them (#3003)."""

from src.eregister import code_tables, public, rules


def test_rules_re_exports_and_public_uses_the_code_tables() -> None:
    assert rules.FOUR_DIGIT_GROUP is code_tables.FOUR_DIGIT_GROUP
    assert rules.THREE_DIGIT_GROUP is code_tables.THREE_DIGIT_GROUP
    assert rules.TWO_DIGIT_GROUP is code_tables.TWO_DIGIT_GROUP
    assert rules.layer_height_metres is code_tables.layer_height_metres
    assert public.RAIN_PERIOD_HOURS is code_tables.RAIN_PERIOD_HOURS


def test_layer_height_code_table_1677() -> None:
    assert code_tables.layer_height_metres(0) == 0
    assert code_tables.layer_height_metres(50) == 1500
    assert code_tables.layer_height_metres(51) is None
    assert code_tables.layer_height_metres(56) == 1800
    assert code_tables.layer_height_metres(80) == 9000
    assert code_tables.layer_height_metres(81) == 10500
    assert code_tables.layer_height_metres(89) == 10500 + 7 * 1500
    assert code_tables.layer_height_metres(90) is None


def test_rain_period_code_table_4019() -> None:
    assert code_tables.RAIN_PERIOD_HOURS["1"] == 6
    assert code_tables.RAIN_PERIOD_HOURS["4"] == 24
    assert code_tables.RAIN_PERIOD_HOURS["9"] == 15
    assert set(code_tables.RAIN_PERIOD_HOURS) == set("123456789")
