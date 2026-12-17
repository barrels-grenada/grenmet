"""CAP XML digital signing (XML-DSig via signxml). Config-gated no-op when unset.

Ported from capcomposer's ``cap/sign.py``. signxml/lxml are imported lazily so the
module loads even if signing is disabled, and the heavy deps are only touched when a
cert/key are configured.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from src.cap.config import cap_config

logger = logging.getLogger(__name__)


class CapSigningError(Exception):
    """Signing is configured but the alert could not be signed and verified.

    The message is a short class of problem for the audit trail and the duty
    notice; it never holds key or certificate material.
    """


def is_signing_enabled() -> bool:
    return cap_config.signing_enabled


def signing_key_ref() -> str | None:
    return cap_config.CAP_SIGNING_KEY_REF if cap_config.signing_enabled else None


def _load(value: str) -> bytes:
    """Accept PEM contents directly, or a filesystem path to a PEM file."""
    if value.strip().startswith("-----BEGIN"):
        return value.encode("utf-8")
    return Path(value).read_bytes()


def _hardened_parser() -> Any:
    """lxml parser with entity resolution and network access disabled (XXE-safe)."""
    from lxml import etree

    return etree.XMLParser(
        resolve_entities=False, no_network=True, dtd_validation=False
    )


def sign_xml(xml: str) -> str:
    """Return signed CAP XML, or the input unchanged when signing is disabled."""
    cert_src = cap_config.CAP_SIGNING_CERT
    key_src = cap_config.CAP_SIGNING_KEY
    if not (cert_src and key_src):
        return xml
    from lxml import etree
    from signxml import XMLSigner  # type: ignore[attr-defined]

    root = etree.fromstring(xml.encode("utf-8"), parser=_hardened_parser())
    signed = XMLSigner().sign(
        root, key=_load(key_src), cert=_load(cert_src).decode("utf-8")
    )
    return str(etree.tostring(signed, encoding="unicode"))


def verify_xml(xml: str) -> bool:
    """Verify a signed CAP XML against the configured cert. True when disabled."""
    cert_src = cap_config.CAP_SIGNING_CERT
    if not cert_src:
        return True
    from lxml import etree
    from signxml import XMLVerifier  # type: ignore[attr-defined]

    try:
        XMLVerifier().verify(
            etree.fromstring(xml.encode("utf-8"), parser=_hardened_parser()),
            x509_cert=_load(cert_src).decode("utf-8"),
        )
        return True
    except Exception:
        logger.warning("CAP XML signature verification failed", exc_info=True)
        return False


def _certificate_problem(cert_pem: bytes, now: datetime) -> str | None:
    """Why the certificate cannot sign now, or None when it is within its dates."""
    from cryptography import x509

    try:
        cert = x509.load_pem_x509_certificate(cert_pem)
    except ValueError:
        return "certificate could not be read"
    if now < cert.not_valid_before_utc:
        return "certificate is not valid yet"
    if now > cert.not_valid_after_utc:
        return "certificate has expired"
    return None


def sign_and_verify(xml: str, *, now: datetime | None = None) -> str:
    """Sign CAP XML and prove the signature before it is stored.

    Returns the input unchanged when signing is disabled. Raises
    ``CapSigningError`` when the certificate is outside its validity dates, when
    signing raises, or when the signed text does not verify against the
    configured certificate (ADR-0089). The caller decides whether to stop the
    publish or send the alert unsigned.
    """
    cert_src = cap_config.CAP_SIGNING_CERT
    key_src = cap_config.CAP_SIGNING_KEY
    if not (cert_src and key_src):
        return xml
    try:
        cert_pem = _load(cert_src)
    except OSError as exc:
        raise CapSigningError("certificate could not be read") from exc
    problem = _certificate_problem(cert_pem, now or datetime.now(UTC))
    if problem is not None:
        raise CapSigningError(problem)
    try:
        signed = sign_xml(xml)
    except Exception as exc:
        # The exception text may quote the key file or parser input: log the
        # class only.
        logger.error(
            "CAP XML signing failed", extra={"error_class": type(exc).__name__}
        )
        raise CapSigningError("signing failed") from None
    if not verify_xml(signed):
        raise CapSigningError("signature did not verify")
    return signed
