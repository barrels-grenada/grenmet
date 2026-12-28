import logging
import re
import smtplib
import threading
import time
import unicodedata
from collections import Counter
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr
from enum import Enum
from functools import partial
from pathlib import Path
from typing import Any, NamedTuple, cast

import anyio
import anyio.to_thread
import httpx
import requests
import resend
from anyio.lowlevel import RunVar
from jinja2 import Template
from resend.exceptions import (
    ApplicationError,
    InvalidApiKeyError,
    MissingApiKeyError,
    MissingRequiredFieldsError,
    RateLimitError,
    ResendError,
    ValidationError,
)
from resend.http_client import HTTPClient

from src import provider_health, recipients
from src.config import settings
from src.email_config import email_settings

logger = logging.getLogger(__name__)

# A hung SMTP server must not hold a caller (and any lock it holds) indefinitely.
SMTP_TIMEOUT_SECONDS = 10.0
# The same bound for Resend (the SDK default is 30 s). Connect and read timeout.
RESEND_TIMEOUT_SECONDS = 10
# Sends running at once per event loop (``run_send``). Their threads come from the
# shared pool that password hashing and S3 also use, so a hung provider can hold at
# most this many of them.
MAX_CONCURRENT_SENDS = 8
# How long ``run_send`` waits for a free slot (without holding a thread) before
# giving up with EmailBusyError.
SEND_SLOT_WAIT_SECONDS = 5.0
# Resend answers 409 with this type when an idempotency key was already used by a
# successful send with a different body (a retry re-rendered by the fallback, or a
# grouped notification whose text changed). Failed sends are not stored, so the
# mail was accepted the first time.
RESEND_IDEMPOTENCY_REUSED = "invalid_idempotent_request"
# Prefixes callers use for idempotency keys (src/notifications); logged as key_kind.
IDEMPOTENCY_KEY_KINDS = frozenset({"notification-delivery", "outbound-email", "outbox"})

# The whole send, request to last byte of the answer (#2065). The timeout above is per
# socket operation, so a server that answers a byte at a time never trips it; this cap
# does. Expiry fails the send as ``HttpClientError``, which the outbox retries.
RESEND_TOTAL_DEADLINE_SECONDS = 20.0
_RESEND_CHUNK_BYTES = 8192
_send_clock = time.monotonic
_send_sleep = time.sleep
_RATE_LIMIT_WINDOW_SECONDS = 1.0


class _DeadlineRequestsClient(HTTPClient):
    """The SDK's requests client, with a total time limit on reading the answer.

    The body is read in chunks and the deadline is checked between them, so a slow
    drip ends the call (and frees the send thread) after at most the deadline plus one
    per-operation timeout. No new dependency: ``requests`` is the SDK's own."""

    def __init__(self, timeout: int, deadline_seconds: float) -> None:
        self._timeout = timeout
        self._deadline_seconds = deadline_seconds
        self._pace_lock = threading.Lock()
        self._next_send = 0.0

    def _wait_to_send(self) -> None:
        # All sends in this process use this client on worker threads. Recheck
        # after waking in case another send won the slot or received a 429.
        while True:
            with self._pace_lock:
                now = _send_clock()
                delay = self._next_send - now
                if delay <= 0:
                    self._next_send = now + 1 / email_settings.RESEND_SENDS_PER_SECOND
                    return
            _send_sleep(delay)

    def request(
        self,
        method: str,
        url: str,
        headers: Mapping[str, str],
        json: dict[str, object] | list[object] | None = None,
        files: dict[str, Any] | None = None,
        data: dict[str, str] | None = None,
    ) -> tuple[bytes, int, Mapping[str, str]]:
        self._wait_to_send()
        deadline = time.monotonic() + self._deadline_seconds
        try:
            response = requests.request(
                method=method,
                url=url,
                headers=headers,
                json=cast(Any, json) if data is None and files is None else None,
                files=files,
                data=data,
                timeout=self._timeout,
                stream=True,
            )
            try:
                if response.status_code == 429:
                    with self._pace_lock:
                        self._next_send = max(
                            self._next_send, _send_clock() + _RATE_LIMIT_WINDOW_SECONDS
                        )
                body = bytearray()
                for chunk in response.iter_content(chunk_size=_RESEND_CHUNK_BYTES):
                    body.extend(chunk)
                    if time.monotonic() > deadline:
                        raise TimeoutError("send deadline exceeded")
            finally:
                response.close()
            if time.monotonic() > deadline:
                raise TimeoutError("send deadline exceeded")
            return bytes(body), response.status_code, response.headers
        except (requests.RequestException, TimeoutError) as exc:
            # Caught by the SDK's request.perform(), which raises a retryable
            # ResendError of type "HttpClientError".
            raise RuntimeError(f"Request failed: {type(exc).__name__}") from exc


