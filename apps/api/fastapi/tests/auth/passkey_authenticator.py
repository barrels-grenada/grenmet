"""A software WebAuthn authenticator for the passkey tests (ADR-0082).

Builds the answers a browser would send from ``navigator.credentials.create`` and
``get`` (ES256, attestation "none"), so the API checks real signatures, origins and
flags with py_webauthn. Test keys only."""

import hashlib
import json
import os
import struct
from typing import Any

import cbor2
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url

USER_PRESENT = 0x01
USER_VERIFIED = 0x04
BACKUP_ELIGIBLE = 0x08
BACKUP_STATE = 0x10
ATTESTED = 0x40


class SoftwareAuthenticator:
    def __init__(
        self,
        *,
        origin: str,
        rp_id: str = "localhost",
        backup_eligible: bool = False,
        aaguid: bytes = bytes(16),
    ) -> None:
        self.origin = origin
        self.rp_id = rp_id
        self.backup_eligible = backup_eligible
        self.aaguid = aaguid
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.credential_id = os.urandom(32)
        self.user_handle = b""
        self.sign_count = 0

    def _flags(self, *, verified: bool, attested: bool, backup_eligible: bool) -> int:
        flags = USER_PRESENT
        if verified:
            flags |= USER_VERIFIED
        if backup_eligible:
            flags |= BACKUP_ELIGIBLE
        if attested:
            flags |= ATTESTED
        return flags

    def _client_data(
        self, kind: str, challenge: str, origin: str | None, cross_origin: bool
    ) -> bytes:
        return json.dumps(
            {
                "type": kind,
                "challenge": challenge,
                "origin": origin or self.origin,
                "crossOrigin": cross_origin,
            }
        ).encode()

    def _cose_key(self) -> bytes:
        numbers = self.key.public_key().public_numbers()
        return cbor2.dumps(
            {
                1: 2,
                3: -7,
                -1: 1,
                -2: numbers.x.to_bytes(32, "big"),
                -3: numbers.y.to_bytes(32, "big"),
            }
        )

    def create(
        self,
        options: dict[str, Any],
        *,
        origin: str | None = None,
        rp_id: str | None = None,
        verified: bool = True,
        cross_origin: bool = False,
        challenge: str | None = None,
    ) -> dict[str, Any]:
        self.user_handle = base64url_to_bytes(options["user"]["id"])
        client_data = self._client_data(
            "webauthn.create", challenge or options["challenge"], origin, cross_origin
        )
        auth_data = (
            hashlib.sha256((rp_id or self.rp_id).encode()).digest()
            + bytes(
                [
                    self._flags(
                        verified=verified,
                        attested=True,
                        backup_eligible=self.backup_eligible,
                    )
                ]
            )
            + struct.pack(">I", self.sign_count)
            + self.aaguid
            + struct.pack(">H", len(self.credential_id))
            + self.credential_id
            + self._cose_key()
        )
        attestation = cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": auth_data})
        raw_id = bytes_to_base64url(self.credential_id)
        return {
            "id": raw_id,
            "rawId": raw_id,
            "type": "public-key",
            "response": {
                "clientDataJSON": bytes_to_base64url(client_data),
                "attestationObject": bytes_to_base64url(attestation),
                "transports": ["internal", "hybrid"],
            },
            "clientExtensionResults": {},
        }

    def get(
        self,
        options: dict[str, Any],
        *,
        origin: str | None = None,
        rp_id: str | None = None,
        verified: bool = True,
        cross_origin: bool = False,
        sign_count: int | None = None,
        backup_eligible: bool | None = None,
        user_handle: bytes | None = None,
    ) -> dict[str, Any]:
        """An assertion. ``sign_count`` None means one more than the last."""
        self.sign_count = self.sign_count + 1 if sign_count is None else sign_count
        client_data = self._client_data(
            "webauthn.get", options["challenge"], origin, cross_origin
        )
        auth_data = (
            hashlib.sha256((rp_id or self.rp_id).encode()).digest()
            + bytes(
                [
                    self._flags(
                        verified=verified,
                        attested=False,
                        backup_eligible=(
                            self.backup_eligible
                            if backup_eligible is None
                            else backup_eligible
                        ),
                    )
                ]
            )
            + struct.pack(">I", self.sign_count)
        )
        signature = self.key.sign(
            auth_data + hashlib.sha256(client_data).digest(),
            ec.ECDSA(hashes.SHA256()),
        )
        raw_id = bytes_to_base64url(self.credential_id)
        return {
            "id": raw_id,
            "rawId": raw_id,
            "type": "public-key",
            "response": {
                "clientDataJSON": bytes_to_base64url(client_data),
                "authenticatorData": bytes_to_base64url(auth_data),
                "signature": bytes_to_base64url(signature),
                "userHandle": bytes_to_base64url(
                    self.user_handle if user_handle is None else user_handle
                ),
            },
            "clientExtensionResults": {},
        }
