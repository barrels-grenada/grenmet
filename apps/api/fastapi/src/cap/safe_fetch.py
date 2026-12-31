"""Fetch a CAP document or feed from an address we have already checked.

The pinned GET itself is the kernel's ``src.webhooks_out.pinned_fetch``: it connects to the
address the public-host check returned, keeps the Host header and TLS server name,
re-encodes the URL, follows no redirect and caps the body. This wrapper turns its
refusals into ``CapImportError`` with the CAP import wording callers and the CAP desk
already show.
"""

import httpx

from src.cap.exceptions import CapImportError
from src.webhooks_out.pinned_fetch import TIMEOUT_SECONDS, Fetched, PinnedFetchError
from src.webhooks_out.pinned_fetch import fetch_pinned as _fetch_pinned

__all__ = ["TIMEOUT_SECONDS", "Fetched", "fetch_pinned"]


def _message(error: PinnedFetchError, max_bytes: int) -> str:
    messages = {
        "scheme": "only https is fetched for CAP imports",
        "no_host": "import URL has no host",
        "port": "import URL has an invalid port",
        "redirect": "redirects are not followed for CAP imports",
        "too_large": f"import exceeds {max_bytes} byte limit",
        "deadline": "source did not finish within the deadline",
        "transport": f"could not fetch source: {error.detail}",
    }
    return messages.get(error.code, "source was refused")


def _may_pass(error: PinnedFetchError) -> bool:
    """No answer, a late one, or one that says "not now": the same address may work later."""
    cause = error.__cause__
    if isinstance(cause, httpx.HTTPStatusError):
        status = cause.response.status_code
        return status >= 500 or status in {408, 425, 429}
    return error.code in {"deadline", "transport"}


async def fetch_pinned(
    client: httpx.AsyncClient,
    url: str,
    *,
    address: str | None,
    max_bytes: int,
    headers: dict[str, str] | None = None,
    allow_http: bool = False,
    total_timeout: float | None = None,
) -> Fetched:
    """GET ``url`` by connecting to ``address``. Raises ``CapImportError`` on refusal.

    Same arguments as ``src.webhooks_out.pinned_fetch.fetch_pinned``.
    """
    try:
        return await _fetch_pinned(
            client,
            url,
            address=address,
            max_bytes=max_bytes,
            headers=headers,
            allow_http=allow_http,
            total_timeout=total_timeout,
        )
    except PinnedFetchError as exc:
        raise CapImportError(
            _message(exc, max_bytes), temporary=_may_pass(exc)
        ) from exc
