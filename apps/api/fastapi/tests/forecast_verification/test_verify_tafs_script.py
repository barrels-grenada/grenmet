"""``scripts/verify_tafs.py``: scoring text files kept outside the platform (#4102)."""

import json
from datetime import UTC, date, datetime
from pathlib import Path

import pytest

from scripts import verify_tafs

pytestmark = pytest.mark.no_db_reset

TAFS = """
FTCA31 TGPY 302200
TAF TGPY 302200Z 0100/0124 09010KT 9999 FEW018
    TEMPO 0106/0110 5000 SHRA BKN016=
TAF AMD TGPY 010300Z 0103/0124 09010KT 9999 FEW018=
TAF TBPB 302200Z 0100/0124 09010KT 9999 FEW018=
"""


def _metars() -> str:
    lines = ["METAR TGPY 302300Z 09012KT 9999 FEW018 28/24 Q1013 NOSIG="]
    lines += [
        f"METAR TGPY 01{hour:02d}00Z 09012KT 9999\n FEW018 28/24 Q1013 NOSIG="
        for hour in range(24)
    ]
    return "\n".join(lines)


def test_messages_get_their_month_and_roll_into_the_next() -> None:
    found = list(
        verify_tafs.messages(
            TAFS, kinds=("TAF",), aerodrome="TGPY", month=date(2026, 12, 1)
        )
    )
    assert [at for at, _ in found] == [
        datetime(2026, 12, 30, 22, tzinfo=UTC),
        datetime(2027, 1, 1, 3, tzinfo=UTC),
    ]
    assert found[0][1].endswith("TEMPO 0106/0110 5000 SHRA BKN016")


def test_the_script_prints_a_table_and_json(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    tafs, metars = tmp_path / "taf.txt", tmp_path / "metar.txt"
    tafs.write_text(TAFS, encoding="utf-8")
    metars.write_text(_metars(), encoding="utf-8")
    files = ["--tafs", str(tafs), "--metars", str(metars), "--month", "2026-11"]
    assert verify_tafs.main(files) == 0
    shown = capsys.readouterr().out
    # Issued on 30 November for 1 December: one day of four TAFs.
    assert "2026-12-01 to 2026-12-01" in shown
    assert "TAFs scored 1 (expected 4)" in shown
    assert "all" in shown
    assert "ICAO accuracy" in shown
    assert "last report" in shown
    # The original and its amendment, neither with a finding.
    assert "No coding findings in 2 TAFs" in shown
    assert verify_tafs.main([*files, "--json"]) == 0
    body = json.loads(capsys.readouterr().out)
    # The needless TEMPO shower: four of twenty-four hours in the wrong category.
    assert body["overall"]["visibility"]["correct_rate"] == pytest.approx(0.833)
    assert verify_tafs.main([*files, "--without-groups", "--json"]) == 0
    plain = json.loads(capsys.readouterr().out)
    assert plain["overall"]["visibility"]["correct_rate"] == 1.0


def test_a_taf_that_cannot_be_read_is_named_with_the_reason(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The slip is real: three TGPY TAFs of December 2026 left out the Z."""
    tafs, metars = tmp_path / "taf.txt", tmp_path / "metar.txt"
    tafs.write_text(TAFS.replace("TAF TGPY 302200Z", "TAF TGPY 302200"), "utf-8")
    metars.write_text(_metars(), encoding="utf-8")
    files = ["--tafs", str(tafs), "--metars", str(metars), "--month", "2026-11"]
    assert verify_tafs.main(files) == 0
    shown = capsys.readouterr()
    assert "TAFs scored 0" in shown.out
    assert "unreadable 1" in shown.out
    assert "needs the letter Z" in shown.err
    assert "TAF TGPY 302200 0100/0124" in shown.err


def test_a_damaged_header_and_a_coding_finding_are_named(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    tafs, metars = tmp_path / "taf.txt", tmp_path / "metar.txt"
    damaged = "TAF TGPY O10400Z 0106/0206 09010KT 9999 FEW018="
    weak = "TAF TGPY 010400Z 0106/0206 09010KT 9999 FEW018 TEMPO 0110/0114 SCT017="
    tafs.write_text(f"{TAFS}{damaged}\n{weak}", "utf-8")
    metars.write_text(_metars(), encoding="utf-8")
    files = ["--tafs", str(tafs), "--metars", str(metars), "--month", "2026-11"]
    assert verify_tafs.main(files) == 0
    shown = capsys.readouterr()
    assert "header not readable: TAF TGPY O10400Z" in shown.err
    assert "1 warning: taf change criteria" in shown.out


def test_nothing_to_score_and_a_missing_file(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    empty = tmp_path / "empty.txt"
    empty.write_text("", encoding="utf-8")
    month = ["--month", "2026-11"]
    assert verify_tafs.main(["--tafs", str(empty), "--metars", str(empty), *month]) == 2
    gone = str(tmp_path / "gone.txt")
    assert verify_tafs.main(["--tafs", gone, "--metars", gone, *month]) == 2
    assert "Cannot read" in capsys.readouterr().err