resend.default_http_client = _DeadlineRequestsClient(
    timeout=RESEND_TIMEOUT_SECONDS, deadline_seconds=RESEND_TOTAL_DEADLINE_SECONDS
)
# Other React Email renders; the card path passes a shorter timeout (email_layout).
RENDER_TIMEOUT_SECONDS = 10.0
#: Connect, write and pool limits for the render call; the read limit is the caller's
#: ``timeout_seconds``.
RENDER_CONNECT_TIMEOUT_SECONDS = 5.0

#: Suffix for business mail: "<Business> via Barrels".
VIA_SUFFIX = " via Barrels"
FROM_BARRELS_SUFFIX = " from Barrels"
MAX_DISPLAY_NAME = 60
MAX_REPLY_TO = 254
# Characters a display name may not keep: angle brackets and quotes (header
# syntax), backslash (escape), and "@" (a name must not look like an address).
_NAME_BANNED = '<>"\\@'
#: Business names containing any of these (case-insensitive, after the folding
#: below) are not used as the sender name: they would let a business pass as
#: Barrels, a government body, a bank or a support desk, or carry a web address.
#: The sender then keeps the default name. Names are folded (lookalikes, digit
#: substitutions) and split into words. A short term (3 letters, "gaa") must be
#: whole words, or end a word, or start one followed only by digits, a plural or an
#: official word: "GAA Spa", "G A A", "MyGMS", "GAAs" and "GAAOfficial" are
#: caught, "Gaanesh" and "Yoga Academy" are not. A longer term is caught inside one word ("BarrelsSpa", "Barre1s") or
#: from the start of a word across the next ones ("Bar rels", "Met Office"), but
#: not when it only straddles two unrelated words ("Rad Minimart"). A dotted term
#: ("spa.com") is matched with spaces removed. Accepted: a long term inside a
#: word still matches ("Riverbank Cafe" keeps the default name); the fallback is safe.
RESERVED_SENDER_TERMS = (
    "barrels",
    "gaa",
    "grenada airport",
    "gms",
    "met office",
    "met service",
    "meteorological",
    "official weather",
    "weather service",
    "government",
    "bank",
    "support",
    "security",
    "admin",
    "http",
    "www",
    ".com",
    ".gd",
)
# Lookalike letters (Cyrillic and Greek) folded to the Latin letter they resemble.
_CONFUSABLES = str.maketrans(
    {
        "а": "a",
        "в": "b",
        "с": "c",
        "е": "e",
        "һ": "h",
        "і": "i",
        "ј": "j",
        "к": "k",
        "м": "m",
        "н": "h",
        "о": "o",
        "р": "p",
        "ԁ": "d",
        "ԛ": "q",
        "ѕ": "s",
        "т": "t",
        "у": "y",
        "х": "x",
        "α": "a",
        "ε": "e",
        "ι": "i",
        "κ": "k",
        "ν": "v",
        "ο": "o",
        "ρ": "p",
        "τ": "t",
        "υ": "u",
        "χ": "x",
        # Latin dotless i and Cyrillic palochka.
        "ı": "i",
        "ӏ": "l",
    }
)
_SHORT_TERM = 3
_WORD_BREAK = re.compile(r"[^\w]+|_+")
# What may follow a short term inside one word and still read as that body:
# digits, a plural, another short term, or an official-sounding word.
_SHORT_TERM_TAIL = re.compile(
    r"[0-9]+|s|gaa|gms|official|gov|govt|grenada|gd|weather|met|jam|team|staff|hq"
    r"|news|jobs|info|online|ltd|alerts|updates"
)
# Digits that stand in for letters. "1" reads as l or i, so both are tried.
_DIGIT_LETTERS = {"0": "o", "3": "e", "5": "s"}


