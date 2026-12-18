"""The endpoint ledger recorder, comparison and allowlist (issue #3062)."""

import json
from collections.abc import Generator
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from src.main import app
from tests import endpoint_ledger as ledger
from tests.endpoint_ledger import (
    EndpointRecorder,
    compare,
    compare_partial,
    load_allowlist,
    load_ledgers,
    module_of,
    openapi_operations,
    render_allowlist,
    render_failures,
    render_partial_failures,
    render_report,
)

OPS = {("GET", "/api/a/x"), ("POST", "/api/a/x"), ("GET", "/api/b/y")}


def test_a_new_route_without_a_test_fails_the_check() -> None:
    result = compare(OPS, {("GET", "/api/a/x")}, set())
    assert not result.ok
    assert result.new_uncovered == {("POST", "/api/a/x"), ("GET", "/api/b/y")}
    assert "POST /api/a/x" in render_failures(result)


def test_an_allowlisted_operation_that_is_now_covered_fails_the_check() -> None:
    result = compare(OPS, OPS, {("GET", "/api/b/y")})
    assert result.stale == {("GET", "/api/b/y")}
    assert not result.ok
    assert "delete them from" in render_failures(result)


def test_an_allowlist_entry_for_a_removed_route_fails_the_check() -> None:
    result = compare(OPS, {("GET", "/api/a/x")}, {("GET", "/api/gone")})
    assert result.unknown == {("GET", "/api/gone")}
    assert not result.ok


def test_listed_uncovered_operations_pass() -> None:
    result = compare(OPS, {("GET", "/api/a/x")}, OPS - {("GET", "/api/a/x")})
    assert result.ok
    assert render_failures(result) == ""


def test_report_counts_per_module_and_lists_one_module() -> None:
    result = compare(OPS, {("GET", "/api/a/x")}, set())
    text = render_report(result)
    assert text.splitlines()[1].split() == ["a", "1", "1"]
    assert text.splitlines()[-1].split() == ["total", "1", "2"]
    detail = render_report(result, "a")
    assert "uncovered: POST /api/a/x" in detail
    assert "covered:   GET /api/a/x" in detail
    assert "b" not in [line.split()[0] for line in detail.splitlines()[1:-1]]


def test_module_of_strips_the_api_prefix() -> None:
    assert module_of("/api/cap/alerts/{id}") == "cap"
    assert module_of("/api/v1/hr/x") == "hr"
    assert module_of("/") == "(root)"


def test_ledger_files_combine_and_the_allowlist_round_trips(tmp_path: Path) -> None:
    (tmp_path / "ledger-1.json").write_text(json.dumps(["GET /api/a/x"]))
    (tmp_path / "ledger-2.json").write_text(
        json.dumps(["POST /api/a/x", "GET /api/a/x"])
    )
    assert load_ledgers(tmp_path) == {("GET", "/api/a/x"), ("POST", "/api/a/x")}
    listed = tmp_path / "allow.txt"
    listed.write_text(render_allowlist({("POST", "/z"), ("GET", "/a")}))
    assert load_allowlist(listed) == {("POST", "/z"), ("GET", "/a")}
    lines = render_allowlist(OPS).splitlines()[2:]
    assert lines == sorted(lines, key=lambda line: line.split(" ", 1)[::-1])


def test_the_allowlist_names_only_existing_operations() -> None:
    unknown = load_allowlist() - openapi_operations(app.openapi())
    assert unknown == set(), f"Allowlisted operations that no longer exist: {unknown}"


@pytest.fixture
def recorder(tmp_path: Path) -> Generator[EndpointRecorder]:
    recording = EndpointRecorder(tmp_path)
    recording.install()
    try:
        yield recording
    finally:
        recording.uninstall()


async def _call(method: str, path: str) -> int:
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return (await client.request(method, path)).status_code


async def test_recorder_counts_a_matched_route_even_when_it_answers_4xx(
    recorder: EndpointRecorder,
) -> None:
    route = next(
        (method, path)
        for method, path in sorted(openapi_operations(app.openapi()))
        if method == "POST" and "{" not in path and path.startswith("/api/v1/auth")
    )
    # No credentials and no body: the route answers 401, 403 or 422, and still counts.
    assert await _call(*route) in {401, 403, 422}
    assert route in recorder.recorded


async def test_recorder_ignores_unmatched_paths_and_wrong_methods(
    recorder: EndpointRecorder,
) -> None:
    assert await _call("GET", "/api/definitely-not-a-route") == 404
    assert recorder.recorded == set()
    # The route exists for GET only: a DELETE is refused with 405 and does not count.
    assert await _call("DELETE", "/api/v1/utils/health-check/") == 405
    assert recorder.recorded == set()


async def test_recorder_ignores_other_applications(
    recorder: EndpointRecorder,
) -> None:
    other = FastAPI()

    @other.get("/api/other")
    async def other_route() -> dict[str, str]:
        return {}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=other), base_url="http://test"
    ) as client:
        assert (await client.get("/api/other")).status_code == 200
    assert recorder.recorded == set()


async def test_recorder_skips_sweep_files(recorder: EndpointRecorder) -> None:
    recorder._current_file = next(iter(ledger.SWEEP_FILES))
    await _call("GET", "/api/v1/utils/health-check/")
    assert recorder.recorded == set()


BASE = {("GET", "/api/a/x"), ("GET", "/api/b/y")}


def test_partial_fails_on_a_stale_allowlist_entry_that_ran_tests_hit() -> None:
    result = compare_partial(OPS, OPS, {("GET", "/api/b/y")}, {("GET", "/api/b/y")})
    assert result.stale == {("GET", "/api/b/y")}
    assert not result.ok
    assert "delete them from" in render_partial_failures(result)


def test_partial_fails_on_a_new_operation_that_is_neither_hit_nor_listed() -> None:
    # POST /api/a/x is new (absent from BASE) and no test that ran called it.
    result = compare_partial(OPS, BASE, {("GET", "/api/a/x")}, set())
    assert result.new_unlisted == {("POST", "/api/a/x")}
    assert not result.ok
    assert "POST /api/a/x" in render_partial_failures(result)


def test_partial_accepts_a_new_operation_that_is_hit_or_allowlisted() -> None:
    new = ("POST", "/api/a/x")
    assert compare_partial(OPS, BASE, {new}, set()).ok
    assert compare_partial(OPS, BASE, set(), {new}).ok


def test_partial_ignores_old_operations_the_run_did_not_hit() -> None:
    # Nothing was hit, and the unhit routes are old or allowlisted: no false positive.
    result = compare_partial(OPS, OPS, set(), {("GET", "/api/b/y")})
    assert result.ok
    assert render_partial_failures(result) == ""


def test_partial_cli_runs_against_a_base_schema(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    base = tmp_path / "base.json"
    base.write_text(json.dumps(app.openapi()))
    # Same schema as the base and an empty ledger: nothing is new, nothing is stale.
    assert (
        ledger.main(["check", str(tmp_path), "--partial", "--base-openapi", str(base)])
        == 0
    )
    assert "partial" in capsys.readouterr().out
