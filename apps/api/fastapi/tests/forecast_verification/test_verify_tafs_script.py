"""``scripts/verify_tafs.py``: scoring text files kept outside the platform (#4102)."""

import itertools
import json
from datetime import UTC, date, datetime
from pathlib import Path

import pytest

from scripts import verify_tafs
from src.forecast_verification.schemas_taf import TafVerification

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
    assert [message.at for message in found] == [
        datetime(2026, 12, 30, 22, tzinfo=UTC),
        datetime(2027, 1, 1, 3, tzinfo=UTC),
    ]
    assert found[0].text.endswith("TEMPO 0106/0110 5000 SHRA BKN016")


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


@pytest.mark.parametrize(
    ("slip", "finding"),
    [
        (("SHRA BKN016=", "SHRA BKN016"), "warning: no terminator"),
        (("SHRA BKN016=", "SHRA BKN016 =="), "error: terminator"),
        (("TEMPO 0106/0110 5000", "tempo 0106/0110 5000"), "error: lowercase"),
    ],
)
def test_the_coding_check_reads_what_stands_in_the_file(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    slip: tuple[str, str],
    finding: str,
) -> None:
    tafs, metars = tmp_path / "taf.txt", tmp_path / "metar.txt"
    assert TAFS.count(slip[0]) == 1
    tafs.write_text(TAFS.replace(*slip), "utf-8")
    metars.write_text(_metars(), encoding="utf-8")
    files = ["--tafs", str(tafs), "--metars", str(metars), "--month", "2026-11"]
    assert verify_tafs.main(files) == 0
    shown = capsys.readouterr().out
    assert f"1 {finding}" in shown
    # The score reads the same TAF as before.
    assert "TAFs scored 1 (expected 4)" in shown


def test_a_file_cannot_steer_the_terminal(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Each of the three messages that quote the file."""
    tafs, metars = tmp_path / "taf.txt", tmp_path / "metar.txt"
    escape = "\x1b[2J\x07"
    tafs.write_text(
        f"{TAFS}TAF TGPY O10400Z {escape}=\n"  # damaged header
        f"TAF TGPY 010400Z 0106/0206 {escape}=\n"  # not readable
        f"TAF TGPY 320400Z 0106/0206 {escape}=",  # not a time in the month
        "utf-8",
    )
    metars.write_text(_metars(), encoding="utf-8")
    files = ["--tafs", str(tafs), "--metars", str(metars), "--month", "2026-11"]
    assert verify_tafs.main(files) == 0
    shown = capsys.readouterr().err
    for start in ("Skipped, header", "Skipped, not a time", "Not scored"):
        assert any(line.startswith(start) for line in shown.splitlines()), start
    assert shown.count("?[2J?") >= 3
    assert "\x1b" not in shown
    assert "\x07" not in shown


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


def _verified(tafs: str, metars: str) -> TafVerification:
    month = date(2026, 11, 1)
    found = verify_tafs.verify(
        verify_tafs.taf_messages(tafs, aerodrome="TGPY", month=month),
        metars,
        aerodrome="TGPY",
        month=month,
    )
    assert found is not None
    return found


def test_the_last_correction_is_what_was_observed_in_any_order_of_the_file() -> None:
    """A TAF of three hours; the ceiling of its second hour was corrected twice."""
    taf = "TAF CCA TGPY 100000Z 1000/1003 09010KT 9999 FEW018="
    steady = [f"METAR TGPY 100{h}00Z 09010KT 9999 FEW018 28/24 Q1013=" for h in (0, 2)]
    corrected = [
        f"METAR {header}TGPY 100100Z 09010KT 9999 {cloud} 28/24 Q1013="
        for header, cloud in (("", "BKN008"), ("CCA ", "BKN015"), ("CCB ", "FEW018"))
    ]
    for order in itertools.permutations([*steady, *corrected]):
        found = _verified(taf, "\n".join(order))
        assert found.coverage.tafs_scored == 1
        assert found.overall.ceiling.hours == 3
        assert found.overall.ceiling.correct_rate == 1, order


def test_hours_after_the_last_report_of_the_file_are_not_covered() -> None:
    """A TAF from 18Z on the last day of the month, whose reports end with it."""
    metars = [
        f"METAR TGPY 30{h}00Z 09010KT 9999 FEW018 28/24 Q1013=" for h in range(18, 24)
    ]
    found = _verified(
        "TAF TGPY 301700Z 3018/0118 09010KT 9999 FEW018=", "\n".join(metars)
    )
    # Six hours and the five minutes a report still holds, of 24.
    assert found.coverage.observed_rate == 0.253
    assert found.overall.ceiling.correct_rate == 1


def test_a_correction_of_unknown_issue_time_is_not_what_the_forecaster_knew() -> None:
    """The files do not say when a correction was sent. It is used for what was
    observed, and never as the last report before the TAF."""
    low = "METAR TGPY 302100Z 09012KT 9999 BKN008 28/24 Q1013="
    for header in (
        "METAR COR TGPY 302100Z",
        "METAR TGPY 302100Z COR",
        "METAR CCA TGPY 302100Z",
    ):
        fair = f"{header} 09012KT 9999 FEW018 28/24 Q1013="
        day = _metars().split("Q1013 NOSIG=\n", 1)[1]
        found = verify_tafs.verify(
            verify_tafs.taf_messages(TAFS, aerodrome="TGPY", month=date(2026, 11, 1)),
            "\n".join([low, fair, day]),
            aerodrome="TGPY",
            month=date(2026, 11, 1),
        )
        assert found is not None
        ceiling = next(row for row in found.skill if row.element == "ceiling")
        assert (ceiling.hours, ceiling.persistence_rate) == (24, 0), header