def _fold(value: str) -> str:
    """Lower-case text with compatibility forms, accents, format characters
    (zero-width and soft hyphen) and lookalike letters folded away. Spaces and
    punctuation are kept."""
    text = unicodedata.normalize("NFKC", value)
    text = unicodedata.normalize("NFKD", text)
    kept = "".join(
        char for char in text if unicodedata.category(char) not in ("Cf", "Mn")
    )
    return kept.casefold().translate(_CONFUSABLES)


def _squashed(folded: str, one: str) -> str:
    """Letters and digits only, with digits read as letters and "1" as ``one``."""
    chars = []
    for char in folded.replace("1", one):
        char = _DIGIT_LETTERS.get(char, char)
        if "a" <= char <= "z" or "0" <= char <= "9":
            chars.append(char)
    return "".join(chars)


def _words(folded: str, one: str) -> list[str]:
    """The folded name split into squashed words, empty words dropped."""
    return [
        word for part in _WORD_BREAK.split(folded) if (word := _squashed(part, one))
    ]


def _short_term_in_word(term: str, word: str) -> bool:
    """A short term inside one word: the whole word, its end ("theGAA", "MyGMS"),
    or its start followed only by digits, a plural or another official word
    ("GAAs", "GAA2", "GAAOfficial"). "Gaanesh" is not caught."""
    if word.endswith(term):
        return True
    return word.startswith(term) and bool(_SHORT_TERM_TAIL.fullmatch(word[len(term) :]))


def _term_in_words(term: str, words: list[str]) -> bool:
    """Whether a squashed ``term`` appears in ``words`` under the word rules above."""
    if len(term) <= _SHORT_TERM and any(
        _short_term_in_word(term, word) for word in words
    ):
        return True
    joined = "".join(words)
    starts, ends, offset = [], set(), 0
    for word in words:
        starts.append(offset)
        offset += len(word)
        ends.add(offset)
    for start in starts:
        if not joined.startswith(term, start):
            continue
        if len(term) > _SHORT_TERM or start + len(term) in ends:
            return True
    return len(term) > _SHORT_TERM and any(term in word for word in words)


def _raw_words(folded: str) -> list[str]:
    """The folded name split into words of plain letters and digits, digits kept
    as digits (so "GMS1" keeps its 1)."""
    return [
        word
        for part in _WORD_BREAK.split(folded)
        if (word := re.sub(r"[^a-z0-9]", "", part))
    ]


def _is_reserved(name: str) -> bool:
    # A capital I is also read as l ("BarreIs"); casefolding alone would make it i.
    variants = {_fold(name), _fold(name.replace("I", "l"))}
    for folded in variants:
        spaced_out = re.sub(r"\s", "", folded)
        word_forms = [_words(folded, "l"), _words(folded, "i"), _raw_words(folded)]
        for term in RESERVED_SENDER_TERMS:
            if "." in term:
                if term in spaced_out:
                    return True
            elif any(
                _term_in_words(_squashed(term, "l"), words) for words in word_forms
            ):
                return True
    return False


_REPLY_TO = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")


@dataclass
class EmailData:
    html_content: str
    subject: str
    #: The plain-text part, when the render service sends one.
    text_content: str | None = None


class SenderIdentity(NamedTuple):
    """The display name and Reply-To a business mail carries. ``None`` keeps the
    configured sender (the From address is never changed)."""

    from_name: str | None = None
    reply_to: str | None = None


# ── Sender identity ───────────────────────────────────────────────────────────


def _display_name(value: str | None, limit: int = MAX_DISPLAY_NAME) -> str:
    """``value`` as a safe display name: control and format characters, angle
    brackets, quotes, backslash and "@" become spaces; whitespace is collapsed and
    the length capped. Business-controlled text goes through here."""
    spaced = "".join(
        " " if unicodedata.category(char)[0] == "C" or char in _NAME_BANNED else char
        for char in value or ""
    )
    collapsed = " ".join(spaced.split())
    # An RFC 2047 encoded word (=?charset?enc?text?=) in a name would be decoded
    # by mail apps into text they show as a sender; a space breaks the marker.
    neutral = collapsed.replace("=?", "= ?").replace("?=", "? =")
    return neutral[:limit].strip()


