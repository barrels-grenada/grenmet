"""The kernel signed-token helper, and proof that every token already in the wild
(printed QR labels, tickets, emailed links) still verifies after the callers moved
onto it. The ``GOLD_*`` strings were produced by the code before the move."""

import hashlib
import hmac
import uuid
from datetime import timedelta
from typing import Any

import pytest
from pydantic import SecretStr

from src.auth.config import auth_settings
from src.bookings import manage_link
from src.events import tickets
from src.events.exceptions import EventsConflict
from src.janitorial.work import problems
from src.janitorial.work import qr as area_qr
from src.rewards_gamification import qr as venue_qr
from src.utils import signed_token
from tests.naive_time import naive_utc

SECRET = "golden-secret-for-signed-token-tests-0001"
BOOKING = uuid.UUID("11111111-2222-3333-4444-555555555555")
ENDS = naive_utc(2026, 12, 20, 10, 0)
VENUE = uuid.UUID("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")

GOLD_TICKET = "BT1.ABCDEFGHJK.fw3wrmfzXiwBnP6P"
GOLD_AREA = "v1.GND-A0010.K9lYe-mQEe-JHzgE"
GOLD_MANAGE = "v1.11111111222233334444555555555555.1798365600.-5gfhxPlI_O2Asd1KcUz3Q"
GOLD_REBOOK = "v1.11111111222233334444555555555555.1798365600.CTWnuyCTdRX5-OlrT4w6qw"
GOLD_WAITLIST = "v1.11111111222233334444555555555555.1798156800.UdQwqzo5NX04xlvwcTHISg"
GOLD_READABLE = "BK-ABC123-C8CeJVphkgKSkyb_SnDXzw"
GOLD_VENUE = (
    "v1.aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.30000000.9a2caf28772c18a5252a559efa80e92d"
)
GOLD_ADDRESS_KEY = "ebd2c488eee9b3e49fc9b24886709b30"


@pytest.fixture(autouse=True)
def _fixed_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth_settings, "SECRET_KEY", SecretStr(SECRET))


# --- the helper itself -------------------------------------------------------


def test_hkdf_matches_rfc_5869_test_case_1() -> None:
    okm = signed_token.hkdf_sha256(
        bytes.fromhex("0b" * 22),
        salt=bytes.fromhex("000102030405060708090a0b0c"),
        info=bytes.fromhex("f0f1f2f3f4f5f6f7f8f9"),
        length=42,
    )
    assert okm.hex() == (
        "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf"
        "34007208d5b887185865"
    )


def test_tag_encodings_truncate_the_same_digest() -> None:
    digest = hmac.new(b"k", b"m", hashlib.sha256).digest()
    assert signed_token.tag(b"k", b"m", length=16, encoding="hex") == digest.hex()[:16]
    b64 = signed_token.tag(b"k", b"m", length=16, encoding="b64url")
    assert len(b64) == 22
    assert "=" not in b64


@pytest.mark.parametrize("length", [0, 1, 7, 33, 64])
def test_b64url_tag_refuses_empty_short_or_past_the_digest(length: int) -> None:
    with pytest.raises(ValueError, match="tag length"):
        signed_token.tag(b"k", b"m", length=length, encoding="b64url")


@pytest.mark.parametrize("length", [0, 1, 15, 65, 128])
def test_hex_tag_refuses_empty_short_or_past_the_digest(length: int) -> None:
    with pytest.raises(ValueError, match="tag length"):
        signed_token.tag(b"k", b"m", length=length, encoding="hex")


def test_tag_accepts_the_edges() -> None:
    assert len(signed_token.tag(b"k", b"m", length=8, encoding="b64url")) == 11
    assert len(signed_token.tag(b"k", b"m", length=32, encoding="b64url")) == 43
    assert len(signed_token.tag(b"k", b"m", length=16, encoding="hex")) == 16
    assert len(signed_token.tag(b"k", b"m", length=64, encoding="hex")) == 64


