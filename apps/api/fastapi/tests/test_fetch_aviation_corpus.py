"""The size cap of scripts/fetch_aviation_corpus.py, with a fake HTTP transport (no network)."""

from collections.abc import Iterator

import httpx
import pytest

from scripts import fetch_aviation_corpus as fetcher

CAP = 100


def _fetch(handler: httpx.MockTransport) -> list[dict[str, object]]:
    with httpx.Client(transport=handler) as client:
        return fetcher.fetch_metars(client)


def test_a_small_response_is_read(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(fetcher, "MAX_BYTES", CAP)
    assert (
        _fetch(httpx.MockTransport(lambda _: httpx.Response(200, content=b"[]"))) == []
    )


def test_a_declared_length_over_the_cap_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(fetcher, "MAX_BYTES", CAP)

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, headers={"content-length": str(CAP + 1)}, content=b"[]"
        )

    with pytest.raises(ValueError, match="larger than"):
        _fetch(httpx.MockTransport(handler))


def test_a_stream_that_exceeds_the_cap_is_abandoned(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(fetcher, "MAX_BYTES", CAP)
    sent: list[int] = []

    def chunks() -> Iterator[bytes]:
        for _ in range(1000):
            sent.append(1)
            yield b"x" * 40

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=chunks())

    with pytest.raises(ValueError, match="larger than"):
        _fetch(httpx.MockTransport(handler))
    assert len(sent) < 10