def sender_header(from_name: str | None) -> str:
    """The From header: the cleaned name, or the configured default when none is
    given, with the verified sending address. ``formataddr`` quotes the name
    where it must be, so no name can add a header or a second address."""
    name = _display_name(from_name)
    if not name:
        # The configured default is used verbatim, as before: it is our own
        # setting, not business text, so it is not cleaned or re-quoted.
        return f"{email_settings.EMAILS_FROM_NAME} <{email_settings.EMAILS_FROM_EMAIL}>"
    return formataddr((name, str(email_settings.EMAILS_FROM_EMAIL)))


def business_sender_name(business: str) -> str:
    """The display name "<Business> via Barrels". The business part is cut so the
    suffix survives. Empty when the business has no usable name, or when its name
    holds a reserved term (the default sender is used instead)."""
    base = _display_name(business, MAX_DISPLAY_NAME - len(VIA_SUFFIX))
    if not base:
        return ""
    if _is_reserved(base):
        logger.warning("Business name not used as sender: reserved term")
        return ""
    return f"{base}{VIA_SUFFIX}"


def staff_sender_name(first_name: str | None) -> str | None:
    """The display name "<First> from Barrels" for a personal letter from a Barrels
    staff member (#2269). Only the first name is used: the text is cleaned like any
    display name, cut at its first space, and the suffix survives the length cap.
    A first name holding a reserved term ("Support", "Security", "GMS", "Barrels";
    the same check, with look-alike folding, as :func:`business_sender_name`) or no
    usable name gives None, so the default sender is used."""
    first = _display_name(first_name, MAX_DISPLAY_NAME - len(FROM_BARRELS_SUFFIX))
    first = first.split(" ", 1)[0]
    if not first:
        return None
    if _is_reserved(first):
        logger.warning("Staff name not used as sender: reserved term")
        return None
    return f"{first}{FROM_BARRELS_SUFFIX}"


def staff_reply_to(value: str | None) -> str | None:
    """``value`` when it is one plain address on the platform's own sending domain
    (the domain of ``EMAILS_FROM_EMAIL``), else None. A staff Reply-To is
    unverified text, so an external address is dropped, as ``verified_reply_to``
    drops an unverified one."""
    address = safe_reply_to(value)
    own = str(email_settings.EMAILS_FROM_EMAIL or "").rpartition("@")[2].lower()
    if address is None or not own:
        return None
    if address.rpartition("@")[2].lower() != own:
        logger.warning("Staff Reply-To dropped: not on the platform's own domain")
        return None
    return address


def staff_sender_identity(
    first_name: str | None, reply_to: str | None
) -> SenderIdentity:
    """Sender identity for a staff letter: "<First> from Barrels" with the staff
    member's own Reply-To (own domain only), so a reply reaches that person. An
    unusable or reserved name, or an outside address, is dropped (the configured
    sender / no Reply-To), never raised."""
    return SenderIdentity(
        from_name=staff_sender_name(first_name),
        reply_to=staff_reply_to(reply_to),
    )


def safe_reply_to(value: str | None) -> str | None:
    """``value`` when it is one plain email address, else None. A rejected value is
    logged without the address."""
    candidate = (value or "").strip()
    if (
        not candidate
        or len(candidate) > MAX_REPLY_TO
        or not _REPLY_TO.fullmatch(candidate)
    ):
        if candidate:
            logger.warning("Reply-To rejected: not a plain email address")
        return None
    return candidate


# ── Sending ───────────────────────────────────────────────────────────────────


def _key_kind(idempotency_key: str | None) -> str:
    """The key's prefix (``notification-delivery``, ``outbound-email``, ``outbox``),
    never its id, so it is safe to log."""
    kind = (idempotency_key or "").partition("/")[0]
    return kind if kind in IDEMPOTENCY_KEY_KINDS else "other"


def _resend_send(
    params: resend.Emails.SendParams, idempotency_key: str | None
) -> str | None:
    """Send through Resend; the email id, or None when the key was already used."""
    if not idempotency_key:
        return str(resend.Emails.send(params).get("id"))
    try:
        result = resend.Emails.send(params, {"idempotency_key": idempotency_key})
    except ResendError as exc:
        if exc.error_type != RESEND_IDEMPOTENCY_REUSED:
            raise
        return None
    return str(result.get("id"))