def test_matches_is_exact_and_safe_with_non_ascii() -> None:
    assert signed_token.matches("abc", "abc")
    assert not signed_token.matches("abc", "abd")
    assert not signed_token.matches("abc", "abcd")
    assert not signed_token.matches("abc", "abé")  # compare_digest(str) would raise


def test_a_token_for_one_purpose_is_refused_for_another() -> None:
    key = signed_token.derive_key("s", info=b"x")
    one = signed_token.tag(key, b"purpose-a|1", length=16)
    assert not signed_token.matches(
        signed_token.tag(key, b"purpose-b|1", length=16), one
    )


# --- tokens made before the move still verify ---------------------------------


def test_old_ticket_token_still_scans_and_a_tampered_one_does_not() -> None:
    assert tickets.code_from_scan(GOLD_TICKET) == "ABCDEFGHJK"
    assert tickets.qr_token("ABCDEFGHJK") == GOLD_TICKET
    with pytest.raises(EventsConflict):
        tickets.code_from_scan(GOLD_TICKET[:-1] + "A")
    with pytest.raises(EventsConflict):
        tickets.code_from_scan("BT1.ABCDEFGHJM." + GOLD_TICKET.split(".")[2])


def test_old_area_label_still_verifies_and_a_tampered_one_does_not() -> None:
    assert area_qr.verify_area(GOLD_AREA) == "GND-A0010"
    assert area_qr.sign_area("GND-A0010") == GOLD_AREA
    assert area_qr.verify_area("v1.GND-A0011." + GOLD_AREA.split(".")[2]) is None
    assert area_qr.verify_area("v2." + GOLD_AREA[3:]) is None


def test_old_manage_links_still_verify_for_their_own_purpose_only() -> None:
    before = ENDS + timedelta(days=1)
    assert manage_link.verify(GOLD_MANAGE, now=before) == BOOKING
    assert (
        manage_link.verify(
            GOLD_REBOOK, now=before, purpose=manage_link.PURPOSE_REBOOK_STOP
        )
        == BOOKING
    )
    assert (
        manage_link.verify(
            GOLD_WAITLIST, now=before, purpose=manage_link.PURPOSE_WAITLIST_LEAVE
        )
        == BOOKING
    )
    # Replay across purposes is refused.
    assert manage_link.verify(GOLD_REBOOK, now=before) is None
    assert (
        manage_link.verify(
            GOLD_MANAGE, now=before, purpose=manage_link.PURPOSE_WAITLIST_LEAVE
        )
        is None
    )
    # Expired and tampered are refused.
    assert manage_link.verify(GOLD_MANAGE, now=ENDS + timedelta(days=8)) is None
    assert manage_link.verify(GOLD_MANAGE[:-1] + "A", now=before) is None


def test_old_readable_manage_link_still_matches() -> None:
    tag = GOLD_READABLE.removeprefix("BK-ABC123-")
    kwargs: dict[str, Any] = {
        "reference": "BK-ABC123",
        "booking_id": BOOKING,
        "organisation_id": "org-1",
        "secret_hash": "hash1",
        "ends_at": ENDS,
    }
    assert manage_link.readable_matches(tag, now=ENDS, **kwargs)
    assert not manage_link.readable_matches(tag, now=ENDS + timedelta(days=8), **kwargs)
    assert not manage_link.readable_matches("x" + tag[1:], now=ENDS, **kwargs)


def test_old_venue_qr_still_verifies_in_window_only() -> None:
    parsed = venue_qr.parse_token(GOLD_VENUE)
    assert parsed is not None
    secret = "venue-secret-0001"
    now = 1_800_000_000.0
    assert venue_qr.verify_token(parsed, secret, now)
    assert venue_qr.make_token(secret, VENUE, now) == GOLD_VENUE
    assert not venue_qr.verify_token(parsed, secret, now + 600)
    assert not venue_qr.verify_token(parsed, "other-secret-0002", now)


def test_the_report_address_key_is_unchanged() -> None:
    assert problems.address_key("203.0.113.9") == GOLD_ADDRESS_KEY
