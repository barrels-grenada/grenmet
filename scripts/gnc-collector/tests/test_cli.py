import os
import time
from pathlib import Path

import pytest

from gnc_collector.cli import main


def test_dry_run_renders_without_api_or_credentials(
    tmp_path: Path,
    receiver: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.delenv("WXWATCH_INGEST_TOKEN", raising=False)
    monkeypatch.delenv("WXWATCH_RECEIVER_TOKEN", raising=False)
    code = main(
        [
            "collect",
            "--input-dir",
            str(receiver),
            "--work-dir",
            str(tmp_path / "w"),
            "--bands",
            "13",
            "--dry-run",
            "--no-coastlines",
        ]
    )
    assert code == 0
    assert capsys.readouterr().out.count("archived gnca/") == 2
    assert list((tmp_path / "w" / "images" / "gnca").rglob("*.png"))


def test_collect_without_token_fails_closed(
    tmp_path: Path, receiver: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("WXWATCH_INGEST_TOKEN", raising=False)
    monkeypatch.delenv("WXWATCH_RECEIVER_TOKEN", raising=False)
    assert (
        main(["collect", "--input-dir", str(receiver), "--work-dir", str(tmp_path)])
        == 2
    )


def test_missing_input_folder_is_an_error(tmp_path: Path) -> None:
    assert (
        main(
            [
                "collect",
                "--input-dir",
                str(tmp_path / "nope"),
                "--work-dir",
                str(tmp_path),
                "--dry-run",
            ]
        )
        == 2
    )


def test_unsupported_band_is_rejected(tmp_path: Path) -> None:
    with pytest.raises(SystemExit):
        main(
            [
                "collect",
                "--input-dir",
                str(tmp_path),
                "--work-dir",
                str(tmp_path),
                "--bands",
                "2",
            ]
        )


def test_render_command(tmp_path: Path, receiver: Path) -> None:
    source = next(receiver.glob("*CMIPF*C08*s20262991200*"))
    output = tmp_path / "wv.png"
    assert (
        main(["render", str(source), "--output", str(output), "--no-coastlines"]) == 0
    )
    assert output.exists()


def test_dry_run_never_marks_files_done_for_the_real_run(
    tmp_path: Path, receiver: Path
) -> None:
    work = tmp_path / "w"
    args = ["collect", "--input-dir", str(receiver), "--work-dir", str(work)]
    assert main([*args, "--dry-run", "--no-coastlines"]) == 0
    assert (work / "processed-dry-run.json").exists()
    assert not (work / "processed.json").exists()


def test_check_passes_when_files_are_recent_and_fails_when_stale(
    receiver: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    args = ["check", "--input-dir", str(receiver)]
    assert main([*args, "--max-age-minutes", "30"]) == 0
    assert "STALE" not in capsys.readouterr().out
    assert main([*args, "--bands", "8", "--max-age-minutes", "1"]) == 1
    assert "band 8: STALE" in capsys.readouterr().out


def test_check_fails_when_a_band_has_no_files(tmp_path: Path) -> None:
    assert main(["check", "--input-dir", str(tmp_path), "--bands", "13"]) == 1


def test_check_fails_on_a_file_dated_in_the_future(
    tmp_path: Path, receiver: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    future = time.time() + 3 * 3600
    for scan in receiver.glob("*C13*"):
        os.utime(scan, (future, future))
    assert main(["check", "--input-dir", str(receiver), "--bands", "13"]) == 1
    assert "band 13: CLOCK" in capsys.readouterr().out


@pytest.mark.parametrize("value", ["nan", "inf", "-inf", "0", "-5", "soon"])
def test_check_rejects_a_max_age_that_would_never_fail(
    receiver: Path, value: str, capsys: pytest.CaptureFixture[str]
) -> None:
    """NaN compares false with everything, so it would pass a dead receiver forever."""
    with pytest.raises(SystemExit) as raised:
        main(["check", "--input-dir", str(receiver), "--max-age-minutes", value])
    assert raised.value.code == 2
    assert "max-age-minutes" in capsys.readouterr().err


def test_check_never_prints_a_negative_age_for_slightly_future_files(
    receiver: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    soon = time.time() + 2 * 60  # inside the allowed clock skew
    for scan in receiver.glob("*C13*"):
        os.utime(scan, (soon, soon))
    assert main(["check", "--input-dir", str(receiver), "--bands", "13"]) == 0
    out = capsys.readouterr().out
    assert "arrived 0 min ago" in out
    assert "arrived -" not in out


class FakeClient:
    def __init__(self, fail: bool = False) -> None:
        self.sent: list[str] = []
        self.fail = fail

    def report_receiver_stall(self, detail: str) -> None:
        if self.fail:
            raise RuntimeError("Archive API returned HTTP 503 for /receiver-alerts")
        self.sent.append(detail)


def test_stalled_check_alerts_the_api(
    receiver: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    client = FakeClient()
    monkeypatch.setattr("gnc_collector.cli.receiver_client_from_env", lambda: client)
    args = ["check", "--input-dir", str(receiver), "--bands", "8"]
    assert main([*args, "--max-age-minutes", "1"]) == 1
    (detail,) = client.sent
    assert "band 8: newest file arrived" in detail
    assert "alert sent" in capsys.readouterr().out


def test_healthy_check_sends_no_alert(
    receiver: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = FakeClient()
    monkeypatch.setattr("gnc_collector.cli.receiver_client_from_env", lambda: client)
    assert main(["check", "--input-dir", str(receiver), "--max-age-minutes", "30"]) == 0
    assert client.sent == []


def test_alert_failure_still_fails_the_check(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(
        "gnc_collector.cli.receiver_client_from_env", lambda: FakeClient(fail=True)
    )
    assert main(["check", "--input-dir", str(tmp_path), "--bands", "13"]) == 1
    assert "could not alert the archive API" in capsys.readouterr().err


def test_check_without_api_token_still_fails_cleanly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv("WXWATCH_INGEST_TOKEN", raising=False)
    monkeypatch.delenv("WXWATCH_RECEIVER_TOKEN", raising=False)
    assert main(["check", "--input-dir", str(tmp_path), "--bands", "13"]) == 1
    assert "could not alert the archive API" in capsys.readouterr().err


def test_stall_client_prefers_the_receiver_token() -> None:
    from gnc_collector.archive import receiver_client_from_env

    env = {
        "WXWATCH_API_URL": "https://api.example.test/api/v1/wxwatch",
        "WXWATCH_RECEIVER_TOKEN": "r" * 40,
        "WXWATCH_INGEST_TOKEN": "i" * 40,
    }
    assert receiver_client_from_env(env).token == "r" * 40
    del env["WXWATCH_RECEIVER_TOKEN"]
    assert receiver_client_from_env(env).token == "i" * 40


def test_short_receiver_token_error_does_not_print_it() -> None:
    from gnc_collector.archive import ConfigurationError, receiver_client_from_env

    env = {
        "WXWATCH_API_URL": "https://api.example.test/api/v1/wxwatch",
        "WXWATCH_RECEIVER_TOKEN": "secret-short",
    }
    with pytest.raises(ConfigurationError) as caught:
        receiver_client_from_env(env)
    assert "secret-short" not in str(caught.value)
    assert "WXWATCH_RECEIVER_TOKEN" in str(caught.value)