def send_email(
    *,
    email_to: str,
    kind: recipients.EmailKind | None = None,
    subject: str = "",
    html_content: str = "",
    headers: dict[str, str] | None = None,
    text_content: str | None = None,
    from_name: str | None = None,
    reply_to: str | None = None,
    idempotency_key: str | None = None,
) -> None:
    """Send an email via Resend (primary) or SMTP fallback (local dev / Mailpit).

    Resend is used when ``RESEND_API_KEY`` is configured.
    SMTP is the fallback for local development with Mailpit.
    ``headers`` adds extra message headers (list mail: ``List-Unsubscribe``).
    ``text_content`` is an optional plain-text part sent beside the HTML; without
    it the message is HTML only, as before. ``from_name`` replaces the sender's
    display name and ``reply_to`` sets the Reply-To address (both optional; the
    defaults are the configured sender). ``idempotency_key`` (1 to 256 characters,
    Resend only) makes a retry within 24 hours of an accepted send a no-op, so a
    send that timed out after Resend took it is not delivered twice.

    Blocking: call it from async code through :func:`run_send`. Never log the
    address or the subject (the sign-in code email's subject starts with the code).
    """
    if recipients.held(kind, email=email_to):
        logger.info(recipients.HELD)
        return
    if not email_settings.emails_enabled:
        raise RuntimeError(
            "Email is not configured: set RESEND_API_KEY or SMTP_HOST + EMAILS_FROM_EMAIL"
        )
    # Never log a subject: the sign-in code email's subject starts with the code.

    from_address = sender_header(from_name)
    reply = safe_reply_to(reply_to)

    # ── Resend (production / staging) ──────────────────────────────────────────
    if email_settings.RESEND_API_KEY:
        resend.api_key = email_settings.RESEND_API_KEY
        params: resend.Emails.SendParams = {
            "from": from_address,
            "to": [email_to],
            "subject": subject,
            "html": html_content,
        }
        if headers:
            params["headers"] = dict(headers)
        if text_content:
            params["text"] = text_content
        if reply:
            params["reply_to"] = reply
        try:
            try:
                email_id = _resend_send(params, idempotency_key)
            except ResendError as exc:
                # Direct mail (no key) has no queue behind it: try once more after
                # the pace's pause. Queued mail is retried by the outbox.
                if idempotency_key or not is_short_rate_limit(exc):
                    raise
                email_id = _resend_send(params, idempotency_key)
        except (ResendError, httpx.HTTPError, OSError) as exc:
            if classify_send_failure(exc) is SendFailure.PERMANENT:
                # Resend refusing one message is the provider working, not
                # failing: no provider warning, and it ends a failure streak like
                # a success, because the provider answered (and correctly).
                # The caller logs the refusal (``email.refused``).
                provider_health.record_success("resend", "send")
            else:
                provider_health.record_failure("resend", "send", exc)
            raise
        provider_health.record_success("resend", "send")
        if email_id is None:
            # Treated as sent on the reading that Resend keeps keys only for
            # accepted sends; WARNING so a wrong reading shows up in Sentry Logs.
            logger.warning(
                "Resend refused a reused idempotency key; treating the email as sent",
                extra={
                    "area": "email.resend_idempotent_replay",
                    "event": "resend_idempotent_replay",
                    "key_kind": _key_kind(idempotency_key),
                },
            )
        else:
            logger.info("Email sent via Resend (id=%s)", email_id)
        return

    # ── SMTP fallback (local dev / Mailpit) ────────────────────────────────────
    if not email_settings.SMTP_HOST or not email_settings.SMTP_PORT:
        raise ValueError(
            "No email provider configured: set RESEND_API_KEY or SMTP_HOST"
        )

    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = from_address
    msg["To"] = email_to
    if reply:
        msg["Reply-To"] = reply
    for name, value in (headers or {}).items():
        msg[name] = value
    if text_content:
        msg.attach(MIMEText(text_content, "plain"))
    msg.attach(MIMEText(html_content, "html"))

    if email_settings.SMTP_SSL:
        server: smtplib.SMTP = smtplib.SMTP_SSL(
            email_settings.SMTP_HOST,
            email_settings.SMTP_PORT,
            timeout=SMTP_TIMEOUT_SECONDS,
        )
    else:
        server = smtplib.SMTP(
            email_settings.SMTP_HOST,
            email_settings.SMTP_PORT,
            timeout=SMTP_TIMEOUT_SECONDS,
        )
        if email_settings.SMTP_TLS:
            server.starttls()

    if (
        email_settings.SMTP_USER
        and email_settings.SMTP_PASSWORD
        and email_settings.SMTP_HOST != "mailcatcher"
    ):
        server.login(email_settings.SMTP_USER, email_settings.SMTP_PASSWORD)

    server.send_message(msg)
    server.quit()
    logger.info("Email sent via SMTP")


