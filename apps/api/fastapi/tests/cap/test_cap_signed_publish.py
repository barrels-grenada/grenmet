"""Signed CAP publish end to end, and what happens when signing fails (#914, ADR-0089).

Every key and certificate is generated here, in memory, for the test; none is
committed. Signing stays off unless both ``CAP_SIGNING_CERT`` and
``CAP_SIGNING_KEY`` are set, which these tests do with ``monkeypatch``.
"""

import datetime as dt
import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import service as cap_service
from src.cap import sign
from src.cap.config import cap_config
from src.cap.exceptions import CapSigningFailedError
from src.cap.models import (
    CapAlert,
    CapAuditEvent,
    CapJobEvent,
    CapLifecycleState,
    CapMessageType,
    CapSnapshot,
)
from src.cap.schemas import CapAlertAction, CapEmergencyPublish, CapPublishAction
from src.cap.xsd import first_schema_error
from tests.cap.test_cap_cancel_expire_keys import (
    _published_original_and_cancel_draft,
)
from tests.cap.test_cap_state_machine import _create_alert_for_test, _publish_approved
from tests.factories import make_user


def _throwaway_pair(
    *, not_before: dt.timedelta, not_after: dt.timedelta
) -> tuple[str, str]:
    """A self-signed certificate and its key, valid from now+not_before to now+not_after."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "cap-signing-test")])
    now = dt.datetime.now(dt.UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now + not_before)
        .not_valid_after(now + not_after)
        .sign(key, hashes.SHA256())
    )
    key_pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode()
    return cert.public_bytes(serialization.Encoding.PEM).decode(), key_pem


def _configure(monkeypatch: pytest.MonkeyPatch, cert_pem: str, key_pem: str) -> None:
    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", cert_pem)
    monkeypatch.setattr(cap_config, "CAP_SIGNING_KEY", key_pem)


def _valid(monkeypatch: pytest.MonkeyPatch) -> None:
    _configure(
        monkeypatch,
        *_throwaway_pair(
            not_before=-dt.timedelta(days=1), not_after=dt.timedelta(days=1)
        ),
    )


def _expired(monkeypatch: pytest.MonkeyPatch) -> None:
    _configure(
        monkeypatch,
        *_throwaway_pair(
            not_before=-dt.timedelta(days=10), not_after=-dt.timedelta(days=1)
        ),
    )


@pytest.fixture
def notices(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """Duty-supervisor notices sent through the format-problem path."""
    sent: list[dict[str, Any]] = []

    async def record(**kwargs: Any) -> int:
        sent.append(kwargs)
        return 1

    monkeypatch.setattr(cap_service, "notify_schema_mismatch", record)
    return sent


async def _webhook_payload(db: AsyncSession, alert_id: uuid.UUID) -> dict[str, Any]:
    job = (
        await db.execute(
            select(CapJobEvent).where(
                CapJobEvent.alert_id == alert_id,
                CapJobEvent.kind == "publish.webhooks",
            )
        )
    ).scalar_one()
    return dict(job.payload)


async def _audit(db: AsyncSession, alert_id: uuid.UUID, action: str) -> CapAuditEvent:
    return (
        await db.execute(
            select(CapAuditEvent).where(
                CapAuditEvent.alert_id == alert_id, CapAuditEvent.action == action
            )
        )
    ).scalar_one()


@pytest.mark.usefixtures("db_async")
async def test_signed_publish_end_to_end(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _valid(monkeypatch)
    user = await make_user(db_async, superuser=True)
    alert = await _create_alert_for_test(db_async, user)

    published, snapshot_public = await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapPublishAction(),
    )

    assert published.signed is True
    assert published.signing_failed is False
    assert snapshot_public.signed_at is not None
    assert snapshot_public.signing_key_ref == "cap-signing-key"
    assert snapshot_public.signing_failed is None
    stored = (
        await db_async.execute(
            select(CapSnapshot).where(CapSnapshot.alert_id == alert.id)
        )
    ).scalar_one()
    assert "Signature" in stored.xml
    # The signed text still passes the CAP 1.2 schema and verifies.
    assert first_schema_error(stored.xml) is None
    assert sign.verify_xml(stored.xml) is True

    xml = await async_client.get(f"/api/cap/{published.identifier}.xml")
    assert xml.status_code == 200, xml.text
    assert xml.text == stored.xml, (
        "the public XML must be served byte for byte as signed"
    )
    assert sign.verify_xml(xml.text) is True

    view = await async_client.get(f"/api/cap/alerts/{published.identifier}")
    assert view.status_code == 200, view.text
    assert view.json()["signed"] is True
    assert view.json()["signing_failed"] is False

    payload = await _webhook_payload(db_async, alert.id)
    assert payload["signed"] is True
    assert payload["signing_failed"] is False


@pytest.mark.usefixtures("db_async")
async def test_unsigned_publish_reports_not_signed(db_async: AsyncSession) -> None:
    """Signing off (the default): nothing changes except the honest flags."""
    assert sign.is_signing_enabled() is False
    user = await make_user(db_async, superuser=True)
    alert = await _create_alert_for_test(db_async, user)

    published, snapshot_public = await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapPublishAction(),
    )

    assert published.signed is False
    assert published.signing_failed is False
    assert snapshot_public.signed_at is None
    assert snapshot_public.signing_key_ref is None
    payload = await _webhook_payload(db_async, alert.id)
    assert payload["signed"] is False
    assert payload["signing_failed"] is False


@pytest.mark.usefixtures("db_async")
async def test_normal_publish_stops_when_the_certificate_has_expired(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    _expired(monkeypatch)
    user = await make_user(db_async, superuser=True)
    alert = await _create_alert_for_test(db_async, user)

    with pytest.raises(CapSigningFailedError) as raised:
        await _publish_approved(
            session=db_async,
            current_user=user,
            alert_id=alert.id,
            payload=CapPublishAction(),
        )
    assert raised.value.status_code == 503
    assert "certificate has expired" in raised.value.message
    await db_async.rollback()

    row = await db_async.get(CapAlert, alert.id)
    assert row is not None
    await db_async.refresh(row)
    assert row.lifecycle_state == CapLifecycleState.APPROVED
    snapshots = (
        (
            await db_async.execute(
                select(CapSnapshot).where(CapSnapshot.alert_id == alert.id)
            )
        )
        .scalars()
        .all()
    )
    assert snapshots == []


@pytest.mark.usefixtures("db_async")
async def test_normal_publish_stops_when_the_signature_does_not_verify(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    _valid(monkeypatch)
    monkeypatch.setattr(sign, "verify_xml", lambda _xml: False)
    user = await make_user(db_async, superuser=True)
    alert = await _create_alert_for_test(db_async, user)

    with pytest.raises(CapSigningFailedError) as raised:
        await _publish_approved(
            session=db_async,
            current_user=user,
            alert_id=alert.id,
            payload=CapPublishAction(),
        )
    assert "signature did not verify" in raised.value.message


@pytest.mark.usefixtures("db_async")
async def test_emergency_publish_goes_out_unsigned_when_signing_fails(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    notices: list[dict[str, Any]],
) -> None:
    _expired(monkeypatch)
    user = await make_user(db_async, superuser=True)
    alert = await _create_alert_for_test(db_async, user)

    published, snapshot_public = await cap_service.emergency_publish_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapEmergencyPublish(reason="Flash flood, approver unreachable"),
    )

    assert published.lifecycle_state == CapLifecycleState.PUBLISHED
    assert published.signed is False
    assert published.signing_failed is True
    assert snapshot_public.signing_failed == "certificate has expired"
    assert snapshot_public.signed_at is None
    assert snapshot_public.signing_key_ref is None
    stored = (
        await db_async.execute(
            select(CapSnapshot).where(CapSnapshot.alert_id == alert.id)
        )
    ).scalar_one()
    # Unsigned, and no marker of any kind inside the XML (a forger could copy one).
    assert "Signature" not in stored.xml
    assert "signing" not in stored.xml.lower()
    assert first_schema_error(stored.xml) is None

    audit = await _audit(db_async, alert.id, "signing_failed")
    assert audit.payload["signing_failed"] == "certificate has expired"
    assert audit.payload["sent_unsigned"] is True
    publish_audit = await _audit(db_async, alert.id, "emergency_publish")
    assert publish_audit.payload["signing_failed"] == "certificate has expired"
    assert [n["action"] for n in notices] == ["published unsigned"]
    assert "certificate has expired" in notices[0]["problem"]

    payload = await _webhook_payload(db_async, alert.id)
    assert payload["signed"] is False
    assert payload["signing_failed"] is True

    view = await async_client.get(f"/api/cap/alerts/{published.identifier}")
    assert view.status_code == 200, view.text
    assert view.json()["signed"] is False
    assert view.json()["signing_failed"] is True


@pytest.mark.usefixtures("db_async")
async def test_cancellation_goes_out_unsigned_when_signing_fails(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    notices: list[dict[str, Any]],
) -> None:
    _valid(monkeypatch)
    user = await make_user(db_async, superuser=True)
    alert = await _create_alert_for_test(db_async, user)
    published, _ = await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapPublishAction(),
    )
    assert published.signed is True
    # The key breaks between issue and cancel: the cancellation still goes out.
    monkeypatch.setattr(sign, "verify_xml", lambda _xml: False)

    cancelled = await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapAlertAction(note="Hazard has ended"),
    )

    assert cancelled.lifecycle_state == CapLifecycleState.CANCELLED
    cancellation = (
        await db_async.execute(
            select(CapAlert).where(CapAlert.msg_type == CapMessageType.CANCEL)
        )
    ).scalar_one()
    assert cancellation.signed is False
    assert cancellation.signing_failed is True
    stored = (
        await db_async.execute(
            select(CapSnapshot).where(CapSnapshot.alert_id == cancellation.id)
        )
    ).scalar_one()
    assert "Signature" not in stored.xml
    assert stored.signed_at is None

    audit = await _audit(db_async, cancellation.id, "signing_failed")
    assert audit.payload["signing_failed"] == "signature did not verify"
    cancel_audit = await _audit(db_async, alert.id, "cancel")
    assert cancel_audit.payload["signing_failed"] == "signature did not verify"
    assert [n["action"] for n in notices] == ["cancelled unsigned"]

    payload = await _webhook_payload(db_async, cancellation.id)
    assert payload["signed"] is False
    assert payload["signing_failed"] is True


@pytest.mark.usefixtures("db_async")
async def test_normally_published_cancel_message_goes_out_unsigned_when_signing_fails(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    notices: list[dict[str, Any]],
) -> None:
    # A Cancel message withdraws a warning, so a signing failure never blocks it
    # (ADR-0089), even through the normal publish route.
    _valid(monkeypatch)
    _original, draft = await _published_original_and_cancel_draft(db_async)
    draft_id = draft.id
    # The key breaks between issue and cancel: the Cancel message still goes out.
    monkeypatch.setattr(sign, "verify_xml", lambda _xml: False)
    user = await make_user(db_async, superuser=True)

    published, _ = await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=draft_id,
        payload=CapPublishAction(),
    )

    assert published.lifecycle_state == CapLifecycleState.PUBLISHED
    assert published.signed is False
    assert published.signing_failed is True
    stored = (
        await db_async.execute(
            select(CapSnapshot).where(CapSnapshot.alert_id == draft_id)
        )
    ).scalar_one()
    assert "Signature" not in stored.xml
    audit = await _audit(db_async, draft_id, "signing_failed")
    assert audit.payload["signing_failed"] == "signature did not verify"
    publish_audit = await _audit(db_async, draft_id, "publish")
    assert publish_audit.payload["signing_failed"] == "signature did not verify"
    assert [n["action"] for n in notices] == ["published unsigned"]


@pytest.mark.usefixtures("db_async")
async def test_emergency_publish_goes_out_unsigned_with_a_malformed_certificate(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    notices: list[dict[str, Any]],
) -> None:
    _, key_pem = _throwaway_pair(
        not_before=-dt.timedelta(days=1), not_after=dt.timedelta(days=1)
    )
    _configure(
        monkeypatch,
        "-----BEGIN CERTIFICATE-----\ncap-test-not-a-certificate\n-----END CERTIFICATE-----\n",
        key_pem,
    )
    user = await make_user(db_async, superuser=True)
    alert = await _create_alert_for_test(db_async, user)

    published, snapshot_public = await cap_service.emergency_publish_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapEmergencyPublish(reason="Storm surge, approver unreachable"),
    )

    assert published.lifecycle_state == CapLifecycleState.PUBLISHED
    assert published.signing_failed is True
    assert snapshot_public.signing_failed == "certificate could not be read"
    assert [n["action"] for n in notices] == ["published unsigned"]
