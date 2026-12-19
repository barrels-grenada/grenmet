"""CAP XML signing (src/cap/sign.py) — no-op when disabled, sign+verify when configured."""

import datetime as dt

import pytest

from src.cap import sign
from src.cap.config import cap_config

_XML = (
    '<?xml version="1.0"?>'
    '<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">'
    "<identifier>SIGN-001</identifier></alert>"
)


def _self_signed() -> tuple[str, str]:
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "cap-test")])
    now = dt.datetime.now(dt.UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(days=1))
        .not_valid_after(now + dt.timedelta(days=1))
        .sign(key, hashes.SHA256())
    )
    key_pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode()
    cert_pem = cert.public_bytes(serialization.Encoding.PEM).decode()
    return cert_pem, key_pem


def test_noop_when_signing_disabled() -> None:
    assert sign.is_signing_enabled() is False
    assert sign.sign_xml(_XML) == _XML
    assert sign.signing_key_ref() is None
    assert sign.verify_xml(_XML) is True


def test_sign_and_verify_roundtrip(monkeypatch: pytest.MonkeyPatch) -> None:
    cert_pem, key_pem = _self_signed()
    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", cert_pem)
    monkeypatch.setattr(cap_config, "CAP_SIGNING_KEY", key_pem)

    assert sign.is_signing_enabled() is True
    signed = sign.sign_xml(_XML)
    assert "Signature" in signed
    assert signed != _XML
    assert sign.verify_xml(signed) is True
    assert sign.signing_key_ref() == "cap-signing-key"


def _pair_valid_between(
    not_before: dt.timedelta, not_after: dt.timedelta
) -> tuple[str, str]:
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "cap-test")])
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


def test_sign_and_verify_is_a_noop_when_disabled() -> None:
    assert sign.sign_and_verify(_XML) == _XML