class EmailBusyError(RuntimeError):
    """Every send slot stayed busy for ``SEND_SLOT_WAIT_SECONDS``."""


# ── Send failures: give up, retry, or fix the configuration ───────────────────


class SendFailure(str, Enum):
    """What a failed send means for whoever owns the retry."""

    #: The provider refused this one message or its recipient and will refuse it
    #: every time (a bad address, a missing field): fail it once, never retry.
    #: An allow-list: see ``classify_send_failure``.
    PERMANENT = "permanent"
    #: The provider or the network was not ready (timeout, connection error, 429,
    #: 5xx, every send slot busy), or the failure is unknown: retry as before.
    RETRYABLE = "retryable"
    #: Our own setup is wrong (API key, sending domain, From address), or the
    #: provider refused the request for a reason that is not on the permanent
    #: allow-list and so may be systemic. It is retried, and it stays at error
    #: level because someone must notice.
    CONFIGURATION = "configuration"


# Resend ``name`` values that blame our setup, whatever the status code: the API
# key (401 and 403, and 400 for a malformed one) and our own From address.
_RESEND_CONFIGURATION_TYPES = frozenset(
    {
        "missing_api_key",
        "invalid_api_key",
        "invalid_api_Key",
        "restricted_api_key",
        "invalid_from_address",
    }
)
# ``name`` values that mean the provider or the path to it failed, whatever the
# status: the SDK reports its own timeouts and connection errors as
# ``HttpClientError`` and a non-JSON answer (a proxy's error page) as
# ``application_error``.
_RESEND_TRANSIENT_TYPES = frozenset(
    {
        "application_error",
        "internal_server_error",
        "HttpClientError",
        "InternalServerError",
    }
)
# Resend ``name`` values, besides the ``ValidationError`` and
# ``MissingRequiredFieldsError`` classes, that are about this one message.
_RESEND_MESSAGE_TYPES = frozenset({"invalid_attachment"})
_HTTP_BAD_REQUEST = 400
_HTTP_UNPROCESSABLE = 422
_HTTP_UNAUTHORIZED = 401
_HTTP_FORBIDDEN = 403
# 408 timeout, 409 the same idempotency key still in flight, 429 rate or quota.
_HTTP_RETRYABLE_REFUSALS = frozenset({408, 409, 429})
_HTTP_CLIENT_ERRORS = range(400, 500)


def is_mail_provider_error(error: BaseException) -> bool:
    """True when ``error``, or an error it was raised from, came from the mail
    provider (a Resend API answer, or an SMTP reply): its message can quote the
    recipient address, so log the class only, never the text or a traceback.
    The one test for this, so callers such as the outbox need not know the SDK."""
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        if isinstance(current, ResendError | smtplib.SMTPException):
            return True
        seen.add(id(current))
        current = current.__cause__ or current.__context__
    return False


def _resend_status(error: ResendError) -> int | None:
    try:
        return int(error.code)
    except TypeError, ValueError:
        return None


def is_rate_limited(error: BaseException) -> bool:
    """The provider asked us to stop sending mail, including other recipients."""
    return isinstance(error, RateLimitError) or (
        isinstance(error, ResendError) and _resend_status(error) == 429
    )


def is_provider_failure(error: BaseException) -> bool:
    """The provider did not take this mail for a reason that will meet the next one too:
    it is down, asks us to slow down, or refuses our setup."""
    return (
        isinstance(error, ResendError)
        and classify_send_failure(error) is not SendFailure.PERMANENT
    )


def is_short_rate_limit(error: BaseException) -> bool:
    """Too many requests a second: it clears by itself. A used-up daily or monthly
    quota does not, so it is not one of these."""
    return (
        isinstance(error, ResendError)
        and getattr(error, "error_type", None) == "rate_limit_exceeded"
    )


