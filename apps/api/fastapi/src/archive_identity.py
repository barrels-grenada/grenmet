"""Stable IDs of weather archive records (ADR-0077).

Kernel: ``wxwatch`` and ``nhc`` both write the archive, and one record must get
the same ID from either. The namespace text is part of every stored ID: never
change it.
"""

from uuid import NAMESPACE_URL, UUID, uuid5


def identifier(kind: str, key: str) -> UUID:
    return uuid5(NAMESPACE_URL, f"grenmet:wxwatch:{kind}:{key}")
