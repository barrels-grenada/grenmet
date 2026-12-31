"""The scanner's name is one name (owner decision, 30 Dec 2026).

``register.py`` may import no domain code (tests/test_domain_registry.py), so it
writes the name out; this keeps it equal to ``SCANNER_APP_NAME``."""

import pytest

from src.auth.constants import SCANNER_APP_NAME
from src.domain_manifest import PermissionDef
from src.ticketing.register import DOMAIN


@pytest.mark.parametrize("permission", DOMAIN.permissions, ids=lambda p: p.key)
def test_permission_descriptions_use_the_scanners_name(
    permission: PermissionDef,
) -> None:
    assert SCANNER_APP_NAME in permission.description
