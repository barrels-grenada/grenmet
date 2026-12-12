"""Friendly names for well-known passkey providers, by AAGUID (ADR-0082 decision 3).

Used only to label a passkey in the person's own list. The attestation is "none", so
the AAGUID is whatever the device chose to say; it proves nothing and is never used
for a decision."""

import uuid

_NAMES: dict[uuid.UUID, str] = {
    uuid.UUID("fbfc3007-154e-4ecc-8c0b-6e020557d7bd"): "iCloud Keychain",
    uuid.UUID("ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4"): "Google Password Manager",
    uuid.UUID("adce0002-35bc-c60a-648b-0b25f1f05503"): "Chrome on Mac",
    uuid.UUID("08987058-cadc-4b81-b6e1-30de50dcbe96"): "Windows Hello",
    uuid.UUID("9ddd1817-af5a-4672-a2b9-3e3dd95000a9"): "Windows Hello",
    uuid.UUID("6028b017-b1d4-4c02-b4b3-afcdafc96bb2"): "Windows Hello",
    uuid.UUID("bada5566-a7aa-401f-bd96-45619a55120d"): "1Password",
    uuid.UUID("d548826e-79b4-db40-a3d8-11116f7e8349"): "Bitwarden",
    uuid.UUID("531126d6-e717-415c-9320-3d9aa6981239"): "Dashlane",
}


def authenticator_name(aaguid: uuid.UUID | None) -> str:
    """The provider's name, or an empty string when the AAGUID is not on the list."""
    return _NAMES.get(aaguid, "") if aaguid is not None else ""