def classify_send_failure(error: BaseException) -> SendFailure:
    """Whether a failed :func:`send_email` can succeed on a retry. The one place
    that decides: the outbox handlers, the legacy drains and the request-time
    senders all read it (#2727).

    Permanent is an allow-list of three: a ``ValidationError``
    (``validation_error``) at 400 or 422, and at 422 only a
    ``MissingRequiredFieldsError`` (``missing_required_field``) or
    ``invalid_attachment``. Every other 4xx (404, 405, 413, 451,
    ``invalid_parameter``, a 400 of the last two, a name or code added later) is a
    configuration fault: retried and loud, so a systemic refusal can never turn
    all mail into quiet one-line warnings. Anything that is not a Resend API
    answer (timeouts, connection errors, EmailBusyError, SMTP, render failures,
    unknown errors) is retryable, as it always was. Never log or store
    ``str(error)``: a refusal quotes the address.
    """
    if not isinstance(error, ResendError):
        return SendFailure.RETRYABLE
    status = _resend_status(error)
    if (
        isinstance(error, MissingApiKeyError | InvalidApiKeyError)
        or error.error_type in _RESEND_CONFIGURATION_TYPES
        # A 401 or 403 is about who is asking, never about this message: a
        # ``validation_error`` here is an unverified sending domain or a test key.
        or status in (_HTTP_UNAUTHORIZED, _HTTP_FORBIDDEN)
    ):
        return SendFailure.CONFIGURATION
    if (
        isinstance(error, RateLimitError | ApplicationError)
        or error.error_type in _RESEND_TRANSIENT_TYPES
        or status in _HTTP_RETRYABLE_REFUSALS
    ):
        return SendFailure.RETRYABLE
    if isinstance(error, ValidationError):
        if status in (_HTTP_BAD_REQUEST, _HTTP_UNPROCESSABLE):
            return SendFailure.PERMANENT
    elif status == _HTTP_UNPROCESSABLE and (
        isinstance(error, MissingRequiredFieldsError)
        or error.error_type in _RESEND_MESSAGE_TYPES
    ):
        return SendFailure.PERMANENT
    if status in _HTTP_CLIENT_ERRORS:
        return SendFailure.CONFIGURATION
    return SendFailure.RETRYABLE


# One limiter per event loop (the API's, the worker's, each test's).
_send_slots: RunVar[anyio.CapacityLimiter] = RunVar("email_send_slots")


def _slots() -> anyio.CapacityLimiter:
    try:
        return _send_slots.get()
    except LookupError:
        limiter = anyio.CapacityLimiter(MAX_CONCURRENT_SENDS)
        _send_slots.set(limiter)
        return limiter


# Sends the provider accepted in this process; the outbox drain reads it.
send_counts: Counter[str] = Counter()


async def run_send(
    send: Callable[..., None],
    /,
    *,
    before_send: Callable[[], Awaitable[bool]] | None = None,
    **kwargs: Any,
) -> None:
    """Run the blocking ``send`` (normally :func:`send_email`) on a worker thread.

    At most ``MAX_CONCURRENT_SENDS`` run at once, so a slow or hung provider cannot
    take every thread of the shared pool. A caller waits for a slot on the event
    loop, not on a thread, for at most ``SEND_SLOT_WAIT_SECONDS``, then gets
    EmailBusyError and nothing is sent. Callers pass their own ``send`` name so
    tests can replace it per module.
    ``before_send`` can stop a send after the wait for a slot.
    """
    slots = _slots()
    borrower = object()
    try:
        with anyio.fail_after(SEND_SLOT_WAIT_SECONDS):
            await slots.acquire_on_behalf_of(borrower)
    except TimeoutError as exc:
        raise EmailBusyError("Every email send slot is busy") from exc
    try:
        if before_send is not None and not await before_send():
            return
        await anyio.to_thread.run_sync(partial(send, **kwargs))
        send_counts["accepted"] += 1
    finally:
        slots.release_on_behalf_of(borrower)


# ── React Email remote rendering ──────────────────────────────────────────────


