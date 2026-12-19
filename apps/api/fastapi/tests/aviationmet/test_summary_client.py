"""The Anthropic call: request shape, stop reasons and the typed error chain.

A fake client replaces the SDK's; nothing here reaches the network or is billed.
"""

import logging
from types import SimpleNamespace
from typing import Any

import anthropic
import httpx2
import pytest
from pydantic import ValidationError

from src.aviationmet import summary_client
from src.aviationmet.schemas_summary import SummaryText

pytestmark = pytest.mark.asyncio

TAF = "TAF TGPY 191100Z 1912/2012 07010KT 9999 FEW020="
METAR = "METAR TGPY 191600Z 06012KT 9999 FEW018 28/23 Q1013 NOSIG="
REQUEST = httpx2.Request("POST", "https://api.anthropic.com/v1/messages")
TEXT = SummaryText(headline="Fine", now="Light winds.", next_hours=[], hazards=[])


def _response(
    *, stop_reason: str = "end_turn", parsed: object = TEXT
) -> SimpleNamespace:
    return SimpleNamespace(
        stop_reason=stop_reason,
        parsed_output=parsed,
        usage=SimpleNamespace(
            input_tokens=700,
            output_tokens=900,
            cache_read_input_tokens=512,
            cache_creation_input_tokens=0,
        ),
    )


class FakeClient:
    def __init__(self, outcome: object) -> None:
        self.outcome = outcome
        self.sent: dict[str, Any] = {}
        self.closed = False
        self.beta = SimpleNamespace(messages=SimpleNamespace(parse=self._parse))

    async def _parse(self, **kwargs: Any) -> object:
        self.sent = kwargs
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome

    async def close(self) -> None:
        self.closed = True


def _use(monkeypatch: pytest.MonkeyPatch, outcome: object) -> FakeClient:
    fake = FakeClient(outcome)
    monkeypatch.setattr(summary_client, "make_client", lambda _key: fake)
    return fake


async def _generate() -> summary_client.Generation:
    return await summary_client.generate(api_key="sk-test", taf=TAF, metar=METAR)


async def test_happy_path_sends_the_documented_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = _use(monkeypatch, _response())
    result = await _generate()
    assert result == summary_client.Generation(TEXT, "ok")
    sent = fake.sent
    assert sent["model"] == "claude-opus-5-5"
    assert sent["output_config"] == {"effort": "low"}
    assert "thinking" not in sent  # always on for this model; never disabled
    assert sent["output_format"] is SummaryText
    assert sent["betas"] == ["server-side-fallback-2026-07-01"]
    assert sent["fallbacks"] == "default"
    [block] = sent["system"]
    assert block["cache_control"] == {"type": "ephemeral"}
    assert block["text"] == summary_client.SYSTEM
    assert sent["messages"] == [
        {"role": "user", "content": f"<taf>\n{TAF}\n</taf>\n<metar>\n{METAR}\n</metar>"}
    ]
    assert fake.closed


async def test_the_fixed_instructions_carry_nothing_that_varies() -> None:
    system = summary_client.SYSTEM
    for variable in (TAF, METAR, "TGPY", "2026", "UTC+"):
        assert variable not in system


async def test_the_client_has_the_documented_timeout_and_retries() -> None:
    client = summary_client.make_client("sk-test")
    assert client.max_retries == 2
    assert client.timeout == 20.0
    await client.close()


@pytest.mark.parametrize("stop_reason", ["refusal", "max_tokens"])
async def test_a_refusal_or_cut_off_answer_is_not_read(
    monkeypatch: pytest.MonkeyPatch, stop_reason: str
) -> None:
    # parsed_output would be readable, but the stop reason is checked first.
    _use(monkeypatch, _response(stop_reason=stop_reason))
    result = await _generate()
    assert result == summary_client.Generation(None, stop_reason)


async def test_an_unparsed_answer_is_invalid(monkeypatch: pytest.MonkeyPatch) -> None:
    _use(monkeypatch, _response(parsed=None))
    assert (await _generate()).outcome == "invalid"


def _validation_error() -> ValidationError:
    try:
        SummaryText.model_validate({})
    except ValidationError as exc:
        return exc
    raise AssertionError("an empty body must not validate")


@pytest.mark.parametrize(
    ("error", "outcome", "transient"),
    [
        (
            anthropic.RateLimitError(
                "slow down",
                response=httpx2.Response(429, request=REQUEST),
                body=None,
            ),
            "rate_limit",
            True,
        ),
        (anthropic.APITimeoutError(request=REQUEST), "timeout", True),
        (anthropic.APIConnectionError(request=REQUEST), "connection", True),
        (
            anthropic.InternalServerError(
                "down", response=httpx2.Response(500, request=REQUEST), body=None
            ),
            "api_error",
            True,
        ),
        (
            anthropic.AuthenticationError(
                "bad key", response=httpx2.Response(401, request=REQUEST), body=None
            ),
            "api_error",
            False,
        ),
        (_validation_error(), "invalid", False),
    ],
)
async def test_a_provider_error_gives_no_summary_and_never_raises(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    error: Exception,
    outcome: str,
    transient: bool,
) -> None:
    fake = _use(monkeypatch, error)
    with caplog.at_level(logging.INFO):
        result = await _generate()
    assert result == summary_client.Generation(None, outcome, transient=transient)
    assert fake.closed
    logged = " ".join(record.getMessage() for record in caplog.records)
    assert TAF not in logged
    assert METAR not in logged
    assert "sk-test" not in logged


async def test_token_counts_are_logged_without_the_report(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _use(monkeypatch, _response())
    with caplog.at_level(logging.INFO):
        await _generate()
    logged = " ".join(record.getMessage() for record in caplog.records)
    assert "input=700" in logged
    assert "output=900" in logged
    assert "cache_read=512" in logged
    assert TAF not in logged