def test_sign_and_verify_returns_verified_signed_xml(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cert_pem, key_pem = _self_signed()
    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", cert_pem)
    monkeypatch.setattr(cap_config, "CAP_SIGNING_KEY", key_pem)

    signed = sign.sign_and_verify(_XML)

    assert "Signature" in signed
    assert sign.verify_xml(signed) is True


@pytest.mark.parametrize(
    ("not_before", "not_after", "problem"),
    [
        (dt.timedelta(days=1), dt.timedelta(days=30), "certificate is not valid yet"),
        (-dt.timedelta(days=30), -dt.timedelta(days=1), "certificate has expired"),
    ],
    ids=["not-yet-valid", "expired"],
)
def test_certificate_outside_its_dates_is_a_signing_failure(
    monkeypatch: pytest.MonkeyPatch,
    not_before: dt.timedelta,
    not_after: dt.timedelta,
    problem: str,
) -> None:
    cert_pem, key_pem = _pair_valid_between(not_before, not_after)
    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", cert_pem)
    monkeypatch.setattr(cap_config, "CAP_SIGNING_KEY", key_pem)

    with pytest.raises(sign.CapSigningError, match=problem):
        sign.sign_and_verify(_XML)


def test_unreadable_key_is_a_signing_failure_without_key_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cert_pem, _ = _self_signed()
    # Starts like PEM text so it is read as such, but holds no key.
    broken_key = (
        "-----BEGIN CAP TEST-----\ncap-test-not-a-key\n-----END CAP TEST-----\n"
    )
    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", cert_pem)
    monkeypatch.setattr(cap_config, "CAP_SIGNING_KEY", broken_key)

    with pytest.raises(sign.CapSigningError) as raised:
        sign.sign_and_verify(_XML)

    assert str(raised.value) == "signing failed"
    assert raised.value.__cause__ is None


def test_signature_that_does_not_verify_is_a_signing_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cert_pem, key_pem = _self_signed()
    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", cert_pem)
    monkeypatch.setattr(cap_config, "CAP_SIGNING_KEY", key_pem)
    monkeypatch.setattr(sign, "verify_xml", lambda _xml: False)

    with pytest.raises(sign.CapSigningError, match="signature did not verify"):
        sign.sign_and_verify(_XML)


@pytest.mark.parametrize(
    "cert",
    [
        "-----BEGIN CERTIFICATE-----\ncap-test-not-a-certificate\n-----END CERTIFICATE-----\n",
        "/nonexistent/cap-test-cert.pem",
    ],
    ids=["malformed-pem", "missing-file"],
)
def test_malformed_certificate_is_a_signing_failure(
    monkeypatch: pytest.MonkeyPatch, cert: str
) -> None:
    _, key_pem = _self_signed()
    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", cert)
    monkeypatch.setattr(cap_config, "CAP_SIGNING_KEY", key_pem)

    with pytest.raises(sign.CapSigningError, match="certificate could not be read"):
        sign.sign_and_verify(_XML)


def test_any_unexpected_error_becomes_a_signing_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cert_pem, key_pem = _self_signed()
    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", cert_pem)
    monkeypatch.setattr(cap_config, "CAP_SIGNING_KEY", key_pem)

    def explode(_xml: str) -> bool:
        raise RuntimeError("cap-test-detail-that-must-not-leak")

    monkeypatch.setattr(sign, "verify_xml", explode)

    with pytest.raises(sign.CapSigningError) as raised:
        sign.sign_and_verify(_XML)

    assert "cap-test-detail" not in str(raised.value)
    assert raised.value.__cause__ is None


def test_tampered_alert_fails_verification(monkeypatch: pytest.MonkeyPatch) -> None:
    cert_pem, key_pem = _self_signed()
    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", cert_pem)
    monkeypatch.setattr(cap_config, "CAP_SIGNING_KEY", key_pem)

    signed = sign.sign_xml(_XML)
    assert sign.verify_xml(signed) is True

    tampered = signed.replace("SIGN-001", "SIGN-999")
    assert tampered != signed
    assert sign.verify_xml(tampered) is False


def test_alert_signed_by_another_key_fails_verification(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cert_pem, key_pem = _self_signed()
    other_cert, _ = _self_signed()
    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", cert_pem)
    monkeypatch.setattr(cap_config, "CAP_SIGNING_KEY", key_pem)
    signed = sign.sign_xml(_XML)

    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", other_cert)
    assert sign.verify_xml(signed) is False


def test_unsigned_publish_logs_a_warning(
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level("WARNING", logger="src.cap.sign"):
        assert sign.sign_and_verify(_XML) == _XML
    assert "publishing unsigned" in caplog.text


def test_signature_uses_exclusive_canonicalisation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from lxml import etree

    cert_pem, key_pem = _self_signed()
    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", cert_pem)
    monkeypatch.setattr(cap_config, "CAP_SIGNING_KEY", key_pem)

    root = etree.fromstring(sign.sign_xml(_XML).encode())
    ns = {"ds": "http://www.w3.org/2000/09/xmldsig#"}
    algorithms = root.xpath(
        "//ds:SignedInfo/ds:CanonicalizationMethod/@Algorithm", namespaces=ns
    )
    assert algorithms == ["http://www.w3.org/2001/10/xml-exc-c14n#"]


def test_signed_alert_verifies_inside_an_outer_element_with_extra_namespace(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cert_pem, key_pem = _self_signed()
    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", cert_pem)
    monkeypatch.setattr(cap_config, "CAP_SIGNING_KEY", key_pem)

    signed = sign.sign_xml(_XML).replace('<?xml version="1.0"?>', "")
    wrapped = f'<wrapper xmlns:x="urn:example:extra">{signed}</wrapper>'
    from lxml import etree
    from signxml import XMLVerifier  # type: ignore[attr-defined]

    inner = etree.fromstring(wrapped.encode())[0]
    XMLVerifier().verify(inner, x509_cert=cert_pem)