async def render_remote(
    template: str,
    props: dict[str, Any],
    *,
    timeout_seconds: float = RENDER_TIMEOUT_SECONDS,
) -> EmailData:
    """Call the web-auth Next.js render endpoint to get React Email HTML.

    ``timeout_seconds`` bounds the call in seconds. Raises httpx.HTTPStatusError on
    non-2xx responses.
    """
    if not email_settings.EMAIL_RENDER_URL:
        raise RuntimeError("EMAIL_RENDER_URL is not configured")

    url = f"{email_settings.EMAIL_RENDER_URL.rstrip('/')}/api/email/render"
    headers = {"x-email-render-secret": email_settings.EMAIL_RENDER_SECRET or ""}

    render_timeout = httpx.Timeout(
        connect=min(RENDER_CONNECT_TIMEOUT_SECONDS, timeout_seconds),
        read=timeout_seconds,
        write=min(RENDER_CONNECT_TIMEOUT_SECONDS, timeout_seconds),
        pool=min(RENDER_CONNECT_TIMEOUT_SECONDS, timeout_seconds),
    )
    async with httpx.AsyncClient(timeout=render_timeout) as client:
        response = await client.post(
            url,
            json={"template": template, "props": props},
            headers=headers,
            timeout=render_timeout,
        )
        response.raise_for_status()

    data = response.json()
    return EmailData(
        html_content=data["html"],
        subject=data["subject"],
        text_content=data.get("text"),
    )


# ── Jinja2 fallback ───────────────────────────────────────────────────────────


def _render_jinja2(*, template_name: str, context: dict[str, Any]) -> str:
    """Render a Jinja2 HTML email template from the email-templates/build directory."""
    template_str = (
        Path(__file__).parent.parent / "email-templates" / "build" / template_name
    ).read_text()
    return str(Template(template_str).render(context))


# Keep the old name available for any code that imports it directly.
render_email_template = _render_jinja2


# ── Email generators ──────────────────────────────────────────────────────────


def generate_test_email(email_to: str) -> EmailData:
    """Generate a test email payload (always uses Jinja2)."""
    subject = f"{settings.PROJECT_NAME} - Test email"
    html_content = _render_jinja2(
        template_name="test_email.html",
        context={"project_name": settings.PROJECT_NAME, "email": email_to},
    )
    return EmailData(html_content=html_content, subject=subject)


async def generate_reset_password_email(
    email_to: str, email: str, token: str
) -> EmailData:
    """Generate a password reset email.

    Uses React Email (via the web-auth render endpoint) when EMAIL_RENDER_URL is
    configured; falls back to the Jinja2 template for local dev without the
    render service.
    """
    base = settings.FRONTEND_HOST or ""
    reset_link = f"{base.rstrip('/')}/reset-password?token={token}" if base else ""

    if email_settings.EMAIL_RENDER_URL:
        try:
            return await render_remote(
                "reset-password",
                {
                    "projectName": settings.PROJECT_NAME,
                    "username": email,
                    "resetLink": reset_link,
                    "validHours": email_settings.EMAIL_RESET_TOKEN_EXPIRE_HOURS,
                },
            )
        except Exception:
            logger.exception(
                "React Email render failed for reset-password, falling back to Jinja2"
            )

    # Jinja2 fallback
    subject = f"{settings.PROJECT_NAME} - Password recovery for user {email}"
    html_content = _render_jinja2(
        template_name="reset_password.html",
        context={
            "project_name": settings.PROJECT_NAME,
            "username": email,
            "email": email_to,
            "valid_hours": email_settings.EMAIL_RESET_TOKEN_EXPIRE_HOURS,
            "link": reset_link,
        },
    )
    return EmailData(html_content=html_content, subject=subject)


async def generate_new_account_email(
    email_to: str, username: str, first_name: str = ""
) -> EmailData:
    """Generate a welcome / new-account email.

    Uses React Email when EMAIL_RENDER_URL is configured; falls back to Jinja2.
    ``first_name`` is used in the React Email greeting; it defaults to ``username``
    when not supplied (e.g. when called from the superuser-only create-user endpoint).
    """
    base = settings.FRONTEND_HOST or ""
    sign_in_link = base.rstrip("/") if base else ""

    if email_settings.EMAIL_RENDER_URL:
        try:
            return await render_remote(
                "welcome",
                {
                    "projectName": settings.PROJECT_NAME,
                    "firstName": first_name or username,
                    "username": username,
                    "email": email_to,
                    "signInLink": sign_in_link,
                },
            )
        except Exception:
            logger.exception(
                "React Email render failed for welcome, falling back to Jinja2"
            )

    # Jinja2 fallback
    subject = f"{settings.PROJECT_NAME} - New account for user {username}"
    html_content = _render_jinja2(
        template_name="new_account.html",
        context={
            "project_name": settings.PROJECT_NAME,
            "username": username,
            "email": email_to,
            "link": sign_in_link,
        },
    )
    return EmailData(html_content=html_content, subject=subject)
