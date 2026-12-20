"""The Anthropic call: request shape, stop reasons and the typed error chain.

A fake client replaces the SDK's; nothing here reaches the network or is billed.
"""

import logging
from types import SimpleNamespace
from typing import Any

import anthropic
import httpx2
import pytest

from src.aviationmet import summary_client
from src.aviationmet.schemas_summary import SummaryText

pytestmark = pytest.mark.asyncio

TAF = "TAF TGPY 191100Z 1912/2012 07010KT 9999 FEW020="
METAR = "METAR TGPY 191600Z 06012KT 9999 FEW018 28/23 Q1013 NOSIG="
REQUEST = httpx2.Request("POST", "https://api.anthropic.com/v1/messages")
TEXT = SummaryText(headline="Fine", now="Light winds.", next_hours=[], hazards=[])


def _response(
    *, stop_reason: str = "end_turn", text: str | None = None
) -> SimpleNamespace:
    body = TEXT.model_dump_json() if text is None else text
    return SimpleNamespace(
        stop_reason=stop_reason,
        content=[
            SimpleNamespace(type="thinking", text=None),
            SimpleNamespace(type="text", text=body),
        ],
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
        self.beta = SimpleNamespace(messages=SimpleNamespace(create=self._create))

    async def _create(self, **kwargs: Any) -> object:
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
    assert sent["output_config"]["effort"] == "low"
    assert sent["output_config"]["format"]["type"] == "json_schema"
    assert "headline" in sent["output_config"]["format"]["schema"]["properties"]
    assert "thinking" not in sent  # always on for this model; never disabled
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


async def test_the_client_has_the_documented_timeout_and_no_hidden_retries() -> None:
    client = summary_client.make_client("sk-test")
    # Zero retries: the daily cap counts attempts, so the SDK makes none of its own.
    assert client.max_retries == 0
    assert client.timeout == 20.0
    await client.close()


async def test_the_key_is_explicit_and_the_environment_is_not_consulted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-stray")
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "stray-token")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "https://elsewhere.invalid")
    client = summary_client.make_client("sk-ours")
    assert client.api_key == "sk-ours"
    assert client.auth_token is None
    assert client.base_url.scheme == "https"
    assert client.base_url.host == "api.anthropic.com"
    assert client.credentials is None  # no CLI profile or federation
    await client.close()


@pytest.mark.parametrize("stop_reason", ["refusal", "max_tokens"])
async def test_a_refusal_or_cut_off_answer_is_not_read(
    monkeypatch: pytest.MonkeyPatch, stop_reason: str
) -> None:
    # The text would be unparseable JSON, but the stop reason is checked first and
    # is what is reported (not "invalid").
    _use(monkeypatch, _response(stop_reason=stop_reason, text='{"headline": "Fi'))
    assert await _generate() == summary_client.Generation(None, stop_reason)


@pytest.mark.parametrize("text", ["not json", "{}", '{"headline": 1}', None])
async def test_an_unreadable_answer_is_invalid(
    monkeypatch: pytest.MonkeyPatch, text: str | None
) -> None:
    response = _response(text=text or "")
    if text is None:
        response.content = [SimpleNamespace(type="thinking", text=None)]
    _use(monkeypatch, response)
    assert (await _generate()).outcome == "invalid"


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
        # Any other SDK error (the base class) is caught too.
        (anthropic.AnthropicError("something else"), "api_error", False),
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
